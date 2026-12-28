#include "os/Socket.h"
#include <algorithm>
#include <arpa/inet.h>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <dns_sd.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>
#include <libproc.h>
#include <sys/proc_info.h>
#include <string>
#include <vector>

namespace magerie::os {

bool StartSockets() { return true; }
void StopSockets() {}

void SetNoSigPipe(int sock) {
#ifdef SO_NOSIGPIPE
    int nosig = 1;
    setsockopt(sock, SOL_SOCKET, SO_NOSIGPIPE, &nosig, sizeof(nosig));
#else
    (void)sock;
#endif
}

int OpenLoopbackListener(bool ipv6, int port, int* errorOut, int backlog) {
    const int sock = socket(ipv6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0);
    if (sock < 0) {
        if (errorOut) *errorOut = errno;
        return kNoSocket;
    }
    int opt = 1;
    setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));
    SetNoSigPipe(sock);

    int rc;
    if (ipv6) {
        setsockopt(sock, IPPROTO_IPV6, IPV6_V6ONLY, &opt, sizeof(opt));
        struct sockaddr_in6 addr6{};
        addr6.sin6_family = AF_INET6;
        addr6.sin6_port = htons(static_cast<uint16_t>(port));
        addr6.sin6_addr.s6_addr[15] = 1; // ::1
        rc = bind(sock, reinterpret_cast<struct sockaddr*>(&addr6), sizeof(addr6));
    } else {
        struct sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_port = htons(static_cast<uint16_t>(port));
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        rc = bind(sock, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr));
    }
    if (rc < 0 || listen(sock, backlog) < 0) {
        if (errorOut) *errorOut = errno;
        close(sock);
        return kNoSocket;
    }
    return sock;
}

int ListenerPort(int listener) {
    struct sockaddr_storage addr{};
    socklen_t len = sizeof(addr);
    if (getsockname(listener, reinterpret_cast<struct sockaddr*>(&addr), &len) != 0) return 0;
    return ntohs(addr.ss_family == AF_INET6 ? reinterpret_cast<const struct sockaddr_in6*>(&addr)->sin6_port
                                            : reinterpret_cast<const struct sockaddr_in*>(&addr)->sin_port);
}

bool IsIPv6Unavailable(int error) {
    return error == EAFNOSUPPORT || error == EADDRNOTAVAIL || error == EPROTONOSUPPORT;
}

int ConnectLoopback(int port) {
    const int sock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock < 0) return kNoSocket;
    struct sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(port));
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (connect(sock, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) != 0) {
        close(sock);
        return kNoSocket;
    }
    return sock;
}

int Accept(int listener) {
    struct sockaddr_storage clientAddr{};
    socklen_t clientLen = sizeof(clientAddr);
    const int sock = accept(listener, reinterpret_cast<struct sockaddr*>(&clientAddr), &clientLen);
    return sock < 0 ? kNoSocket : sock;
}

void CloseSocket(int sock) {
    close(sock);
}

void SetSocketTimeouts(int sock, int recvMs, int sendMs) {
    struct timeval rcv;
    rcv.tv_sec = recvMs / 1000;
    rcv.tv_usec = (recvMs % 1000) * 1000;
    struct timeval snd;
    snd.tv_sec = sendMs / 1000;
    snd.tv_usec = (sendMs % 1000) * 1000;
    setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &rcv, sizeof(rcv));
    setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, &snd, sizeof(snd));
}

bool SendAll(int sock, const char* data, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        const ssize_t n = send(sock, data + sent, len - sent, 0);
        if (n <= 0) return false;
        sent += static_cast<size_t>(n);
    }
    return true;
}

long Receive(int sock, char* buf, size_t len) {
    return static_cast<long>(recv(sock, buf, len, 0));
}

int LastSocketError() {
    return errno;
}

int WaitReadable(const int* socks, bool* readable, int count, int timeoutMs) {
    struct pollfd pfds[kMaxWaitSockets]{};
    if (count < 0 || count > kMaxWaitSockets) return -1;
    for (int i = 0; i < count; ++i) {
        pfds[i].fd = socks[i];
        pfds[i].events = POLLIN;
    }
    const int ready = poll(pfds, static_cast<nfds_t>(count), timeoutMs);
    for (int i = 0; i < count; ++i) readable[i] = ready > 0 && (pfds[i].revents & (POLLIN | POLLHUP | POLLERR));
    return ready;
}

bool ParseIp(const std::string& text, IpAddress* out) {
    IpAddress ip;
    if (inet_pton(AF_INET, text.c_str(), ip.bytes.data()) != 1) {
        if (inet_pton(AF_INET6, text.c_str(), ip.bytes.data()) != 1) return false;
        ip.v6 = true;
    }
    if (out) *out = ip;
    return true;
}

std::string FormatIp(const IpAddress& ip) {
    char text[INET6_ADDRSTRLEN] = {};
    inet_ntop(ip.v6 ? AF_INET6 : AF_INET, ip.bytes.data(), text, sizeof(text));
    return text;
}

int OpenWakeSocket() {
    // UDP connected to itself: only its own datagram arrives.
    const int sock = socket(AF_INET, SOCK_DGRAM, 0);
    if (sock < 0) return kNoSocket;
    struct sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    socklen_t len = sizeof(addr);
    if (bind(sock, reinterpret_cast<struct sockaddr*>(&addr), len) != 0
        || getsockname(sock, reinterpret_cast<struct sockaddr*>(&addr), &len) != 0
        || connect(sock, reinterpret_cast<struct sockaddr*>(&addr), len) != 0) {
        close(sock);
        return kNoSocket;
    }
    return sock;
}

void WakeSocket(int wake) {
    send(wake, "", 1, 0);
}

namespace {

struct Lookup {
    std::vector<IpAddress> found;
    bool answered4 = false;
    bool answered6 = false;
    bool more = false;
};

void DNSSD_API OnAddress(DNSServiceRef, DNSServiceFlags flags, uint32_t, DNSServiceErrorType error, const char*,
                         const struct sockaddr* addr, uint32_t, void* context) {
    auto* lookup = static_cast<Lookup*>(context);
    lookup->more = flags & kDNSServiceFlagsMoreComing;
    if (!addr) return;
    // A family with no address answers with an error, its family set.
    (addr->sa_family == AF_INET6 ? lookup->answered6 : lookup->answered4) = true;
    if (error != kDNSServiceErr_NoError || !(flags & kDNSServiceFlagsAdd)) return;
    IpAddress ip;
    if (addr->sa_family == AF_INET6) {
        ip.v6 = true;
        std::memcpy(ip.bytes.data(), &reinterpret_cast<const struct sockaddr_in6*>(addr)->sin6_addr, 16);
    } else {
        std::memcpy(ip.bytes.data(), &reinterpret_cast<const struct sockaddr_in*>(addr)->sin_addr, 4);
    }
    lookup->found.push_back(ip);
}

} // namespace

// DNSServiceGetAddrInfo rather than getaddrinfo, which cannot be stopped: a
// name server that never answers would hold a joining thread for 30 s.
std::vector<IpAddress> ResolveHost(const std::string& host, int timeoutMs, int wake) {
    // Once one family answered, the other gets this long.
    constexpr int kSecondFamilyMs = 300;
    using Clock = std::chrono::steady_clock;
    Lookup lookup;
    DNSServiceRef ref = nullptr;
    if (DNSServiceGetAddrInfo(&ref, kDNSServiceFlagsReturnIntermediates, kDNSServiceInterfaceIndexAny,
                              kDNSServiceProtocol_IPv4 | kDNSServiceProtocol_IPv6, host.c_str(), OnAddress, &lookup)
        != kDNSServiceErr_NoError)
        return {};
    auto deadline = Clock::now() + std::chrono::milliseconds(timeoutMs);
    bool shortened = false;
    while (!(lookup.answered4 && lookup.answered6 && !lookup.more)) {
        if ((lookup.answered4 || lookup.answered6) && !shortened) {
            shortened = true;
            deadline = std::min(deadline, Clock::now() + std::chrono::milliseconds(kSecondFamilyMs));
        }
        const auto left = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now()).count();
        if (left <= 0) break;
        SocketWait waits[2] = {{DNSServiceRefSockFD(ref), true}, {wake, true}};
        const int ready = WaitSockets(waits, 2, static_cast<int>(left));
        if (ready < 0 || waits[1].readable) {
            lookup.found.clear();
            break;
        }
        if (waits[0].readable && DNSServiceProcessResult(ref) != kDNSServiceErr_NoError) break;
    }
    DNSServiceRefDeallocate(ref);
    return lookup.found;
}

void SetNonBlocking(int sock) {
    fcntl(sock, F_SETFL, fcntl(sock, F_GETFL, 0) | O_NONBLOCK);
}

int StartConnect(const IpAddress& ip, int port) {
    const int sock = socket(ip.v6 ? AF_INET6 : AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (sock < 0) return kNoSocket;
    SetNoSigPipe(sock);
    SetNonBlocking(sock);
    int rc;
    if (ip.v6) {
        struct sockaddr_in6 addr6{};
        addr6.sin6_family = AF_INET6;
        addr6.sin6_port = htons(static_cast<uint16_t>(port));
        std::memcpy(&addr6.sin6_addr, ip.bytes.data(), 16);
        rc = connect(sock, reinterpret_cast<struct sockaddr*>(&addr6), sizeof(addr6));
    } else {
        struct sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_port = htons(static_cast<uint16_t>(port));
        std::memcpy(&addr.sin_addr, ip.bytes.data(), 4);
        rc = connect(sock, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr));
    }
    if (rc != 0 && errno != EINPROGRESS) {
        close(sock);
        return kNoSocket;
    }
    return sock;
}

bool ConnectSucceeded(int sock) {
    int error = 0;
    socklen_t len = sizeof(error);
    return getsockopt(sock, SOL_SOCKET, SO_ERROR, &error, &len) == 0 && error == 0;
}

long SendSome(int sock, const char* data, size_t len) {
    const ssize_t n = send(sock, data, len, 0);
    if (n >= 0) return static_cast<long>(n);
    return errno == EWOULDBLOCK || errno == EAGAIN || errno == EINTR ? kWouldBlock : kSocketFailed;
}

long ReceiveSome(int sock, char* buf, size_t len) {
    const ssize_t n = recv(sock, buf, len, 0);
    if (n >= 0) return static_cast<long>(n);
    return errno == EWOULDBLOCK || errno == EAGAIN || errno == EINTR ? kWouldBlock : kSocketFailed;
}

void ShutdownSend(int sock) {
    shutdown(sock, SHUT_WR);
}

int WaitSockets(SocketWait* waits, int count, int timeoutMs) {
    struct pollfd pfds[kMaxWaits]{};
    if (count < 0 || count > kMaxWaits) return -1;
    for (int i = 0; i < count; ++i) {
        SocketWait& w = waits[i];
        w.readable = w.writable = false;
        pfds[i].fd = w.wantRead || w.wantWrite ? w.sock : -1;
        pfds[i].events = static_cast<short>((w.wantRead ? POLLIN : 0) | (w.wantWrite ? POLLOUT : 0));
    }
    const int ready = poll(pfds, static_cast<nfds_t>(count), timeoutMs);
    if (ready < 0) return errno == EINTR ? 0 : -1;
    for (int i = 0; i < count; ++i) {
        const bool gone = pfds[i].revents & (POLLHUP | POLLERR | POLLNVAL);
        waits[i].readable = waits[i].wantRead && (gone || (pfds[i].revents & POLLIN));
        waits[i].writable = waits[i].wantWrite && (gone || (pfds[i].revents & POLLOUT));
    }
    return ready;
}

std::string DescribeListeners(int port) {
    std::vector<pid_t> pids(static_cast<size_t>(proc_listallpids(nullptr, 0)) + 64);
    const int count = proc_listallpids(pids.data(), static_cast<int>(pids.size() * sizeof(pid_t)));
    std::string out;
    for (int i = 0; i < count; i++) {
        const pid_t pid = pids[static_cast<size_t>(i)];
        const int bytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, nullptr, 0);
        if (bytes <= 0) continue;  // another user's process, or gone
        std::vector<proc_fdinfo> fds(static_cast<size_t>(bytes) / sizeof(proc_fdinfo));
        const int got = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, fds.data(), static_cast<int>(fds.size() * sizeof(proc_fdinfo)));
        bool listens = false;
        for (size_t f = 0; got > 0 && f < static_cast<size_t>(got) / sizeof(proc_fdinfo) && !listens; f++) {
            if (fds[f].proc_fdtype != PROX_FDTYPE_SOCKET) continue;
            socket_fdinfo si{};
            if (proc_pidfdinfo(pid, fds[f].proc_fd, PROC_PIDFDSOCKETINFO, &si, sizeof(si)) != static_cast<int>(sizeof(si))) continue;
            if (si.psi.soi_kind != SOCKINFO_TCP) continue;
            const tcp_sockinfo& tcp = si.psi.soi_proto.pri_tcp;
            listens = tcp.tcpsi_state == TSI_S_LISTEN && ntohs(static_cast<uint16_t>(tcp.tcpsi_ini.insi_lport)) == port;
        }
        if (!listens) continue;
        if (!out.empty()) out += "; ";
        if (pid == getpid()) { out += "this process"; continue; }
        char path[PROC_PIDPATHINFO_MAXSIZE] = {};
        if (proc_pidpath(pid, path, sizeof(path)) <= 0) proc_name(pid, path, sizeof(path));
        out += "pid " + std::to_string(pid) + " " + path;
        proc_vnodepathinfo vp{};
        if (proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &vp, sizeof(vp)) == static_cast<int>(sizeof(vp)) && vp.pvi_cdir.vip_path[0])
            out += std::string(" (cwd ") + vp.pvi_cdir.vip_path + ")";
    }
    return out;
}

} // namespace magerie::os
