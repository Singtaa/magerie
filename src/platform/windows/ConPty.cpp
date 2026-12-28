// ConPty - pseudoconsole-backed IPty for Windows (#561 P3).
//
// Windows twin of platform/apple/shared/PosixPty.cpp; that file is the
// algorithm spec and the comments here call out where the
// platforms genuinely differ. Also makes the platform's TerminalEngine
// (MakeConPtyTerminalEngine, ConPty.h), which WinMain installs as
// PlatformServices' createTerminalEngine.
//
// Pipe shape (research doc 2.3): CreatePseudoConsole takes the handles from
// the CHILD's point of view - it READS the handle we hand as hInput and WRITES
// the one we hand as hOutput. So the parent keeps the opposite ends: we write
// keystrokes into `_in` and read shell output out of `_out`.
//
// Both parent ends are OVERLAPPED, which is why the pipes are named pipes
// created by hand rather than CreatePipe anonymous pipes (anonymous pipes
// cannot do overlapped I/O). That buys the two properties PosixPty gets from
// O_NONBLOCK + poll():
//   * Read() waits in 100 ms slices and re-checks _closed, so teardown always
//     makes progress. A blocking read parked on a handle does NOT reliably
//     wake when another thread closes that handle - and TerminalSession::Stop()
//     joins the reader from the MAIN thread, so a wedged read is a deadlock,
//     not a leak. Same trap that cost a deadlock on Mac in P1.
//   * Write() is bounded (~500 ms, then the remainder is dropped). Write()
//     runs on the main thread; a conhost that stops draining must never be
//     able to park the whole app. Losing keystrokes beats freezing the UI.

#include "terminal/Pty.h"
#include "terminal/TerminalEngine.h"
#include "platform/windows/ConPty.h"
#include "os/WinString.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winternl.h>

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <iterator>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

namespace magerie {

namespace {

std::wstring EnvVar(const wchar_t* name) {
    wchar_t buf[MAX_PATH * 2];
    DWORD n = ::GetEnvironmentVariableW(name, buf, (DWORD)std::size(buf));
    if (n == 0 || n >= std::size(buf)) return std::wstring();
    return std::wstring(buf, n);
}

// One end of a hand-rolled pipe pair. The parent end is overlapped-capable;
// the child end is a plain inheritable synchronous handle, which is what
// conhost expects.
struct PipePair {
    HANDLE parent = INVALID_HANDLE_VALUE;
    HANDLE child = INVALID_HANDLE_VALUE;
};

// `parentWrites` picks the direction: true = parent -> child (keystrokes),
// false = child -> parent (shell output).
bool CreateOverlappedPipePair(bool parentWrites, PipePair& out) {
    static std::atomic<unsigned> counter{0};
    wchar_t name[128];
    ::swprintf(name, std::size(name), L"\\\\.\\pipe\\magerie-conpty-%lu-%u",
               (unsigned long)::GetCurrentProcessId(), counter.fetch_add(1));

    const DWORD access = parentWrites ? PIPE_ACCESS_OUTBOUND : PIPE_ACCESS_INBOUND;
    HANDLE server = ::CreateNamedPipeW(
        name,
        access | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
        1,               // one instance: exactly one client (this session)
        64 * 1024,       // out buffer
        64 * 1024,       // in buffer
        0,
        nullptr);
    if (server == INVALID_HANDLE_VALUE) return false;

    SECURITY_ATTRIBUTES sa;
    std::memset(&sa, 0, sizeof(sa));
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;   // conhost must inherit the child end

    HANDLE client = ::CreateFileW(
        name,
        parentWrites ? GENERIC_READ : GENERIC_WRITE,
        0, &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (client == INVALID_HANDLE_VALUE) {
        ::CloseHandle(server);
        return false;
    }

    // The client connected by opening the name; ConnectNamedPipe would just
    // report ERROR_PIPE_CONNECTED, so skip it.
    out.parent = server;
    out.child = client;
    return true;
}

// ── Pseudoconsole entry points ────────────────────────────────────────────
//
// Resolved at runtime rather than linked against kernel32, so a bundled
// conpty.dll can take precedence (#561 P4). Windows ships a pseudoconsole in
// kernel32, but its fix level tracks the OS build - a Win10 1809 box and a
// current Win11 box run visibly different conhosts. When vendor/conpty/ was
// populated at build time the pair is copied next to the exe and loaded from
// there, pinning one implementation everywhere (the WezTerm / node-pty
// practice). Absent, we fall back to kernel32 and behave exactly as before.
//
// conpty.dll finds its OpenConsole.exe by looking beside itself, which is why
// the CMake step copies BOTH next to the exe.
struct PseudoConsoleApi {
    decltype(&::CreatePseudoConsole) create = nullptr;
    decltype(&::ResizePseudoConsole) resize = nullptr;
    decltype(&::ClosePseudoConsole) close = nullptr;
    bool bundled = false;
};

const PseudoConsoleApi& GetPseudoConsoleApi() {
    static PseudoConsoleApi api = [] {
        PseudoConsoleApi resolved;

        wchar_t exePath[MAX_PATH] = {};
        if (::GetModuleFileNameW(nullptr, exePath, MAX_PATH) > 0) {
            std::wstring dir(exePath);
            const size_t slash = dir.find_last_of(L'\\');
            if (slash != std::wstring::npos) {
                std::wstring dllPath = dir.substr(0, slash + 1) + L"conpty.dll";
                if (::GetFileAttributesW(dllPath.c_str()) != INVALID_FILE_ATTRIBUTES) {
                    // Leaked deliberately: the pseudoconsole outlives any single
                    // session and unloading it under a live conhost is a crash.
                    if (HMODULE mod = ::LoadLibraryW(dllPath.c_str())) {
                        resolved.create = (decltype(resolved.create))(void*)
                            ::GetProcAddress(mod, "CreatePseudoConsole");
                        resolved.resize = (decltype(resolved.resize))(void*)
                            ::GetProcAddress(mod, "ResizePseudoConsole");
                        resolved.close = (decltype(resolved.close))(void*)
                            ::GetProcAddress(mod, "ClosePseudoConsole");
                        resolved.bundled = resolved.create && resolved.resize && resolved.close;
                        if (!resolved.bundled) ::FreeLibrary(mod);
                    }
                }
            }
        }

        if (!resolved.bundled) {
            resolved.create = &::CreatePseudoConsole;
            resolved.resize = &::ResizePseudoConsole;
            resolved.close = &::ClosePseudoConsole;
            resolved.bundled = false;
        }
        return resolved;
    }();
    return api;
}

// ── Ctrl+C disposition ────────────────────────────────────────────────────
//
// Every Windows process carries an "ignore Ctrl+C" bit, and a child inherits
// its creator's. CREATE_NEW_PROCESS_GROUP sets it in the new process, as does
// SetConsoleCtrlHandler(NULL, TRUE), so a launcher that starts Magerie that
// way (a job runner, a service host, some IDEs and terminals) hands the bit
// to Magerie, and Magerie would hand it on to every shell it spawns. A shell
// with the bit set never receives the CTRL_C_EVENT conhost raises for ^C:
// a runaway command cannot be interrupted, the prompt never comes back.
// There is no POSIX twin; there ^C is a signal from the pty's line
// discipline and nothing is inherited.
//
// The bit lives in the process parameters (RTL_USER_PROCESS_PARAMETERS
// .ConsoleFlags, bit 0x1). There is no API that reads it, so it is read
// from the PEB; the leading fields have been fixed since NT. The layout
// below matches both pointer widths (the HANDLE pads to 8 on x64).
struct ProcessParametersHead {
    ULONG maximumLength;
    ULONG length;
    ULONG flags;
    ULONG debugFlags;
    HANDLE consoleHandle;
    ULONG consoleFlags;
};
constexpr ULONG kConsoleIgnoreCtrlC = 0x1;

// SetConsoleCtrlHandler(NULL, ...) is process-wide, so every read-modify of
// the app's bit (the spawn's clear-and-restore, the test hook) holds this.
std::mutex& CtrlCMutex() {
    static std::mutex m;
    return m;
}

bool AppIgnoresCtrlC() {
    auto* params = reinterpret_cast<const ProcessParametersHead*>(
        ::NtCurrentTeb()->ProcessEnvironmentBlock->ProcessParameters);
    return params && (params->consoleFlags & kConsoleIgnoreCtrlC) != 0;
}

// Another process's bit, read through its PEB: 1 ignores, 0 handles, -1
// unreadable. Test/introspection only.
int ProcessIgnoresCtrlC(HANDLE process) {
    using QueryFn = NTSTATUS(NTAPI*)(HANDLE, PROCESSINFOCLASS, PVOID, ULONG, PULONG);
    static const QueryFn query = [] {
        HMODULE ntdll = ::GetModuleHandleW(L"ntdll.dll");
        return ntdll ? (QueryFn)(void*)::GetProcAddress(ntdll, "NtQueryInformationProcess")
                     : (QueryFn)nullptr;
    }();
    if (!query || !process) return -1;
    PROCESS_BASIC_INFORMATION pbi;
    std::memset(&pbi, 0, sizeof(pbi));
    if (query(process, ProcessBasicInformation, &pbi, sizeof(pbi), nullptr) < 0 ||
        !pbi.PebBaseAddress) {
        return -1;
    }
    PEB peb;
    SIZE_T got = 0;
    if (!::ReadProcessMemory(process, pbi.PebBaseAddress, &peb, sizeof(peb), &got) ||
        got != sizeof(peb) || !peb.ProcessParameters) {
        return -1;
    }
    ProcessParametersHead head;
    if (!::ReadProcessMemory(process, peb.ProcessParameters, &head, sizeof(head), &got) ||
        got != sizeof(head)) {
        return -1;
    }
    return (head.consoleFlags & kConsoleIgnoreCtrlC) ? 1 : 0;
}

// The exit code a shell gets when the session ends it (CloseAndTerminate, or
// the bounded reap giving up on it).
constexpr UINT kTeardownExitCode = 1;

class ConPty : public IPty {
public:
    ConPty(HPCON pc, HANDLE in, HANDLE out, HANDLE child,
           LPPROC_THREAD_ATTRIBUTE_LIST attrList)
        : _pc(pc), _in(in), _out(out), _child(child), _attrList(attrList) {
        _readEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
        _writeEvent = ::CreateEventW(nullptr, TRUE, FALSE, nullptr);
    }

    ~ConPty() override {
        CloseAndTerminate();
        if (!_reaped) WaitExit();
        // The reader thread is joined before the session destroys us (see
        // TerminalSession::Stop), so closing the handles here cannot race a
        // ReadFile. Closing them any earlier could.
        if (_in != INVALID_HANDLE_VALUE) ::CloseHandle(_in);
        if (_out != INVALID_HANDLE_VALUE) ::CloseHandle(_out);
        if (_child) ::CloseHandle(_child);
        if (_readEvent) ::CloseHandle(_readEvent);
        if (_writeEvent) ::CloseHandle(_writeEvent);
        if (_attrList) {
            ::DeleteProcThreadAttributeList(_attrList);
            ::free(_attrList);
        }
    }

    ptrdiff_t Read(uint8_t* buf, size_t len) override {
        if (_out == INVALID_HANDLE_VALUE || !_readEvent) return 0;
        for (;;) {
            if (_closed.load()) return 0;

            OVERLAPPED ov;
            std::memset(&ov, 0, sizeof(ov));
            ov.hEvent = _readEvent;
            ::ResetEvent(_readEvent);

            DWORD got = 0;
            if (::ReadFile(_out, buf, (DWORD)len, &got, &ov)) {
                if (got > 0) return (ptrdiff_t)got;
                continue;   // 0-byte completion is not EOF on a byte pipe
            }
            DWORD err = ::GetLastError();
            // Broken pipe IS the EOF signal here: conhost closed its write end
            // because the client exited (the ERROR_IO_PENDING equivalent of
            // macOS reporting EIO on the pty master).
            if (err == ERROR_BROKEN_PIPE || err == ERROR_PIPE_NOT_CONNECTED) return 0;
            if (err != ERROR_IO_PENDING) return 0;

            // Wait in 100 ms slices so _closed is re-checked even when the
            // shell is silent for minutes.
            for (;;) {
                DWORD w = ::WaitForSingleObject(_readEvent, 100);
                if (w == WAIT_OBJECT_0) {
                    if (!::GetOverlappedResult(_out, &ov, &got, FALSE)) return 0;
                    if (got == 0) break;   // re-issue
                    return (ptrdiff_t)got;
                }
                if (w != WAIT_TIMEOUT) { CancelAndDrain(_out, ov); return 0; }
                if (_closed.load()) { CancelAndDrain(_out, ov); return 0; }
            }
        }
    }

    bool Write(const uint8_t* data, size_t len) override {
        if (_in == INVALID_HANDLE_VALUE || !_writeEvent) return false;
        size_t off = 0;
        while (off < len) {
            OVERLAPPED ov;
            std::memset(&ov, 0, sizeof(ov));
            ov.hEvent = _writeEvent;
            ::ResetEvent(_writeEvent);

            DWORD wrote = 0;
            if (!::WriteFile(_in, data + off, (DWORD)(len - off), &wrote, &ov)) {
                DWORD err = ::GetLastError();
                if (err != ERROR_IO_PENDING) return false;
                // ~500 ms against a conhost that is not draining, then DROP
                // the remainder. This runs on the main thread.
                DWORD w = ::WaitForSingleObject(_writeEvent, 500);
                if (w != WAIT_OBJECT_0) { CancelAndDrain(_in, ov); return false; }
                if (!::GetOverlappedResult(_in, &ov, &wrote, FALSE)) return false;
            }
            if (wrote == 0) return false;
            off += wrote;
        }
        return true;
    }

    bool Resize(int cols, int rows) override {
        if (!_pc) return false;
        COORD size;
        size.X = (SHORT)cols;
        size.Y = (SHORT)rows;
        // conhost signals the client itself; there is no SIGWINCH to raise.
        return SUCCEEDED(GetPseudoConsoleApi().resize(_pc, size));
    }

    void CloseAndTerminate() override {
        if (_teardownStarted.exchange(true)) return;

        // End the shell BEFORE its console goes away. A shell still starting
        // attaches to the pseudoconsole inside its DLL initialisation; close
        // the console under it and the attach fails, the loader reports
        // STATUS_DLL_INIT_FAILED and Windows puts "pwsh.exe - Application
        // Error (0xc0000142)" on the desktop. A Terminal node closed right
        // after it opened did exactly that, and every terminal test in a run
        // did it several times a second: 284 pop-ups on the test box since
        // 18 Aug. Measured outside Magerie (2026-10-11): closing the console
        // right after the spawn failed the start of 2 shells in 3. Ended
        // first, a shell never sees its console vanish.
        //
        // Terminating loses nothing the old close gave. Measured the same day
        // on a fully started pwsh 7.6 with three exit hooks (its Exiting
        // event, .NET's ProcessExit, the finally of a running command): the
        // old ClosePseudoConsole's CTRL_CLOSE_EVENT ended it with
        // STATUS_CONTROL_C_EXIT in about half a second and ran none of them,
        // exactly as TerminateProcess does. PSReadLine saves history after
        // each command, so none is pending. Programs the shell started that
        // are still attached get ClosePseudoConsole's CTRL_CLOSE_EVENT below,
        // as before.
        if (_child && ::WaitForSingleObject(_child, 0) == WAIT_TIMEOUT) {
            ::TerminateProcess(_child, kTeardownExitCode);
            ::WaitForSingleObject(_child, 2000);
        }

        // Then the console. ClosePseudoConsole waits for conhost to flush,
        // and that flush needs someone still DRAINING the output pipe -
        // which is the reader thread. So do NOT raise _closed first: the
        // reader keeps draining right through the close, exactly like
        // PosixPty's reader keeps polling after SIGHUP.
        if (_pc) {
            GetPseudoConsoleApi().close(_pc);
            _pc = nullptr;
        }
        // Now stop the reader. Its next 100 ms tick sees this and returns,
        // whatever the child did. The handles themselves stay open until the
        // destructor, after the join.
        _closed.store(true);
    }

    int WaitExit() override {
        if (_reaped) return _exitCode;
        if (!_child) { _reaped = true; return _exitCode; }
        // Bounded reap, mirroring PosixPty: ~2 s for a well-behaved exit, then
        // terminate for real. TerminalSession::Stop joins the thread that
        // calls this, so an unbounded wait would hang app quit.
        DWORD w = ::WaitForSingleObject(_child, 2000);
        if (w != WAIT_OBJECT_0) {
            ::TerminateProcess(_child, kTeardownExitCode);
            ::WaitForSingleObject(_child, 2000);
        }
        DWORD code = 0;
        if (::GetExitCodeProcess(_child, &code) && code != STILL_ACTIVE) {
            _exitCode = (int)code;
        }
        _reaped = true;
        return _exitCode;
    }

    int DebugIgnoresCtrlC() const override { return ProcessIgnoresCtrlC(_child); }

private:
    static void CancelAndDrain(HANDLE h, OVERLAPPED& ov) {
        ::CancelIoEx(h, &ov);
        DWORD ignored = 0;
        ::GetOverlappedResult(h, &ov, &ignored, TRUE);   // let the cancel settle
    }

    HPCON _pc = nullptr;
    HANDLE _in = INVALID_HANDLE_VALUE;
    HANDLE _out = INVALID_HANDLE_VALUE;
    HANDLE _child = nullptr;
    HANDLE _readEvent = nullptr;
    HANDLE _writeEvent = nullptr;
    LPPROC_THREAD_ATTRIBUTE_LIST _attrList = nullptr;
    std::atomic<bool> _teardownStarted{false};
    std::atomic<bool> _closed{false};
    bool _reaped = false;
    int _exitCode = -1;
};

// Resolve the shell to spawn: pwsh -> Windows PowerShell -> cmd (research doc
// 2.3). SearchPathW covers a pwsh on PATH; the later two have known absolute
// homes so they work even with a mangled PATH.
struct ResolvedShell {
    std::wstring path;
    bool isPowerShell = false;   // pwsh or Windows PowerShell
};

ResolvedShell ResolveShell() {
    wchar_t found[MAX_PATH];
    if (::SearchPathW(nullptr, L"pwsh.exe", nullptr, MAX_PATH, found, nullptr) > 0) {
        return { std::wstring(found), true };
    }
    std::wstring sysRoot = EnvVar(L"SystemRoot");
    if (sysRoot.empty()) sysRoot = L"C:\\Windows";
    std::wstring ps = sysRoot + L"\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
    if (::GetFileAttributesW(ps.c_str()) != INVALID_FILE_ATTRIBUTES) return { ps, true };
    std::wstring comspec = EnvVar(L"ComSpec");
    if (!comspec.empty()) return { comspec, false };
    return { sysRoot + L"\\System32\\cmd.exe", false };
}

// The words come from Pty.h's constants, the POSIX banner's too: one source
// for both platforms (ASCII, so widening is a byte copy).
std::wstring BannerText(bool boardReady) {
    const char* text = boardReady ? kBoardBannerReadyText : kBoardBannerOffText;
    return std::wstring(text, text + std::strlen(text));
}

// PowerShell's -Command. It also puts the bundle's bin\agents (the plain
// claude / codex shims) and bin first on PATH again (#1444): it runs after
// the user's profile, so a profile that fronts its own `magerie` or `claude`
// cannot shadow the bundle's. The path comes from MAGERIE_SHELL_BIN
// (BuildEnvironment), so the command stays constant.
std::wstring PowerShellStartupCommand(bool boardReady) {
    return L"[Console]::OutputEncoding=[Console]::InputEncoding="
           L"[System.Text.UTF8Encoding]::new($false); "
           L"$b=$env:MAGERIE_SHELL_BIN; if ($b) { $b=@(($b + '\\agents'), $b); "
           L"$env:PATH=(@($b) + @($env:PATH -split ';' | "
           L"Where-Object { $_ -and $b -notcontains $_ })) -join ';'; Remove-Item Env:MAGERIE_SHELL_BIN }; "
           L"Remove-Variable b; "
           L"Write-Host -ForegroundColor DarkGray '" + BannerText(boardReady) + L"'";
}

// Full command line for the shell. PowerShell gets a FIXED, NATIVE-CONSTANT
// argv that switches the console encoding to UTF-8 before the prompt appears.
//
// Why it is needed: a pseudoconsole inherits the system OEM code page, so
// PowerShell transcodes non-ASCII output on the way out - a CJK filename from
// an ls listing reached the grid as '?', one cell wide, from the primary font (#561).
//
// Why it is allowed: the security posture forbids DOCUMENT-controlled argv,
// not argv as such (core/terminal/README.md § Security). This string is a
// compile-time constant; nothing from a .mage file, a script node or JS can
// reach it, and cwd remains the only caller-supplied knob.
//
// -NoExit keeps the session interactive after the command runs, and the
// profile still loads (only -NoProfile would suppress it), so the prompt,
// history and PSReadLine behave exactly as they did before. cmd.exe is left
// alone: it is the last-resort fallback, and the alternatives all mean
// wrapping the shell in another shell, which the terminal must not do.
//
// The board-control banner (#618) rides the same constant: conhost owns the
// pseudoconsole's screen and addresses cells absolutely, so a line our parser
// injects on its own is invisible to it and the shell's first prompt paints
// straight over it (see IPtyFactory::PrintsBoardBanner). Printing it from the
// shell's startup command keeps conhost's cursor honest. Two compile-time
// variants; the choice (server up / down) is native state, never data.
std::wstring BuildCommandLine(const ResolvedShell& shell, bool boardReady) {
    std::wstring cmdline = L"\"" + shell.path + L"\"";
    if (shell.isPowerShell) {
        cmdline += L" -NoLogo -NoExit -Command \"" + PowerShellStartupCommand(boardReady) + L"\"";
    } else {
        // cmd.exe fallback: /k runs the constant and stays interactive. It
        // keeps the plain PATH prepend: only an AutoRun entry reorders it.
        cmdline += L" /k echo " + BannerText(boardReady);
    }
    return cmdline;
}

// Inherited environment with the terminal identity overrides, as the
// double-null-terminated UTF-16 block CreateProcessW wants.
std::vector<wchar_t> BuildEnvironment(const TerminalBoardControl& bc) {
    struct Override { const wchar_t* prefix; const wchar_t* line; };
    static const Override kOverrides[] = {
        {L"TERM=",         L"TERM=xterm-256color"},
        {L"COLORTERM=",    L"COLORTERM=truecolor"},
        {L"TERM_PROGRAM=", L"TERM_PROGRAM=Magerie"},
        // Documented ConPTY mitigation for Claude Code's alt-screen flicker
        // (code.claude.com/docs/en/fullscreen, research doc 2.3).
        {L"CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT=", L"CLAUDE_CODE_ALT_SCREEN_FULL_REPAINT=1"},
    };

    // Board control (#618): MAGERIE_MCP_URL / _HELPER / _PID / _SHELL_TOKEN plus the
    // bundle bin dir first on PATH. Inherited MAGERIE_MCP_* and PATH are
    // replaced, never duplicated (same contract as PosixPty).
    const bool board = !bc.mcpUrl.empty();
    std::wstring inheritedPath;
    std::vector<wchar_t> block;
    wchar_t* env = ::GetEnvironmentStringsW();
    if (env) {
        for (wchar_t* p = env; *p; ) {
            size_t n = ::wcslen(p);
            bool overridden = false;
            for (const auto& o : kOverrides) {
                size_t pn = ::wcslen(o.prefix);
                if (n >= pn && ::_wcsnicmp(p, o.prefix, pn) == 0) { overridden = true; break; }
            }
            if (n >= 12 && ::_wcsnicmp(p, L"MAGERIE_MCP_", 12) == 0) overridden = true;
            if (n >= 18 && ::_wcsnicmp(p, L"MAGERIE_SHELL_BIN=", 18) == 0) overridden = true;
            if (n >= 5 && ::_wcsnicmp(p, L"PATH=", 5) == 0) {
                inheritedPath.assign(p + 5, n - 5);
                overridden = true;
            }
            if (!overridden) block.insert(block.end(), p, p + n + 1);
            p += n + 1;
        }
        ::FreeEnvironmentStringsW(env);
    }
    auto append = [&block](const std::wstring& line) {
        block.insert(block.end(), line.begin(), line.end());
        block.push_back(L'\0');
    };
    for (const auto& o : kOverrides) append(o.line);
    if (board) {
        append(L"MAGERIE_MCP_URL=" + os::Utf8ToWide(bc.mcpUrl));
        append(L"MAGERIE_MCP_HELPER=" + os::Utf8ToWide(bc.helperPath));
        if (!bc.appPid.empty()) append(L"MAGERIE_MCP_PID=" + os::Utf8ToWide(bc.appPid));
        if (!bc.windowId.empty()) append(L"MAGERIE_MCP_WINDOW=" + os::Utf8ToWide(bc.windowId));
        if (!bc.shellToken.empty()) append(L"MAGERIE_MCP_SHELL_TOKEN=" + os::Utf8ToWide(bc.shellToken));
        if (!bc.terminalId.empty()) append(L"MAGERIE_TERMINAL_ID=" + os::Utf8ToWide(bc.terminalId));
        // bin\agents first (the claude / codex shims), then bin (magerie).
        for (const std::string* dir : {&bc.binDir, &bc.agentsDir}) {
            if (dir->empty()) continue;
            std::wstring d = os::Utf8ToWide(*dir);
            inheritedPath = inheritedPath.empty() ? d : d + L";" + inheritedPath;
        }
        if (!bc.binDir.empty()) {
            // PowerShell's startup command fronts bin\agents and bin again
            // after the profile.
            append(L"MAGERIE_SHELL_BIN=" + os::Utf8ToWide(bc.binDir));
        }
    }
    if (!inheritedPath.empty()) append(L"PATH=" + inheritedPath);
    block.push_back(L'\0');   // terminating null for the block itself
    return block;
}

class ConPtyFactory : public IPtyFactory {
public:
    bool PrintsBoardBanner() const override { return true; }

    std::string DebugStartupCommandForTests(bool boardReady) const override {
        return os::WideToUtf8(PowerShellStartupCommand(boardReady));
    }

    int DebugSetAppIgnoresCtrlC(int on) override {
        std::lock_guard<std::mutex> lock(CtrlCMutex());
        const bool before = AppIgnoresCtrlC();
        if (on >= 0) ::SetConsoleCtrlHandler(nullptr, on ? TRUE : FALSE);
        return before ? 1 : 0;
    }

    // Test-only (IPtyFactory::DebugSetQuietChildErrors). The error mode is
    // per process and a child inherits it at CreateProcess, so with
    // SEM_FAILCRITICALERRORS set a shell that fails its start exits with the
    // status (0xC0000142) instead of raising a hard-error pop-up first.
    int DebugSetQuietChildErrors(int on) override {
        const UINT mode = ::GetErrorMode();
        const bool before = (mode & SEM_FAILCRITICALERRORS) != 0;
        if (on >= 0) {
            ::SetErrorMode(on ? (mode | SEM_FAILCRITICALERRORS) : (mode & ~SEM_FAILCRITICALERRORS));
        }
        return before ? 1 : 0;
    }

    std::unique_ptr<IPty> SpawnDefaultShell(int cols, int rows,
                                            const std::string& cwd,
                                            const TerminalBoardControl& bc) override {
        if (cols < 1) cols = 1;
        if (rows < 1) rows = 1;

        PipePair toChild;     // parent writes keystrokes
        PipePair fromChild;   // parent reads shell output
        if (!CreateOverlappedPipePair(true, toChild)) return nullptr;
        if (!CreateOverlappedPipePair(false, fromChild)) {
            ::CloseHandle(toChild.parent);
            ::CloseHandle(toChild.child);
            return nullptr;
        }

        COORD size;
        size.X = (SHORT)cols;
        size.Y = (SHORT)rows;
        HPCON pc = nullptr;
        HRESULT hr = GetPseudoConsoleApi().create(size, toChild.child, fromChild.child, 0, &pc);
        if (FAILED(hr) || !pc) {
            ::CloseHandle(toChild.parent);  ::CloseHandle(toChild.child);
            ::CloseHandle(fromChild.parent); ::CloseHandle(fromChild.child);
            return nullptr;
        }

        // PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE is what makes the spawned
        // process see the pseudoconsole as its console.
        SIZE_T attrSize = 0;
        ::InitializeProcThreadAttributeList(nullptr, 1, 0, &attrSize);
        auto* attrList = (LPPROC_THREAD_ATTRIBUTE_LIST)::malloc(attrSize);
        bool attrOk = attrList &&
            ::InitializeProcThreadAttributeList(attrList, 1, 0, &attrSize) &&
            ::UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                                        pc, sizeof(pc), nullptr, nullptr);
        if (!attrOk) {
            if (attrList) ::free(attrList);
            GetPseudoConsoleApi().close(pc);
            ::CloseHandle(toChild.parent);  ::CloseHandle(toChild.child);
            ::CloseHandle(fromChild.parent); ::CloseHandle(fromChild.child);
            return nullptr;
        }

        STARTUPINFOEXW si;
        std::memset(&si, 0, sizeof(si));
        si.StartupInfo.cb = sizeof(si);
        si.lpAttributeList = attrList;

        // Hand the child EXPLICIT (null) std handles. Without this flag
        // CreateProcess propagates the PARENT's std handle values into the
        // child's process parameters, and when the app is launched with its
        // stdout redirected to a FILE the shell wrote there instead of to the
        // pseudoconsole - no prompt, no command output, just conhost's cooked
        // echo in the grid (#561). Clearing HANDLE_FLAG_INHERIT does NOT stop
        // it: measured on hardware, the flag went 1 -> 0 and the shell still
        // captured the file, because this route is value propagation rather
        // than handle inheritance. With STARTF_USESTDHANDLES the child starts
        // with no std handles at all and the console subsystem wires it to the
        // pseudoconsole during init, which is what we wanted all along.
        si.StartupInfo.dwFlags |= STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = nullptr;
        si.StartupInfo.hStdOutput = nullptr;
        si.StartupInfo.hStdError = nullptr;

        ResolvedShell shell = ResolveShell();
        std::wstring cmdline = BuildCommandLine(shell, !bc.mcpUrl.empty());
        std::vector<wchar_t> cmdBuf(cmdline.begin(), cmdline.end());
        cmdBuf.push_back(L'\0');

        std::wstring workdir = cwd.empty() ? EnvVar(L"USERPROFILE") : os::Utf8ToWide(cwd);
        if (workdir.empty()) workdir = EnvVar(L"SystemDrive") + L"\\";

        std::vector<wchar_t> envBlock = BuildEnvironment(bc);

        PROCESS_INFORMATION pi;
        std::memset(&pi, 0, sizeof(pi));
        BOOL spawned = FALSE;
        {
            // The shell must handle Ctrl+C whatever launched Magerie (see
            // "Ctrl+C disposition" above). The bit is copied from this process
            // at CreateProcess, and no creation flag clears it, so clear ours
            // for the duration of the call and put the launcher's state back
            // afterwards: Magerie's own response to a console it may be
            // attached to stays what its launcher chose. Process-wide state,
            // hence the lock, so two spawns cannot interleave and restore the
            // wrong value. (A ^C typed into an attached console during the
            // call would end Magerie, which is what it does anyway when it
            // was launched from a console without the bit.)
            std::lock_guard<std::mutex> lock(CtrlCMutex());
            const bool appIgnoresCtrlC = AppIgnoresCtrlC();
            if (appIgnoresCtrlC) ::SetConsoleCtrlHandler(nullptr, FALSE);
            spawned = ::CreateProcessW(
                shell.path.c_str(), cmdBuf.data(), nullptr, nullptr,
                FALSE,   // no handle inheritance: the pseudoconsole attribute
                         // carries the child's console handles, and inheriting
                         // ours would keep the pipe write end alive past exit
                EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                envBlock.data(),
                workdir.empty() ? nullptr : workdir.c_str(),
                &si.StartupInfo, &pi);
            if (appIgnoresCtrlC) ::SetConsoleCtrlHandler(nullptr, TRUE);
        }

        // The child ends belong to conhost now, whether or not the spawn
        // worked. Holding them would keep the pipes from ever breaking, so the
        // reader would never see EOF.
        ::CloseHandle(toChild.child);
        ::CloseHandle(fromChild.child);

        if (!spawned) {
            ::DeleteProcThreadAttributeList(attrList);
            ::free(attrList);
            GetPseudoConsoleApi().close(pc);
            ::CloseHandle(toChild.parent);
            ::CloseHandle(fromChild.parent);
            return nullptr;
        }
        if (pi.hThread) ::CloseHandle(pi.hThread);

        return std::make_unique<ConPty>(pc, toChild.parent, fromChild.parent,
                                        pi.hProcess, attrList);
    }
};

} // namespace

std::unique_ptr<TerminalEngine> MakeConPtyTerminalEngine() {
    return std::make_unique<TerminalEngine>(std::make_unique<ConPtyFactory>());
}

} // namespace magerie
