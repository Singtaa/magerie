#pragma once

// The loopback TCP calls HTTPServer makes (#926 A13), and what the Webpage
// node's proxy needs beside them (webpage/WebProxy.h): name lookup and
// connections out. A socket is an int handle, -1 when there is none. Bodies:
// os/posix/Socket.cpp and os/windows/Socket.cpp (Winsock).

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie::os {

constexpr int kNoSocket = -1;

// Winsock wants one startup per user and a matching cleanup; POSIX needs
// neither (true, no-op).
bool StartSockets();
void StopSockets();

// A listening socket on the loopback address of IPv4 or IPv6 at `port`, or
// kNoSocket with the OS error in *errorOut. It owns the port: Windows sets
// SO_EXCLUSIVEADDRUSE (its SO_REUSEADDR lets a second process bind the same
// port, and the stack then splits new connections between the two, #618
// P3); POSIX sets SO_REUSEADDR so a restart rebinds through TIME_WAIT. The
// IPv6 one is v6-only, so it never takes v4-mapped traffic. Port 0 lets the
// OS pick (ListenerPort). `backlog`: connections waiting to be accepted.
int OpenLoopbackListener(bool ipv6, int port, int* errorOut, int backlog = 8);

// The port a listener has, or 0.
int ListenerPort(int listener);

// True when an IPv6 listener failed because the host has no IPv6 loopback
// at all, not because the port is taken.
bool IsIPv6Unavailable(int error);

// A connected socket to 127.0.0.1:`port`, or kNoSocket (tests).
int ConnectLoopback(int port);

// The next connection on `listener`, or kNoSocket.
int Accept(int listener);

void CloseSocket(int sock);

// Per-recv and per-send timeouts. Where the platform has it, also stops a
// write to a closed peer from raising SIGPIPE (per socket, not process-wide).
void SetSocketTimeouts(int sock, int recvMs, int sendMs);
void SetNoSigPipe(int sock);

// Every byte of `data`, looping over partial sends, or false on any send
// error: a partial frame must not be dropped quietly (SSE framing breaks), so
// the caller closes or prunes the socket. The SO_SNDTIMEO above bounds each
// send, so a stalled reader cannot hold the main thread.
bool SendAll(int sock, const char* data, size_t len);

// Up to `len` bytes into `buf`: the count, 0 at end of stream, negative on
// an error.
long Receive(int sock, char* buf, size_t len);

// The last socket error of this thread (errno / WSAGetLastError).
int LastSocketError();

// Waits up to `timeoutMs` for any of `socks[0..count)` to be readable (or
// hung up: the next Receive says so) and sets readable[i]. At most
// kMaxWaitSockets. The number readable, 0 on timeout, negative on error.
constexpr int kMaxWaitSockets = 64;
int WaitReadable(const int* socks, bool* readable, int count, int timeoutMs);

// An IP address in network byte order; IPv4 fills the first four bytes.
struct IpAddress {
    bool v6 = false;
    std::array<uint8_t, 16> bytes{};
};

// `text` as an address literal: strict dotted decimal, or IPv6 without
// brackets or zone.
bool ParseIp(const std::string& text, IpAddress* out);
std::string FormatIp(const IpAddress& ip);

// A socket every wait below also watches, so another thread can end them all:
// WakeSocket makes it readable, and it stays so. Closed with CloseSocket.
int OpenWakeSocket();
void WakeSocket(int wake);

// Every address of a host name, both families, as the OS resolves it (hosts
// file and VPN rules included). Blocks the calling thread up to `timeoutMs`,
// and ends early, empty, once `wake` is readable. Empty when there is none.
std::vector<IpAddress> ResolveHost(const std::string& host, int timeoutMs, int wake);

// A non-blocking TCP socket on its way to ip:port, or kNoSocket. Once it is
// writable, ConnectSucceeded says how the connection went.
int StartConnect(const IpAddress& ip, int port);
bool ConnectSucceeded(int sock);

void SetNonBlocking(int sock);

// Non-blocking send and receive: the count, 0 at end of stream (receive),
// kWouldBlock when the socket is not ready, kSocketFailed on an error.
constexpr long kWouldBlock = -1;
constexpr long kSocketFailed = -2;
long SendSome(int sock, const char* data, size_t len);
long ReceiveSome(int sock, char* buf, size_t len);

// No more bytes will be sent; the peer reads end of stream.
void ShutdownSend(int sock);

// Waits until one of `waits[0..count)` is ready for what it asks, or
// `timeoutMs` passed (negative: no limit). A closed or failed socket reads as
// ready, so the next call on it says so. One that asks for nothing is not
// watched. Up to kMaxWaits. The number ready, 0 on timeout, negative on error.
struct SocketWait {
    int sock = kNoSocket;
    bool wantRead = false;
    bool wantWrite = false;
    bool readable = false;
    bool writable = false;
};
constexpr int kMaxWaits = 8;
int WaitSockets(SocketWait* waits, int count, int timeoutMs);

// Who listens on TCP `port`, for a test whose server found the port taken:
// "pid N <executable>" per process, with " (cwd <dir>)" where the OS tells it
// cheaply (macOS), joined by "; "; this process reads "this process". Empty
// when nobody listens or the OS will not say. Walks every process's sockets
// (macOS) or the TCP owner table (Windows): call it only on a failure.
std::string DescribeListeners(int port);

} // namespace magerie::os
