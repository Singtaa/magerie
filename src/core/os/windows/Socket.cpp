#include "os/Socket.h"
#include "os/WinString.h"
#include <chrono>
#include <cstdint>
#include <cstring>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <windows.h>
#include <set>
#include <string>
#include <vector>

#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "iphlpapi.lib")

namespace magerie::os {

namespace {

// Winsock hands out SOCKET (an unsigned handle); the server keeps ints, as
// the POSIX side does. A loopback server's handles fit.
SOCKET S(int sock) { return static_cast<SOCKET>(sock); }

} // namespace

bool StartSockets() {
    WSADATA wsaData;
    return WSAStartup(MAKEWORD(2, 2), &wsaData) == 0;
}

void StopSockets() {
    WSACleanup();
}

void SetNoSigPipe(int sock) {
    (void)sock;  // Windows raises no SIGPIPE
}

int OpenLoopbackListener(bool ipv6, int port, int* errorOut, int backlog) {
    const SOCKET raw = socket(ipv6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0);
    if (raw == INVALID_SOCKET) {
        if (errorOut) *errorOut = WSAGetLastError();
        return kNoSocket;
    }
    const int sock = static_cast<int>(raw);
    int opt = 1;
    setsockopt(raw, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char*>(&opt), sizeof(opt));

    int rc;
    if (ipv6) {
        setsockopt(raw, IPPROTO_IPV6, IPV6_V6ONLY, reinterpret_cast<const char*>(&opt), sizeof(opt));
        struct sockaddr_in6 addr6{};
        addr6.sin6_family = AF_INET6;
        addr6.sin6_port = htons(static_cast<uint16_t>(port));
        addr6.sin6_addr.s6_addr[15] = 1; // ::1
        rc = bind(raw, reinterpret_cast<struct sockaddr*>(&addr6), sizeof(addr6));
    } else {
        struct sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_port = htons(static_cast<uint16_t>(port));
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        rc = bind(raw, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr));
    }
    if (rc < 0 || listen(raw, backlog) < 0) {
        if (errorOut) *errorOut = WSAGetLastError();
        closesocket(raw);
        return kNoSocket;
    }
    return sock;
}

int ListenerPort(int listener) {
    struct sockaddr_storage addr{};
    int len = sizeof(addr);
    if (getsockname(S(listener), reinterpret_cast<struct sockaddr*>(&addr), &len) != 0) return 0;
    return ntohs(addr.ss_family == AF_INET6 ? reinterpret_cast<const struct sockaddr_in6*>(&addr)->sin6_port
                                            : reinterpret_cast<const struct sockaddr_in*>(&addr)->sin_port);
}

bool IsIPv6Unavailable(int error) {
    return error == WSAEAFNOSUPPORT || error == WSAEADDRNOTAVAIL || error == WSAEPROTONOSUPPORT;
}

int ConnectLoopback(int port) {
    const SOCKET raw = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (raw == INVALID_SOCKET) return kNoSocket;
    struct sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(port));
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (connect(raw, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr)) != 0) {
        closesocket(raw);
        return kNoSocket;
    }
    return static_cast<int>(raw);
}

int Accept(int listener) {
    struct sockaddr_storage clientAddr{};
    int clientLen = sizeof(clientAddr);
    const SOCKET raw = accept(S(listener), reinterpret_cast<struct sockaddr*>(&clientAddr), &clientLen);
    return raw == INVALID_SOCKET ? kNoSocket : static_cast<int>(raw);
}

void CloseSocket(int sock) {
    closesocket(S(sock));
}

// Winsock takes a DWORD of MILLISECONDS here, where POSIX takes a timeval.
// Handing it a timeval{5, 0} set the receive timeout to 5 ms: on a busy
// loopback the request bytes often land a few ms after accept(), the first
// recv() timed out (WSAETIMEDOUT) with nothing read, and the client saw
// about one request in four aborted with no response (#618 P3).
void SetSocketTimeouts(int sock, int recvMs, int sendMs) {
    const DWORD rcv = static_cast<DWORD>(recvMs);
    const DWORD snd = static_cast<DWORD>(sendMs);
    setsockopt(S(sock), SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&rcv), sizeof(rcv));
    setsockopt(S(sock), SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&snd), sizeof(snd));
}

bool SendAll(int sock, const char* data, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        const int n = send(S(sock), data + sent, static_cast<int>(len - sent), 0);
        if (n <= 0) return false;
        sent += static_cast<size_t>(n);
    }
    return true;
}

long Receive(int sock, char* buf, size_t len) {
    return static_cast<long>(recv(S(sock), buf, static_cast<int>(len), 0));
}

int LastSocketError() {
    return WSAGetLastError();
}

int WaitReadable(const int* socks, bool* readable, int count, int timeoutMs) {
    WSAPOLLFD pfds[kMaxWaitSockets]{};
    if (count < 0 || count > kMaxWaitSockets) return -1;
    for (int i = 0; i < count; ++i) {
        pfds[i].fd = S(socks[i]);
        pfds[i].events = POLLIN;
    }
    const int ready = WSAPoll(pfds, static_cast<ULONG>(count), timeoutMs);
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
    const SOCKET raw = socket(AF_INET, SOCK_DGRAM, 0);
    if (raw == INVALID_SOCKET) return kNoSocket;
    struct sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int len = sizeof(addr);
    if (bind(raw, reinterpret_cast<struct sockaddr*>(&addr), len) != 0
        || getsockname(raw, reinterpret_cast<struct sockaddr*>(&addr), &len) != 0
        || connect(raw, reinterpret_cast<struct sockaddr*>(&addr), len) != 0) {
        closesocket(raw);
        return kNoSocket;
    }
    return static_cast<int>(raw);
}

void WakeSocket(int wake) {
    send(S(wake), "", 1, 0);
}

// GetAddrInfoExW with an event rather than getaddrinfo, which cannot be
// stopped: a name server that never answers would hold a joining thread.
std::vector<IpAddress> ResolveHost(const std::string& host, int timeoutMs, int wake) {
    using Clock = std::chrono::steady_clock;
    const std::wstring name = Utf8ToWide(host);
    ADDRINFOEXW hints{};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    PADDRINFOEXW result = nullptr;
    HANDLE cancel = nullptr;
    OVERLAPPED pending{};
    pending.hEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    if (!pending.hEvent) return {};
    int rc = GetAddrInfoExW(name.c_str(), nullptr, NS_ALL, nullptr, &hints, &result, nullptr, &pending, nullptr, &cancel);
    if (rc == WSA_IO_PENDING) {
        // The event is no socket, so the wake is looked at every few ms.
        const auto deadline = Clock::now() + std::chrono::milliseconds(timeoutMs);
        while (WaitForSingleObject(pending.hEvent, 10) == WAIT_TIMEOUT) {
            bool woken = false;
            WaitReadable(&wake, &woken, 1, 0);
            if (!woken && Clock::now() < deadline) continue;
            GetAddrInfoExCancel(&cancel);
            WaitForSingleObject(pending.hEvent, INFINITE);
            break;
        }
        rc = GetAddrInfoExOverlappedResult(&pending);
    }
    std::vector<IpAddress> found;
    for (const ADDRINFOEXW* a = rc == NO_ERROR ? result : nullptr; a; a = a->ai_next) {
        IpAddress ip;
        if (a->ai_family == AF_INET6) {
            ip.v6 = true;
            std::memcpy(ip.bytes.data(), &reinterpret_cast<const struct sockaddr_in6*>(a->ai_addr)->sin6_addr, 16);
        } else if (a->ai_family == AF_INET) {
            std::memcpy(ip.bytes.data(), &reinterpret_cast<const struct sockaddr_in*>(a->ai_addr)->sin_addr, 4);
        } else {
            continue;
        }
        found.push_back(ip);
    }
    if (result) FreeAddrInfoExW(result);
    CloseHandle(pending.hEvent);
    return found;
}

void SetNonBlocking(int sock) {
    u_long on = 1;
    ioctlsocket(S(sock), FIONBIO, &on);
}

int StartConnect(const IpAddress& ip, int port) {
    const SOCKET raw = socket(ip.v6 ? AF_INET6 : AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (raw == INVALID_SOCKET) return kNoSocket;
    const int sock = static_cast<int>(raw);
    SetNonBlocking(sock);
    // Urgent data stays in the stream: WaitSockets reads the exception set as
    // a failed connection.
    const BOOL inlineUrgent = TRUE;
    setsockopt(raw, SOL_SOCKET, SO_OOBINLINE, reinterpret_cast<const char*>(&inlineUrgent), sizeof(inlineUrgent));
    int rc;
    if (ip.v6) {
        struct sockaddr_in6 addr6{};
        addr6.sin6_family = AF_INET6;
        addr6.sin6_port = htons(static_cast<uint16_t>(port));
        std::memcpy(&addr6.sin6_addr, ip.bytes.data(), 16);
        rc = connect(raw, reinterpret_cast<struct sockaddr*>(&addr6), sizeof(addr6));
    } else {
        struct sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_port = htons(static_cast<uint16_t>(port));
        std::memcpy(&addr.sin_addr, ip.bytes.data(), 4);
        rc = connect(raw, reinterpret_cast<struct sockaddr*>(&addr), sizeof(addr));
    }
    if (rc != 0 && WSAGetLastError() != WSAEWOULDBLOCK) {
        closesocket(raw);
        return kNoSocket;
    }
    return sock;
}

bool ConnectSucceeded(int sock) {
    int error = 0;
    int len = sizeof(error);
    return getsockopt(S(sock), SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&error), &len) == 0 && error == 0;
}

long SendSome(int sock, const char* data, size_t len) {
    const int n = send(S(sock), data, static_cast<int>(len), 0);
    if (n >= 0) return n;
    return WSAGetLastError() == WSAEWOULDBLOCK ? kWouldBlock : kSocketFailed;
}

long ReceiveSome(int sock, char* buf, size_t len) {
    const int n = recv(S(sock), buf, static_cast<int>(len), 0);
    if (n >= 0) return n;
    return WSAGetLastError() == WSAEWOULDBLOCK ? kWouldBlock : kSocketFailed;
}

void ShutdownSend(int sock) {
    shutdown(S(sock), SD_SEND);
}

// select, not WSAPoll: before Windows 10 2004, WSAPoll never reports a
// connection that failed.
int WaitSockets(SocketWait* waits, int count, int timeoutMs) {
    if (count < 0 || count > kMaxWaits) return -1;
    fd_set reads, writes, fails;
    FD_ZERO(&reads);
    FD_ZERO(&writes);
    FD_ZERO(&fails);
    for (int i = 0; i < count; ++i) {
        SocketWait& w = waits[i];
        w.readable = w.writable = false;
        if (w.wantRead) FD_SET(S(w.sock), &reads);
        if (w.wantWrite) {
            FD_SET(S(w.sock), &writes);
            FD_SET(S(w.sock), &fails);
        }
    }
    struct timeval limit;
    limit.tv_sec = timeoutMs / 1000;
    limit.tv_usec = (timeoutMs % 1000) * 1000;
    const int ready = select(0, &reads, &writes, &fails, timeoutMs < 0 ? nullptr : &limit);
    if (ready < 0) return -1;
    for (int i = 0; ready > 0 && i < count; ++i) {
        SocketWait& w = waits[i];
        w.readable = w.wantRead && FD_ISSET(S(w.sock), &reads);
        w.writable = w.wantWrite && (FD_ISSET(S(w.sock), &writes) || FD_ISSET(S(w.sock), &fails));
    }
    return ready;
}

namespace {

// The owning pids of TCP listeners on `port` in one address family's table.
template <typename Table>
void ListenerPids(ULONG family, int port, std::set<DWORD>& pids) {
    ULONG size = 0;
    if (GetExtendedTcpTable(nullptr, &size, FALSE, family, TCP_TABLE_OWNER_PID_LISTENER, 0) != ERROR_INSUFFICIENT_BUFFER) return;
    std::vector<char> buf(size);
    if (GetExtendedTcpTable(buf.data(), &size, FALSE, family, TCP_TABLE_OWNER_PID_LISTENER, 0) != NO_ERROR) return;
    const auto* table = reinterpret_cast<const Table*>(buf.data());
    for (DWORD i = 0; i < table->dwNumEntries; i++) {
        if (ntohs(static_cast<u_short>(table->table[i].dwLocalPort)) == port) pids.insert(table->table[i].dwOwningPid);
    }
}

} // namespace

std::string DescribeListeners(int port) {
    std::set<DWORD> pids;
    ListenerPids<MIB_TCPTABLE_OWNER_PID>(AF_INET, port, pids);
    ListenerPids<MIB_TCP6TABLE_OWNER_PID>(AF_INET6, port, pids);
    std::string out;
    for (DWORD pid : pids) {
        if (!out.empty()) out += "; ";
        if (pid == GetCurrentProcessId()) { out += "this process"; continue; }
        out += "pid " + std::to_string(pid);
        HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
        if (!h) continue;  // another user's or a protected process: the pid alone
        wchar_t path[MAX_PATH * 2] = {};
        DWORD len = static_cast<DWORD>(sizeof(path) / sizeof(path[0]));
        if (QueryFullProcessImageNameW(h, 0, path, &len)) out += " " + WideToUtf8(path);
        CloseHandle(h);
    }
    return out;
}

} // namespace magerie::os
