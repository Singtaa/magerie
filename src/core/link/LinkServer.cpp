#include "link/LinkServer.h"

#include "async/MainThreadQueue.h"
#include "fs/FileSystem.h"
#include "os/Files.h"
#include "os/Process.h"
#include "os/Socket.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cstring>
#include <mutex>
#include <random>
#include <thread>
#include <unordered_map>
#include <variant>
#include <vector>

namespace magerie {

namespace {

// A message (a line, or a WebSocket message) is at most this; a peer that
// sends more is closed.
constexpr size_t kMaxMessage = 64 * 1024;
// An HTTP upgrade's request, headers and all.
constexpr size_t kMaxUpgrade = 8 * 1024;
// The listener and this many connections; one more is refused at accept.
constexpr int kMaxConnections = os::kMaxWaitSockets - 1;

// SHA-1 for the WebSocket accept key (RFC 6455 4.2.2): nothing secret.
std::array<uint8_t, 20> Sha1(const std::string& in) {
    uint32_t h[5] = {0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0};
    std::string m = in;
    const uint64_t bits = static_cast<uint64_t>(in.size()) * 8;
    m.push_back(static_cast<char>(0x80));
    while (m.size() % 64 != 56) m.push_back(0);
    for (int i = 7; i >= 0; --i) m.push_back(static_cast<char>((bits >> (i * 8)) & 0xFF));
    auto rol = [](uint32_t v, int s) { return (v << s) | (v >> (32 - s)); };
    for (size_t off = 0; off < m.size(); off += 64) {
        uint32_t w[80];
        for (int i = 0; i < 16; ++i) {
            const auto* p = reinterpret_cast<const uint8_t*>(m.data() + off + i * 4);
            w[i] = (uint32_t(p[0]) << 24) | (uint32_t(p[1]) << 16) | (uint32_t(p[2]) << 8) | p[3];
        }
        for (int i = 16; i < 80; ++i) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
        for (int i = 0; i < 80; ++i) {
            uint32_t f, k;
            if (i < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
            else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
            else { f = b ^ c ^ d; k = 0xCA62C1D6; }
            const uint32_t t = rol(a, 5) + f + e + k + w[i];
            e = d; d = c; c = rol(b, 30); b = a; a = t;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
    }
    std::array<uint8_t, 20> out{};
    for (int i = 0; i < 5; ++i) for (int j = 0; j < 4; ++j) out[i * 4 + j] = static_cast<uint8_t>(h[i] >> (24 - j * 8));
    return out;
}

std::string Base64(const uint8_t* data, size_t len) {
    static const char* t = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    for (size_t i = 0; i < len; i += 3) {
        const uint32_t n = (uint32_t(data[i]) << 16) | (i + 1 < len ? uint32_t(data[i + 1]) << 8 : 0) | (i + 2 < len ? data[i + 2] : 0);
        out.push_back(t[(n >> 18) & 63]);
        out.push_back(t[(n >> 12) & 63]);
        out.push_back(i + 1 < len ? t[(n >> 6) & 63] : '=');
        out.push_back(i + 2 < len ? t[n & 63] : '=');
    }
    return out;
}

std::string Mint() {
    // The OS's CSPRNG, as AgentShellToken's.
    std::random_device rd;
    std::uniform_int_distribution<int> dist(0, 255);
    uint8_t bytes[24];
    for (auto& b : bytes) b = static_cast<uint8_t>(dist(rd));
    std::string s = Base64(bytes, sizeof(bytes));
    for (char& c : s) c = c == '+' ? '-' : c == '/' ? '_' : c;
    return s;
}

std::string Lower(std::string s) {
    for (char& c : s) c = static_cast<char>(c >= 'A' && c <= 'Z' ? c + 32 : c);
    return s;
}

// A header's value from a raw request, "" when absent (case-insensitive name).
std::string Header(const std::string& request, const std::string& name) {
    const std::string lower = Lower(request);
    const std::string key = "\r\n" + Lower(name) + ":";
    const size_t at = lower.find(key);
    if (at == std::string::npos) return "";
    size_t start = at + key.size();
    const size_t end = request.find("\r\n", start);
    while (start < end && request[start] == ' ') ++start;
    return request.substr(start, end - start);
}

std::string WsFrame(uint8_t opcode, const std::string& payload) {
    std::string f;
    f.push_back(static_cast<char>(0x80 | opcode));
    const size_t n = payload.size();
    if (n < 126) {
        f.push_back(static_cast<char>(n));
    } else if (n < 65536) {
        f.push_back(static_cast<char>(126));
        f.push_back(static_cast<char>((n >> 8) & 0xFF));
        f.push_back(static_cast<char>(n & 0xFF));
    } else {
        f.push_back(static_cast<char>(127));
        for (int i = 7; i >= 0; --i) f.push_back(static_cast<char>((uint64_t(n) >> (i * 8)) & 0xFF));
    }
    return f + payload;
}

enum class Mode { Unknown, Line, Ws };

struct Conn {
    uint64_t id = 0;
    int sock = os::kNoSocket;
    Mode mode = Mode::Unknown;
    std::string in;       // bytes not yet a message
    std::string message;  // a WebSocket message's fragments so far
    bool closing = false; // the main thread asked; the poll thread closes it
    std::mutex sendLock;
};

class Server final : public LinkServer {
public:
    Server(int listener, int port, std::string token, std::string file, Handler handler)
        : _listener(listener), _port(port), _token(std::move(token)), _file(std::move(file)),
          _handler(std::make_shared<Handler>(std::move(handler))) {
        _thread = std::thread([this] { Loop(); });
    }

    ~Server() override {
        _stop = true;
        if (_thread.joinable()) _thread.join();
        // Nothing posted after this runs the handler.
        *_handler = nullptr;
        std::lock_guard<std::mutex> lock(_lock);
        for (auto& [id, c] : _conns) os::CloseSocket(c->sock);
        _conns.clear();
        os::CloseSocket(_listener);
        if (!_file.empty()) GetFileSystem().Delete(_file);
    }

    int Port() const override { return _port; }
    const std::string& Token() const override { return _token; }

    bool Send(uint64_t conn, const std::string& text) override {
        std::shared_ptr<Conn> c = Find(conn);
        if (!c || c->closing) return false;
        std::lock_guard<std::mutex> send(c->sendLock);
        const std::string bytes = c->mode == Mode::Ws ? WsFrame(0x1, text) : text + "\n";
        if (os::SendAll(c->sock, bytes.data(), bytes.size())) return true;
        c->closing = true;
        return false;
    }

    void Close(uint64_t conn) override {
        std::shared_ptr<Conn> c = Find(conn);
        if (!c) return;
        if (c->mode == Mode::Ws) {
            std::lock_guard<std::mutex> send(c->sendLock);
            const std::string bytes = WsFrame(0x8, "");
            os::SendAll(c->sock, bytes.data(), bytes.size());
        }
        c->closing = true;
    }

private:
    std::shared_ptr<Conn> Find(uint64_t id) {
        std::lock_guard<std::mutex> lock(_lock);
        auto it = _conns.find(id);
        return it == _conns.end() ? nullptr : it->second;
    }

    void Post(LinkEvent e) {
        std::shared_ptr<Handler> h = _handler;
        MainThreadQueue::Post([h, e = std::move(e)]() {
            if (*h) (*h)(e);
        });
    }

    void Drop(const std::shared_ptr<Conn>& c, const std::string& why) {
        {
            std::lock_guard<std::mutex> lock(_lock);
            _conns.erase(c->id);
        }
        {
            std::lock_guard<std::mutex> send(c->sendLock);
            os::CloseSocket(c->sock);
            c->sock = os::kNoSocket;
            c->closing = true;
        }
        if (c->mode != Mode::Unknown) Post({LinkEvent::Kind::Close, c->id, why, "", ""});
    }

    void Loop() {
        std::vector<int> socks;
        std::vector<std::shared_ptr<Conn>> order;
        bool readable[os::kMaxWaitSockets];
        char buf[16 * 1024];
        while (!_stop) {
            socks.assign(1, _listener);
            order.clear();
            {
                std::lock_guard<std::mutex> lock(_lock);
                for (auto& [id, c] : _conns) order.push_back(c);
            }
            for (auto& c : order) {
                if (c->closing) Drop(c, "");
            }
            order.erase(std::remove_if(order.begin(), order.end(), [](auto& c) { return c->sock == os::kNoSocket; }), order.end());
            for (auto& c : order) socks.push_back(c->sock);
            const int ready = os::WaitReadable(socks.data(), readable, static_cast<int>(socks.size()), 100);
            if (ready <= 0) continue;
            if (readable[0]) Accept();
            for (size_t i = 0; i < order.size(); ++i) {
                if (!readable[i + 1]) continue;
                const long n = os::Receive(order[i]->sock, buf, sizeof(buf));
                if (n <= 0) {
                    Drop(order[i], "");
                    continue;
                }
                order[i]->in.append(buf, static_cast<size_t>(n));
                const std::string why = Parse(*order[i]);
                if (!why.empty()) Drop(order[i], why);
            }
        }
    }

    void Accept() {
        const int sock = os::Accept(_listener);
        if (sock == os::kNoSocket) return;
        std::lock_guard<std::mutex> lock(_lock);
        if (static_cast<int>(_conns.size()) >= kMaxConnections) {
            os::CloseSocket(sock);
            return;
        }
        os::SetNoSigPipe(sock);
        // A send never holds the main thread long: a reader that stalls is closed.
        os::SetSocketTimeouts(sock, 0, 250);
        auto c = std::make_shared<Conn>();
        c->id = ++_next;
        c->sock = sock;
        _conns[c->id] = c;
    }

    // Whole messages out of c.in; "" or why the connection must close.
    std::string Parse(Conn& c) {
        if (c.mode == Mode::Unknown) {
            // A WebSocket opens with "GET "; anything else is a plain socket.
            if (c.in.size() < 4 && std::string("GET ").compare(0, c.in.size(), c.in) == 0) return "";
            if (c.in.compare(0, 4, "GET ") != 0) {
                c.mode = Mode::Line;
                Post({LinkEvent::Kind::Open, c.id, "", "line", ""});
            } else {
                const size_t end = c.in.find("\r\n\r\n");
                if (end == std::string::npos) return c.in.size() > kMaxUpgrade ? "The upgrade request is too long." : "";
                const std::string request = c.in.substr(0, end + 2);
                c.in.erase(0, end + 4);
                const std::string key = Header(request, "Sec-WebSocket-Key");
                const bool path = request.compare(0, 10, "GET /link ") == 0 || request.compare(0, 10, "GET /link?") == 0;
                if (key.empty() || !path) {
                    const char* no = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    os::SendAll(c.sock, no, std::strlen(no));
                    return "Not a WebSocket to /link.";
                }
                const auto digest = Sha1(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
                const std::string reply = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                    + Base64(digest.data(), digest.size()) + "\r\n\r\n";
                {
                    std::lock_guard<std::mutex> send(c.sendLock);
                    if (!os::SendAll(c.sock, reply.data(), reply.size())) return "The upgrade could not be answered.";
                }
                c.mode = Mode::Ws;
                Post({LinkEvent::Kind::Open, c.id, "", "ws", Header(request, "Origin")});
            }
        }
        return c.mode == Mode::Line ? Lines(c) : Frames(c);
    }

    std::string Lines(Conn& c) {
        size_t start = 0;
        for (size_t nl; (nl = c.in.find('\n', start)) != std::string::npos; start = nl + 1) {
            std::string line = c.in.substr(start, nl - start);
            if (!line.empty() && line.back() == '\r') line.pop_back();
            if (!line.empty()) Post({LinkEvent::Kind::Message, c.id, std::move(line), "", ""});
        }
        c.in.erase(0, start);
        return c.in.size() > kMaxMessage ? "A line is longer than 64 KB." : "";
    }

    std::string Frames(Conn& c) {
        for (;;) {
            if (c.in.size() < 2) return "";
            const auto* p = reinterpret_cast<const uint8_t*>(c.in.data());
            const bool fin = p[0] & 0x80;
            const uint8_t op = p[0] & 0x0F;
            const bool masked = p[1] & 0x80;
            uint64_t len = p[1] & 0x7F;
            size_t at = 2;
            if (len == 126) {
                if (c.in.size() < 4) return "";
                len = (uint64_t(p[2]) << 8) | p[3];
                at = 4;
            } else if (len == 127) {
                if (c.in.size() < 10) return "";
                len = 0;
                for (int i = 0; i < 8; ++i) len = (len << 8) | p[2 + i];
                at = 10;
            }
            if (!masked) return "A client's frame must be masked.";
            if (len > kMaxMessage || c.message.size() + len > kMaxMessage) return "A message is longer than 64 KB.";
            if (c.in.size() < at + 4 + len) return "";
            const uint8_t* mask = p + at;
            std::string payload(static_cast<size_t>(len), '\0');
            for (size_t i = 0; i < len; ++i) payload[i] = static_cast<char>(p[at + 4 + i] ^ mask[i % 4]);
            c.in.erase(0, at + 4 + static_cast<size_t>(len));
            if (op == 0x8) return "";
            if (op == 0x9) {
                std::lock_guard<std::mutex> send(c.sendLock);
                const std::string pong = WsFrame(0xA, payload);
                os::SendAll(c.sock, pong.data(), pong.size());
                continue;
            }
            if (op == 0xA) continue;
            if (op == 0x2) return "Binary frames are not part of the link.";
            if (op == 0x1 || op == 0x0) {
                c.message += payload;
                if (fin) {
                    Post({LinkEvent::Kind::Message, c.id, std::move(c.message), "", ""});
                    c.message.clear();
                }
            }
        }
    }

    int _listener;
    int _port;
    std::string _token;
    std::string _file;
    std::shared_ptr<Handler> _handler;
    std::thread _thread;
    std::atomic<bool> _stop{false};
    std::mutex _lock;
    std::unordered_map<uint64_t, std::shared_ptr<Conn>> _conns;
    uint64_t _next = 0;
};

} // namespace

std::unique_ptr<LinkServer> LinkServer::Start(int first, int last, const std::string& dir, Handler handler, std::string* error) {
    os::StartSockets();
    int listener = os::kNoSocket;
    int lastError = 0;
    for (int port = first; port <= last && listener == os::kNoSocket; ++port) {
        listener = os::OpenLoopbackListener(false, port, &lastError);
    }
    if (listener == os::kNoSocket) {
        if (error) *error = "No free port from " + std::to_string(first) + " to " + std::to_string(last) + " (error " + std::to_string(lastError) + ").";
        return nullptr;
    }
    const int port = os::ListenerPort(listener);
    std::string token = Mint();
    std::string file;
    if (!dir.empty()) {
        IFileSystem& fs = GetFileSystem();
        const long pid = os::CurrentProcessId();
        file = os::JoinPath(dir, std::to_string(pid) + ".json");
        const std::string body = "{\"link\":1,\"port\":" + std::to_string(port) + ",\"token\":\"" + token + "\",\"pid\":" + std::to_string(pid) + ",\"app\":\"Magerie\"}\n";
        if (std::holds_alternative<FSError>(fs.EnsurePrivateDir(dir)) || std::holds_alternative<FSError>(fs.WriteFileAtomic(file, body, 0600, false))) {
            if (error) *error = "The link's file could not be written in " + dir + ".";
            os::CloseSocket(listener);
            return nullptr;
        }
    }
    return std::make_unique<Server>(listener, port, std::move(token), std::move(file), std::move(handler));
}

} // namespace magerie
