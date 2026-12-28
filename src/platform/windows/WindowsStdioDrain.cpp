#include "platform/windows/WindowsStdioDrain.h"
#include "os/WinString.h"

#include <windows.h>
#include <fcntl.h>
#include <io.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace magerie {
namespace {

constexpr DWORD kPipeBytes = 64 * 1024;
constexpr size_t kQueueCap = 1024 * 1024;
constexpr DWORD kExitFlushMs = 500;
constexpr size_t kConsoleChunk = 16 * 1024;   // UTF-16 units per WriteConsoleW

// How much of s ends on a whole UTF-8 sequence; the rest waits for the next chunk.
size_t CompleteUtf8Prefix(const std::string& s) {
    const size_t n = s.size();
    for (size_t back = 1; back <= 4 && back <= n; back++) {
        const unsigned char c = static_cast<unsigned char>(s[n - back]);
        if ((c & 0xC0) == 0x80) continue;   // a continuation byte
        const size_t need = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xE ? 3 : (c >> 3) == 0x1E ? 4 : 1;
        return back >= need ? n : n - back;
    }
    return n;
}

// One destination: a pipe we own, its reader thread and its writer thread.
// Leaked on purpose: at exit the writer may still be stuck in a write the
// destination never takes, and nothing may wait on it then.
class Drain {
public:
    Drain(HANDLE target, bool console) : _target(target), _console(console) {}

    bool Start() {
        if (!CreatePipe(&_read, &_write, nullptr, kPipeBytes)) return false;
        std::thread([this] { ReadLoop(); }).detach();
        std::thread([this] { WriteLoop(); }).detach();
        return true;
    }

    // A CRT stream's descriptor, and its Win32 standard handle, onto this
    // drain's pipe. Unbuffered: a crash must not keep a line in the FILE
    // buffer. The standard handle matters as much as the descriptor: with
    // only the descriptor moved, every CRT write went through the drain and
    // the UI thread still blocked on the stalled pipe, through a write made
    // with GetStdHandle (a child that inherits it would too). It gets the drain's own write end, which
    // nothing closes; a later dup2 onto the descriptor (the test log) leaves
    // it valid.
    bool Attach(FILE* stream, DWORD stdId) {
        HANDLE dup = nullptr;
        if (!DuplicateHandle(GetCurrentProcess(), _write, GetCurrentProcess(), &dup, 0, FALSE, DUPLICATE_SAME_ACCESS)) return false;
        const int fd = _open_osfhandle(reinterpret_cast<intptr_t>(dup), _O_WRONLY | _O_TEXT);   // text: CRLF, as before
        if (fd < 0) {
            CloseHandle(dup);
            return false;
        }
        // A GUI process with no console has no descriptor behind the stream
        // (_fileno is -2): give it one first (NUL), then dup ours onto it.
        FILE* reopened = nullptr;
        if (_fileno(stream) < 0) freopen_s(&reopened, "NUL", "w", stream);
        const bool ok = _fileno(stream) >= 0 && _dup2(fd, _fileno(stream)) == 0;
        _close(fd);   // the dup keeps the handle
        if (!ok) return false;
        setvbuf(stream, nullptr, _IONBF, 0);
        SetStdHandle(stdId, _write);
        return true;
    }

    // Until everything written so far has gone out, or the deadline. The
    // pipe is empty when the reader waits in ReadFile. Never ask the read end
    // itself (PeekNamedPipe): synchronous I/O on one file object is
    // serialized, so that call waits behind the reader's pending ReadFile,
    // for good once nothing more is written. It hung every quit with a
    // reading destination.
    void Flush(std::chrono::steady_clock::time_point deadline) {
        int idleSeen = 0;
        while (std::chrono::steady_clock::now() < deadline) {
            bool idle = false;
            {
                std::lock_guard<std::mutex> lock(_mutex);
                idle = _queue.empty() && !_writing && _dropped == 0 && _inRead.load();
            }
            // Twice, a millisecond apart: a write may have just woken the reader.
            if (idle && ++idleSeen == 2) return;
            if (!idle) idleSeen = 0;
            Sleep(1);
        }
    }

private:
    void ReadLoop() {
        std::vector<char> buf(kPipeBytes);
        for (;;) {
            DWORD n = 0;
            _inRead.store(true);
            const bool ok = ReadFile(_read, buf.data(), static_cast<DWORD>(buf.size()), &n, nullptr) && n > 0;
            _inRead.store(false);
            if (!ok) return;
            {
                std::lock_guard<std::mutex> lock(_mutex);
                if (_queue.size() + n <= kQueueCap) _queue.append(buf.data(), n);
                else _dropped += n;
            }
            _wake.notify_one();
        }
    }

    void WriteLoop() {
        std::unique_lock<std::mutex> lock(_mutex);
        for (;;) {
            _wake.wait(lock, [this] { return !_queue.empty() || _dropped > 0; });
            std::string chunk;
            chunk.swap(_queue);
            const uint64_t dropped = _dropped;
            _writing = true;
            lock.unlock();
            Deliver(chunk);
            if (dropped > 0) {
                // What was dropped arrived after this chunk filled the queue.
                const std::string notice = std::string(_lastByte == '\n' ? "" : "\r\n") + "[stdio] dropped "
                    + std::to_string(dropped) + " bytes of output here: nothing took writes for a while\r\n";
                Deliver(notice);
            }
            lock.lock();
            _dropped -= dropped;
            _writing = false;
        }
    }

    void Deliver(const std::string& bytes) {
        if (bytes.empty() || _broken) return;
        _lastByte = bytes.back();
        if (_console) {
            std::string text = _carry + bytes;
            const size_t whole = CompleteUtf8Prefix(text);
            _carry = text.substr(whole);
            text.resize(whole);
            const std::wstring wide = os::Utf8ToWide(text);
            for (size_t at = 0; at < wide.size();) {
                DWORD wrote = 0;
                const DWORD ask = static_cast<DWORD>((std::min)(kConsoleChunk, wide.size() - at));
                if (!WriteConsoleW(_target, wide.data() + at, ask, &wrote, nullptr) || wrote == 0) {
                    _broken = true;
                    return;
                }
                at += wrote;
            }
            return;
        }
        for (size_t at = 0; at < bytes.size();) {
            DWORD wrote = 0;
            if (!WriteFile(_target, bytes.data() + at, static_cast<DWORD>(bytes.size() - at), &wrote, nullptr) || wrote == 0) {
                _broken = true;   // the reader went away: drop the rest quietly
                return;
            }
            at += wrote;
        }
    }

    HANDLE _target;
    const bool _console;
    HANDLE _read = nullptr;
    HANDLE _write = nullptr;
    std::mutex _mutex;
    std::condition_variable _wake;
    std::string _queue;        // under _mutex
    uint64_t _dropped = 0;     // under _mutex
    bool _writing = false;     // under _mutex
    std::atomic<bool> _inRead{false};   // the reader waits in ReadFile: the pipe is empty
    // The writer thread's own.
    std::string _carry;
    char _lastByte = '\n';
    bool _broken = false;
};

std::vector<Drain*>* g_drains = nullptr;   // leaked, see Drain

void FlushDrains() {
    if (!g_drains) return;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(kExitFlushMs);
    for (Drain* d : *g_drains) d->Flush(deadline);
}

Drain* NewDrain(HANDLE target, bool console) {
    auto* d = new Drain(target, console);
    if (!d->Start()) {
        delete d;
        return nullptr;
    }
    if (!g_drains) {
        g_drains = new std::vector<Drain*>();
        std::atexit(FlushDrains);
    }
    g_drains->push_back(d);
    return d;
}

} // namespace

void RouteStdioThroughDrains(bool claimConsole) {
    struct Stream { FILE* file; DWORD id; };
    const Stream streams[] = { { stdout, STD_OUTPUT_HANDLE }, { stderr, STD_ERROR_HANDLE } };
    Drain* console = nullptr;
    bool stderrOnConsole = false;
    for (const Stream& s : streams) {
        const HANDLE h = GetStdHandle(s.id);
        const bool valid = h && h != INVALID_HANDLE_VALUE;
        const DWORD type = valid ? GetFileType(h) : FILE_TYPE_UNKNOWN;
        if (type == FILE_TYPE_PIPE) {
            // Our own copy first: dup2 closes the descriptor's handle, which is this one.
            HANDLE target = nullptr;
            if (!DuplicateHandle(GetCurrentProcess(), h, GetCurrentProcess(), &target, 0, FALSE, DUPLICATE_SAME_ACCESS)) continue;
            Drain* d = NewDrain(target, false);
            if (d) d->Attach(s.file, s.id);
        } else if (claimConsole && (!valid || type == FILE_TYPE_CHAR)) {
            // No destination of its own (the inherited console of a plain
            // .\run.ps1, or none): the attached console, through one drain
            // shared by both streams so their lines stay in order.
            if (!console) {
                const HANDLE con = CreateFileW(L"CONOUT$", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                               nullptr, OPEN_EXISTING, 0, nullptr);
                if (con == INVALID_HANDLE_VALUE) continue;
                console = NewDrain(con, true);
                if (!console) continue;
            }
            if (console->Attach(s.file, s.id) && s.id == STD_ERROR_HANDLE) stderrOnConsole = true;
        }
        // A file (FILE_TYPE_DISK) stays as it is.
    }
    // So the first line does not land on the prompt's.
    if (stderrOnConsole) fputc('\n', stderr);
}

} // namespace magerie
