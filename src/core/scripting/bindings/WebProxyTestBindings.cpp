// magerie.webpage._proxy*ForTests (magerie-webpage.d.ts): the Webpage node's
// proxy (webpage/WebProxy.h) with names a test makes up and one origin on
// 127.0.0.1 behind every address, so nothing asks a name server or leaves the
// machine. WebpageBindings::Register calls it.

#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/bindings/WebpageBindings.h"
#include "json/Json.h"
#include "webpage/PublicAddress.h"
#include "webpage/WebProxy.h"
#include "webpage/WebpageRenderer.h"

#include <algorithm>
#include <chrono>
#include <list>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace magerie {
namespace {

using Clock = std::chrono::steady_clock;

struct EventLog {
    std::mutex mutex;
    std::vector<std::string> lines;
    void Add(std::string line) {
        std::lock_guard<std::mutex> lock(mutex);
        lines.push_back(std::move(line));
    }
};

// A server that logs each request head and answers it, or sends every byte
// back when the first is "!" (an open tunnel), up to a ".".
class Origin {
public:
    explicit Origin(std::shared_ptr<EventLog> log) : _log(std::move(log)) {
        os::StartSockets();
        _wake = os::OpenWakeSocket();
        _listener = os::OpenLoopbackListener(false, 0, nullptr, 64);
        _accepting = std::thread([this] {
            for (;;) {
                os::SocketWait waits[2] = {{_wake, true}, {_listener, true}};
                if (os::WaitSockets(waits, 2, -1) < 0 || waits[0].readable) return;
                const int sock = os::Accept(_listener);
                if (sock == os::kNoSocket) continue;
                os::SetNoSigPipe(sock);
                os::SetNonBlocking(sock);
                _serving.emplace_back([this, sock] {
                    Serve(sock);
                    os::CloseSocket(sock);
                });
            }
        });
    }
    ~Origin() {
        os::WakeSocket(_wake);
        _accepting.join();
        for (std::thread& t : _serving) t.join();
        os::CloseSocket(_listener);
        os::CloseSocket(_wake);
        os::StopSockets();
    }
    int Port() const { return os::ListenerPort(_listener); }

private:
    bool Ready(int sock, bool write) {
        os::SocketWait waits[2] = {{sock, !write, write}, {_wake, true}};
        return os::WaitSockets(waits, 2, 10000) > 0 && !waits[1].readable;
    }
    void Send(int sock, const char* data, size_t len) {
        while (len > 0 && Ready(sock, true)) {
            const long n = os::SendSome(sock, data, len);
            if (n == os::kSocketFailed) return;
            if (n > 0) { data += n; len -= static_cast<size_t>(n); }
        }
    }
    void Serve(int sock) {
        std::string head;
        char buf[8192];
        bool echo = false;
        while (Ready(sock, false)) {
            const long n = os::ReceiveSome(sock, buf, sizeof(buf));
            if (n == os::kWouldBlock) continue;
            if (n <= 0) return;
            if (head.empty()) {
                echo = buf[0] == '!';
                const bool request = buf[0] >= 'A' && buf[0] <= 'Z';
                if (!request) _log->Add(echo ? "origin echoes" : "origin got bytes");
                if (!request && !echo) return;
            }
            if (echo) {
                head = "!";
                Send(sock, buf, static_cast<size_t>(n));
                if (buf[n - 1] == '.') return;
                continue;
            }
            head.append(buf, static_cast<size_t>(n));
            if (head.find("\r\n\r\n") == std::string::npos) continue;
            _log->Add("origin got " + head.substr(0, head.find("\r\n\r\n")));
            const std::string answer = "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 6\r\nConnection: close\r\n\r\norigin";
            Send(sock, answer.data(), answer.size());
            return;
        }
    }

    std::shared_ptr<EventLog> _log;
    int _wake = os::kNoSocket;
    int _listener = os::kNoSocket;
    std::thread _accepting;
    std::list<std::thread> _serving;   // the accepting thread's, until joined
};

struct ProxyFixture {
    std::shared_ptr<EventLog> log = std::make_shared<EventLog>();
    std::unique_ptr<Origin> origin;
    std::unique_ptr<WebProxy> proxy;
    std::vector<int> held;
};
std::unique_ptr<ProxyFixture> g_fixture;

// Each lookup of a name takes its next answer, the last one again and again.
struct Names {
    std::mutex mutex;
    json::Value byHost;
    std::map<std::string, size_t> asked;
    std::vector<os::IpAddress> Next(const std::string& host) {
        std::lock_guard<std::mutex> lock(mutex);
        std::vector<os::IpAddress> out;
        const json::Value* answers = byHost.FindArray(host);
        if (!answers || answers->AsArray().empty()) return out;
        const size_t turn = std::min(asked[host]++, answers->AsArray().size() - 1);
        for (const json::Value& text : answers->AsArray()[turn].AsArray()) {
            os::IpAddress ip;
            if (os::ParseIp(text.AsString(), &ip)) out.push_back(ip);
        }
        return out;
    }
};

WebProxyNet FixtureNet(std::shared_ptr<EventLog> log, std::shared_ptr<Names> names, int originPort) {
    WebProxyNet net;
    net.resolve = [log, names](const std::string& host, int timeoutMs, int wake) {
        log->Add("resolve " + host);
        if (host == "hangs.test") {
            os::SocketWait wait{wake, true};
            os::WaitSockets(&wait, 1, timeoutMs);
        }
        return names->Next(host);
    };
    net.connect = [log, originPort](const os::IpAddress& ip, int port) {
        const std::string address = os::FormatIp(ip);
        log->Add("connect " + address + " " + std::to_string(port));
        if (address == "2001:db8::dead") return os::kNoSocket;
        os::IpAddress loopback;
        os::ParseIp("127.0.0.1", &loopback);
        return os::StartConnect(loopback, originPort);
    };
    return net;
}

std::string Text(JSContext* c, ::JSValueConst v) {
    size_t len = 0;
    const char* s = JS_ToCStringLen(c, &len, v);
    std::string out = s ? std::string(s, len) : std::string();
    JS_FreeCString(c, s);
    return out;
}

// Sends `bytes` to the proxy and reads what comes back until it closes, or
// nothing came for `quietMs`.
std::string Exchange(int port, const std::string& bytes, int quietMs, bool* closed) {
    std::string got;
    const int sock = os::ConnectLoopback(port);
    if (sock == os::kNoSocket) return got;
    os::SetNoSigPipe(sock);
    os::SetNonBlocking(sock);
    size_t sent = 0;
    std::vector<char> buf(64 * 1024);
    for (;;) {
        os::SocketWait wait{sock, true, sent < bytes.size()};
        if (os::WaitSockets(&wait, 1, quietMs) <= 0) break;
        if (wait.writable) {
            const long n = os::SendSome(sock, bytes.data() + sent, bytes.size() - sent);
            if (n > 0) sent += static_cast<size_t>(n);
            if (n == os::kSocketFailed) sent = bytes.size();
        }
        if (!wait.readable) continue;
        const long n = os::ReceiveSome(sock, buf.data(), buf.size());
        if (n == os::kWouldBlock) continue;
        *closed = n <= 0;
        if (n <= 0) break;
        got.append(buf.data(), static_cast<size_t>(n));
    }
    os::CloseSocket(sock);
    return got;
}

double StopFixture() {
    if (!g_fixture) return 0;
    WebProxy::SetDefaultNetForTests({});
    GetWebpageRenderer().CancelAll();
    const auto from = Clock::now();
    g_fixture->proxy.reset();
    const double ms = std::chrono::duration<double, std::milli>(Clock::now() - from).count();
    for (int sock : g_fixture->held) os::CloseSocket(sock);
    g_fixture.reset();
    return ms;
}

}  // namespace

void RegisterWebProxyTestAPIs(JSRuntime& runtime, JSValue& webpage) {
    SetTestOnlyProperty(webpage, "_isPublicAddressForTests", runtime.NewFunction("_isPublicAddressForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            os::IpAddress ip;
            if (argc < 1 || !os::ParseIp(Text(c, argv[0]), &ip)) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewBool(c, IsPublicAddress(ip)));
        }));

    SetTestOnlyProperty(webpage, "_proxyStartForTests", runtime.NewFunction("_proxyStartForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            StopFixture();
            auto names = std::make_shared<Names>();
            ::JSValue text = argc > 0 ? JS_JSONStringify(c, argv[0], JS_UNDEFINED, JS_UNDEFINED) : JS_UNDEFINED;
            const bool read = json::Parse(Text(c, text), names->byHost);
            JS_FreeValue(c, text);
            if (!read) return JSValue(c, JS_ThrowTypeError(c, "_proxyStartForTests: { name: [[address]] }"));
            // A warm view keeps the proxy it was made with.
            GetWebpageRenderer().CancelAll();
            g_fixture = std::make_unique<ProxyFixture>();
            g_fixture->origin = std::make_unique<Origin>(g_fixture->log);
            const WebProxyNet net = FixtureNet(g_fixture->log, names, g_fixture->origin->Port());
            WebProxy::SetDefaultNetForTests(net);
            g_fixture->proxy = WebProxy::Start(net);
            return JSValue(c, JS_NewInt32(c, g_fixture->proxy ? g_fixture->origin->Port() : 0));
        }));

    SetTestOnlyProperty(webpage, "_proxyExchangeForTests", runtime.NewFunction("_proxyExchangeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !g_fixture || !g_fixture->proxy) return JSValue(c, JS_NULL);
            int quietMs = 1500;
            if (argc > 1 && JS_IsNumber(argv[1])) JS_ToInt32(c, &quietMs, argv[1]);
            bool closed = false;
            const std::string got = Exchange(g_fixture->proxy->Port(), Text(c, argv[0]), quietMs, &closed);
            ::JSValue out = JS_NewObject(c);
            JS_SetPropertyStr(c, out, "text", JS_NewStringLen(c, got.data(), got.size()));
            JS_SetPropertyStr(c, out, "closed", JS_NewBool(c, closed));
            return JSValue(c, out);
        }));

    SetTestOnlyProperty(webpage, "_proxyHoldForTests", runtime.NewFunction("_proxyHoldForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !g_fixture || !g_fixture->proxy) return JSValue(c, JS_FALSE);
            const std::string bytes = Text(c, argv[0]);
            const int sock = os::ConnectLoopback(g_fixture->proxy->Port());
            if (sock == os::kNoSocket) return JSValue(c, JS_FALSE);
            g_fixture->held.push_back(sock);
            return JSValue(c, JS_NewBool(c, bytes.empty() || os::SendAll(sock, bytes.data(), bytes.size())));
        }));

    SetTestOnlyProperty(webpage, "_proxyLogForTests", runtime.NewFunction("_proxyLogForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue {
            ::JSValue out = JS_NewArray(c);
            if (!g_fixture) return JSValue(c, out);
            std::lock_guard<std::mutex> lock(g_fixture->log->mutex);
            uint32_t i = 0;
            for (const std::string& line : g_fixture->log->lines) JS_SetPropertyUint32(c, out, i++, JS_NewStringLen(c, line.data(), line.size()));
            return JSValue(c, out);
        }));

    SetTestOnlyProperty(webpage, "_proxyFailureForTests", runtime.NewFunction("_proxyFailureForTests",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !g_fixture || !g_fixture->proxy) return JSValue(c, JS_NULL);
            return JSValue(c, JS_NewString(c, g_fixture->proxy->FailureFor(Text(c, argv[0])).c_str()));
        }));

    SetTestOnlyProperty(webpage, "_proxyStopForTests", runtime.NewFunction("_proxyStopForTests",
        [](JSContext* c, int, ::JSValue*) -> JSValue { return JSValue(c, JS_NewFloat64(c, StopFixture())); }));
}

} // namespace magerie
