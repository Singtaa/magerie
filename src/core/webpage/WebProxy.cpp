#include "webpage/WebProxy.h"
#include "webpage/PublicAddress.h"
#include "webpage/WebpageRenderer.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <list>
#include <map>
#include <mutex>
#include <system_error>
#include <thread>

namespace magerie {
namespace {

// Two handles each, and a Mac app has 256 in all.
constexpr size_t kMaxTunnels = 40;
// At the cap, a tunnel quiet this long gives its place to the next.
constexpr int kIdleGivesWayMs = 2000;
constexpr size_t kMaxHead = 64 * 1024;
constexpr int kHeadMs = 10000;
constexpr int kResolveMs = 10000;
constexpr int kConnectMs = 10000;
// The next address starts this long after the one before, if that one has
// not connected (RFC 8305), so a dead IPv6 route costs no more than this.
constexpr int kNextAddressMs = 250;
constexpr size_t kMaxAddresses = 6;
constexpr int kSendMs = 10000;
constexpr int kIdleMs = 120000;
// A side that ended gets this long to take or send what is left.
constexpr int kLingerMs = 5000;
constexpr size_t kMaxFailures = 256;

int64_t NowMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

int LeftMs(int64_t deadline) {
    return static_cast<int>(std::max<int64_t>(0, deadline - NowMs()));
}

std::string Answer(const char* status, const std::string& text) {
    return std::string("HTTP/1.1 ") + status + "\r\nContent-Type: text/plain\r\nContent-Length: " + std::to_string(text.size())
        + "\r\nConnection: close\r\n\r\n" + text;
}

struct Request {
    bool connect = false;
    std::string host;   // lower case, no brackets
    int port = 0;
    // What the origin gets first: an http request in origin form.
    std::string forward;
};

// host[:port] or [v6][:port]; `port` keeps its value when none is written.
bool ParseAuthority(const std::string& text, std::string* host, int* port) {
    size_t end;
    if (!text.empty() && text[0] == '[') {
        const size_t close = text.find(']');
        if (close == std::string::npos) return false;
        *host = text.substr(1, close - 1);
        if (!os::ParseIp(*host, nullptr) || host->find(':') == std::string::npos) return false;
        end = close + 1;
    } else {
        end = std::min(text.find(':'), text.size());
        *host = text.substr(0, end);
        for (unsigned char c : *host)
            if (!std::isalnum(c) && c != '.' && c != '-' && c != '_') return false;
    }
    if (host->empty() || host->size() > 253) return false;
    std::transform(host->begin(), host->end(), host->begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    if (end == text.size()) return *port > 0;
    const std::string digits = text.substr(end + 1);
    if (text[end] != ':' || digits.empty() || digits.size() > 5) return false;
    if (!std::all_of(digits.begin(), digits.end(), [](unsigned char c) { return std::isdigit(c); })) return false;
    *port = std::stoi(digits);
    return *port > 0 && *port <= 65535;
}

// `head`: the request line and headers, up to and with the blank line.
bool ParseRequest(const std::string& head, Request* out) {
    if (head.find('\0') != std::string::npos) return false;
    const size_t lineEnd = head.find("\r\n");
    const std::string line = head.substr(0, lineEnd);
    const size_t first = line.find(' ');
    const size_t last = line.rfind(' ');
    if (first == std::string::npos || first == 0 || last == first) return false;
    const std::string method = line.substr(0, first);
    const std::string target = line.substr(first + 1, last - first - 1);
    if (!std::all_of(method.begin(), method.end(), [](unsigned char c) { return std::isupper(c); })) return false;
    if (target.find(' ') != std::string::npos || line.compare(last + 1, 7, "HTTP/1.") != 0) return false;
    if (method == "CONNECT") {
        out->connect = true;
        return ParseAuthority(target, &out->host, &out->port);
    }
    if (target.compare(0, 7, "http://") != 0) return false;
    const size_t pathStart = std::min(target.find_first_of("/?#", 7), target.size());
    const std::string authority = target.substr(7, pathStart - 7);
    out->port = 80;
    if (!ParseAuthority(authority, &out->host, &out->port)) return false;
    const std::string path = target.substr(pathStart);
    out->forward = method + (path.empty() || path[0] != '/' ? " /" : " ") + path + " HTTP/1.1\r\nHost: " + authority + "\r\n";
    // One request per connection, so the next one is resolved and checked too.
    for (size_t at = lineEnd + 2; at + 2 < head.size();) {
        const size_t end = head.find("\r\n", at);
        const std::string header = head.substr(at, end - at);
        at = end + 2;
        std::string name = header.substr(0, header.find(':'));
        std::transform(name.begin(), name.end(), name.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        if (name == "host" || name == "connection" || name == "keep-alive" || name.compare(0, 6, "proxy-") == 0) continue;
        out->forward += header + "\r\n";
    }
    out->forward += "Connection: close\r\n\r\n";
    return true;
}

WebProxyNet& TestNet() {
    static WebProxyNet net;
    return net;
}

}  // namespace

struct WebProxy::Impl {
    // One client connection. The accepting thread closes both sockets, after
    // the join, so neither handle is reused under a wait.
    struct Tunnel {
        int client = os::kNoSocket;
        // Every wait of its thread watches it. A shutdown of `client` ends no
        // wait on Windows.
        int wake = os::kNoSocket;
        std::thread thread;
        bool ending = false;   // the accepting thread's: woken to give its place
        std::atomic<bool> done{false};
        // Milliseconds of the steady clock at the last byte moved.
        std::atomic<int64_t> lastByte{0};
    };

    explicit Impl(WebProxyNet net) : _net(std::move(net)) {}
    ~Impl();

    bool Start();
    std::string FailureFor(const std::string& url) const;
    void AcceptLoop();
    void Reap(bool all);
    void EndIdlest();
    void Serve(Tunnel& tunnel);
    int Dial(const std::vector<os::IpAddress>& addresses, int port, int wake);
    void Relay(Tunnel& tunnel, int origin);
    bool SendWaiting(int sock, const std::string& data, int wake);
    void Note(const std::string& host, const char* failure);

    WebProxyNet _net;
    bool _socketsStarted = false;
    int _listener = os::kNoSocket;
    int _wake = os::kNoSocket;    // the accepting thread's
    int _port = 0;
    std::thread _accepting;
    std::list<Tunnel> _tunnels;   // the accepting thread's, until it is joined
    mutable std::mutex _failuresMutex;
    std::map<std::string, std::string> _failures;   // by host
};

WebProxyNet WebProxy::DefaultNet() {
    return TestNet();
}

void WebProxy::SetDefaultNetForTests(WebProxyNet net) {
    TestNet() = std::move(net);
}

WebProxy::WebProxy(std::unique_ptr<Impl> impl) : _impl(std::move(impl)) {}
WebProxy::~WebProxy() = default;

std::unique_ptr<WebProxy> WebProxy::Start(WebProxyNet net) {
    auto impl = std::make_unique<Impl>(std::move(net));
    if (!impl->Start()) return nullptr;
    return std::unique_ptr<WebProxy>(new WebProxy(std::move(impl)));
}

int WebProxy::Port() const {
    return _impl->_port;
}

std::string WebProxy::FailureFor(const std::string& url) const {
    return _impl->FailureFor(url);
}

bool WebProxy::Impl::Start() {
    _socketsStarted = os::StartSockets();
    if (!_socketsStarted) return false;
    _wake = os::OpenWakeSocket();
    _listener = os::OpenLoopbackListener(false, 0, nullptr, 64);
    if (_wake == os::kNoSocket || _listener == os::kNoSocket) return false;
    os::SetNonBlocking(_listener);
    _port = os::ListenerPort(_listener);
    try {
        _accepting = std::thread([this] { AcceptLoop(); });
    } catch (const std::system_error&) {
        return false;
    }
    return true;
}

WebProxy::Impl::~Impl() {
    if (_wake != os::kNoSocket) os::WakeSocket(_wake);
    if (_accepting.joinable()) _accepting.join();
    for (Tunnel& t : _tunnels) os::WakeSocket(t.wake);
    Reap(true);
    if (_listener != os::kNoSocket) os::CloseSocket(_listener);
    if (_wake != os::kNoSocket) os::CloseSocket(_wake);
    if (_socketsStarted) os::StopSockets();
}

std::string WebProxy::Impl::FailureFor(const std::string& url) const {
    std::lock_guard<std::mutex> lock(_failuresMutex);
    const auto it = _failures.find(WebUrlHost(url));
    return it == _failures.end() ? std::string() : it->second;
}

void WebProxy::Impl::Note(const std::string& host, const char* failure) {
    std::lock_guard<std::mutex> lock(_failuresMutex);
    if (!failure) {
        _failures.erase(host);
        return;
    }
    if (_failures.size() >= kMaxFailures && !_failures.count(host)) _failures.erase(_failures.begin());
    _failures[host] = failure;
}

void WebProxy::Impl::Reap(bool all) {
    for (auto it = _tunnels.begin(); it != _tunnels.end();) {
        if (!all && !it->done) {
            ++it;
            continue;
        }
        if (it->thread.joinable()) it->thread.join();
        os::CloseSocket(it->client);
        os::CloseSocket(it->wake);
        it = _tunnels.erase(it);
    }
}

void WebProxy::Impl::EndIdlest() {
    Tunnel* idlest = nullptr;
    for (Tunnel& t : _tunnels) {
        // One place on its way is enough.
        if (t.ending || t.done) return;
        if (!idlest || t.lastByte < idlest->lastByte) idlest = &t;
    }
    if (!idlest || NowMs() - idlest->lastByte < kIdleGivesWayMs) return;
    idlest->ending = true;
    os::WakeSocket(idlest->wake);
}

void WebProxy::Impl::AcceptLoop() {
    for (;;) {
        Reap(false);
        // At the cap the next connections wait in the listener's queue.
        const bool full = _tunnels.size() >= kMaxTunnels;
        if (full) EndIdlest();
        os::SocketWait waits[2] = {{_wake, true}, {_listener, !full}};
        const int ready = os::WaitSockets(waits, 2, full ? 20 : _tunnels.empty() ? -1 : 1000);
        if (ready < 0 || waits[0].readable) return;
        if (!waits[1].readable) continue;
        const int client = os::Accept(_listener);
        if (client == os::kNoSocket) {
            // Out of handles, or the client already left.
            os::WaitSockets(waits, 1, 20);
            continue;
        }
        const int wake = os::OpenWakeSocket();
        if (wake == os::kNoSocket) {
            os::CloseSocket(client);
            continue;
        }
        os::SetNoSigPipe(client);
        os::SetNonBlocking(client);
        Tunnel& tunnel = _tunnels.emplace_back();
        tunnel.client = client;
        tunnel.wake = wake;
        tunnel.lastByte = NowMs();
        try {
            tunnel.thread = std::thread([this, &tunnel] {
                Serve(tunnel);
                os::ShutdownSend(tunnel.client);
                tunnel.done = true;
            });
        } catch (const std::system_error&) {
            tunnel.done = true;
        }
    }
}

bool WebProxy::Impl::SendWaiting(int sock, const std::string& data, int wake) {
    const int64_t deadline = NowMs() + kSendMs;
    for (size_t sent = 0; sent < data.size();) {
        const long n = os::SendSome(sock, data.data() + sent, data.size() - sent);
        if (n >= 0) {
            sent += static_cast<size_t>(n);
            continue;
        }
        if (n == os::kSocketFailed) return false;
        os::SocketWait waits[2] = {{sock, false, true}, {wake, true}};
        if (os::WaitSockets(waits, 2, LeftMs(deadline)) <= 0 || waits[1].readable) return false;
    }
    return true;
}

void WebProxy::Impl::Serve(Tunnel& tunnel) {
    std::string head;
    size_t headEnd = std::string::npos;
    const int64_t deadline = NowMs() + kHeadMs;
    while (headEnd == std::string::npos) {
        os::SocketWait waits[2] = {{tunnel.client, true}, {tunnel.wake, true}};
        if (os::WaitSockets(waits, 2, LeftMs(deadline)) <= 0 || waits[1].readable) return;
        char buf[4096];
        const long n = os::ReceiveSome(tunnel.client, buf, sizeof(buf));
        if (n == os::kWouldBlock) continue;
        if (n <= 0) return;
        const size_t searched = head.size() < 3 ? 0 : head.size() - 3;
        head.append(buf, static_cast<size_t>(n));
        headEnd = head.find("\r\n\r\n", searched);
        if (headEnd == std::string::npos && head.size() > kMaxHead) {
            SendWaiting(tunnel.client, Answer("431 Request Header Fields Too Large", ""), tunnel.wake);
            return;
        }
    }
    const std::string rest = head.substr(headEnd + 4);
    head.resize(headEnd + 4);
    Request request;
    if (!ParseRequest(head, &request)) {
        SendWaiting(tunnel.client, Answer("400 Bad Request", ""), tunnel.wake);
        return;
    }

    auto fail = [&](const char* status, const char* why) {
        Note(request.host, why);
        SendWaiting(tunnel.client, Answer(status, why), tunnel.wake);
    };
    os::IpAddress literal;
    const bool isLiteral = os::ParseIp(request.host, &literal);
    // The name check first: it needs no lookup, and a .local lookup would ask
    // the local network.
    if (!IsRenderableWebUrl("http://" + (isLiteral && literal.v6 ? "[" + request.host + "]" : request.host) + "/", nullptr))
        return fail("403 Forbidden", kPrivate);
    std::vector<os::IpAddress> addresses = isLiteral ? std::vector<os::IpAddress>{literal} : _net.resolve(request.host, kResolveMs, tunnel.wake);
    if (addresses.empty()) return fail("502 Bad Gateway", kNoSuchHost);
    if (!std::all_of(addresses.begin(), addresses.end(), IsPublicAddress)) return fail("403 Forbidden", kPrivate);
    const int origin = Dial(addresses, request.port, tunnel.wake);
    if (origin == os::kNoSocket) return fail("504 Gateway Timeout", kUnreachable);
    Note(request.host, nullptr);

    const bool opened = !request.connect || SendWaiting(tunnel.client, "HTTP/1.1 200 Connection established\r\n\r\n", tunnel.wake);
    if (opened && SendWaiting(origin, request.forward + rest, tunnel.wake)) Relay(tunnel, origin);
    os::CloseSocket(origin);
}

int WebProxy::Impl::Dial(const std::vector<os::IpAddress>& addresses, int port, int wake) {
    // The families take turns, IPv6 first.
    std::vector<os::IpAddress> order, v4;
    for (const os::IpAddress& ip : addresses) (ip.v6 ? order : v4).push_back(ip);
    for (size_t i = 0; i < v4.size(); i++) order.insert(order.begin() + static_cast<long>(std::min(order.size(), 2 * i + 1)), v4[i]);
    if (order.size() > kMaxAddresses) order.resize(kMaxAddresses);

    std::vector<int> racing;
    size_t next = 0;
    int64_t nextAt = 0;
    int won = os::kNoSocket;
    const int64_t deadline = NowMs() + kConnectMs;
    while (won == os::kNoSocket && NowMs() < deadline) {
        if (next < order.size() && (racing.empty() || NowMs() >= nextAt)) {
            const int sock = _net.connect(order[next++], port);
            if (sock != os::kNoSocket) {
                racing.push_back(sock);
                nextAt = NowMs() + kNextAddressMs;
            }
            continue;
        }
        if (racing.empty()) break;
        os::SocketWait waits[kMaxAddresses + 1];
        static_assert(kMaxAddresses + 1 <= os::kMaxWaits);
        const int count = static_cast<int>(racing.size());
        for (int i = 0; i < count; i++) waits[i] = {racing[static_cast<size_t>(i)], false, true};
        waits[count] = {wake, true};
        if (os::WaitSockets(waits, count + 1, LeftMs(next < order.size() ? std::min(nextAt, deadline) : deadline)) < 0) break;
        if (waits[count].readable) break;
        for (int i = 0; i < count; i++) {
            if (!waits[i].writable) continue;
            if (won == os::kNoSocket && os::ConnectSucceeded(waits[i].sock)) {
                won = waits[i].sock;
            } else {
                os::CloseSocket(waits[i].sock);
                nextAt = 0;
            }
            racing.erase(std::find(racing.begin(), racing.end(), waits[i].sock));
        }
    }
    for (int sock : racing) os::CloseSocket(sock);
    return won;
}

void WebProxy::Impl::Relay(Tunnel& tunnel, int origin) {
    // One direction: bytes read and not yet sent on.
    struct Pipe {
        int from, to;
        std::vector<char> buf = std::vector<char>(16 * 1024);
        size_t begin = 0, end = 0;
        bool ended = false;
        bool Empty() const { return begin == end; }
        // False once the connection is of no more use.
        bool Read() {
            const long n = os::ReceiveSome(from, buf.data(), buf.size());
            if (n == os::kWouldBlock) return true;
            begin = 0;
            end = n > 0 ? static_cast<size_t>(n) : 0;
            ended = n <= 0;
            return n != os::kSocketFailed;
        }
        bool Write() {
            const long n = os::SendSome(to, buf.data() + begin, end - begin);
            if (n > 0) begin += static_cast<size_t>(n);
            return n != os::kSocketFailed;
        }
    };
    Pipe up{tunnel.client, origin}, down{origin, tunnel.client};
    while (!(down.ended && down.Empty())) {
        os::SocketWait waits[3] = {
            {tunnel.client, up.Empty() && !up.ended, !down.Empty()},
            {origin, down.Empty() && !down.ended, !up.Empty()},
            {tunnel.wake, true},
        };
        if (os::WaitSockets(waits, 3, up.ended ? kLingerMs : kIdleMs) <= 0 || waits[2].readable) return;
        tunnel.lastByte = NowMs();
        // Read, then send at once: most of the time the other side has room.
        if (waits[0].readable) {
            if (!up.Read()) return;
            if (up.ended) os::ShutdownSend(origin);
        }
        if (waits[1].readable && !down.Read()) return;
        if (!up.Empty() && !up.Write()) return;
        if (!down.Empty() && !down.Write()) return;
    }
    // The origin is done. Closing with unread bytes would reset the client
    // before it read the end, so say so and let it close first.
    os::ShutdownSend(tunnel.client);
    const int64_t deadline = NowMs() + kLingerMs;
    for (;;) {
        os::SocketWait waits[2] = {{tunnel.client, true}, {tunnel.wake, true}};
        if (os::WaitSockets(waits, 2, LeftMs(deadline)) <= 0 || waits[1].readable) return;
        const long n = os::ReceiveSome(tunnel.client, up.buf.data(), up.buf.size());
        if (n == 0 || n == os::kSocketFailed) return;
    }
}

} // namespace magerie
