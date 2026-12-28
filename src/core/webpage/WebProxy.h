// WebProxy: the Webpage node's web view connects through this loopback HTTP
// proxy (README.md, Security, has the exceptions). It resolves the host
// itself, refuses one with any private address, and connects to the very
// address it checked: the name check (IsRenderableWebUrl) cannot see what a
// name resolves to, and a name may answer differently from one lookup to the
// next (DNS rebinding).
//
// It speaks CONNECT (https, wss) and absolute-form http:// requests, one per
// connection. Its threads (one accepting, one per connection) never touch the
// main thread; the destructor ends every wait at once and joins them.
#pragma once

#include "os/Socket.h"

#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

/** Where names and connections go; a test replaces both. */
struct WebProxyNet {
    /** Every address of a host name; `wake` ends the wait (os::ResolveHost). */
    std::function<std::vector<os::IpAddress>(const std::string& host, int timeoutMs, int wake)> resolve = os::ResolveHost;
    /** A non-blocking connection to a checked address (os::StartConnect). */
    std::function<int(const os::IpAddress& ip, int port)> connect = os::StartConnect;
};

class WebProxy {
public:
    /** A proxy listening on 127.0.0.1 at a port the OS picked, or null. */
    static std::unique_ptr<WebProxy> Start(WebProxyNet net = DefaultNet());
    ~WebProxy();

    WebProxy(const WebProxy&) = delete;
    WebProxy& operator=(const WebProxy&) = delete;

    int Port() const;

    // What FailureFor answers.
    static constexpr const char* kPrivate = "Blocked: a local or private address";
    static constexpr const char* kNoSuchHost = "The server could not be found";
    static constexpr const char* kUnreachable = "The server could not be reached";
    /** What a renderer says instead of the last two on a machine set to use a
     *  proxy: this one connects directly, as a system proxy would look the
     *  name up again and could connect to another address than the checked. */
    static constexpr const char* kNeedsSystemProxy = "Not reachable without this computer's proxy";

    /** Why the last connection to this URL's host failed, user-facing, or
     *  empty when it connected or none was asked for. */
    std::string FailureFor(const std::string& url) const;

    /** Test mode: the net of proxies started after this; {} is the real one. */
    static void SetDefaultNetForTests(WebProxyNet net);

private:
    struct Impl;   // the threads, sockets and tunnels
    explicit WebProxy(std::unique_ptr<Impl> impl);
    static WebProxyNet DefaultNet();

    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
