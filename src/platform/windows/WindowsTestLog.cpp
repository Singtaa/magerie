#include "platform/windows/WindowsTestLog.h"
#include "platform/windows/WindowsFileSystem.h"
#include "fs/LongPath.h"
#include "os/WinString.h"
#include "runtime/SessionLog.h"

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <dbghelp.h>     // SymFromAddr / StackWalk64
#include <fcntl.h>
#include <io.h>

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace magerie {

void DrainD3DDebugMessagesToStderr();   // D2DRenderer.cpp

namespace {

// Fallback only: iostreams swapped onto an ofstream, CRT streams dark.
std::ofstream g_fallbackLog;
std::streambuf* g_origCout = nullptr;
std::streambuf* g_origCerr = nullptr;

void FlushLog() {
    std::cerr.flush();
    fflush(nullptr);
    if (g_fallbackLog.is_open()) g_fallbackLog.flush();
}

// MAGERIE_CRASH_DUMP_DIR set: a full-memory minidump of this process,
// Magerie-<pid>-<yyyymmdd-hhmmss>.dmp in that folder, written by the crashing
// process itself. A debugger that attaches to take dumps (ProcDump) suspends
// every thread while it attaches: about 11 s on the gate box, which failed
// whatever timing test was running then (#1163). Unset (test.ps1 and the
// golden path leave it so): no dump. One line in the log either way it goes.
void WriteCrashDump(EXCEPTION_POINTERS* ep, std::ostream& log) {
    wchar_t dir[MAX_PATH];
    const DWORD n = GetEnvironmentVariableW(L"MAGERIE_CRASH_DUMP_DIR", dir, MAX_PATH);
    if (n == 0 || n >= MAX_PATH) return;
    CreateDirectoryW(dir, nullptr);   // one level; an existing folder is fine
    SYSTEMTIME t;
    GetLocalTime(&t);
    wchar_t path[MAX_PATH + 64];
    swprintf_s(path, L"%s\\Magerie-%lu-%04u%02u%02u-%02u%02u%02u.dmp", dir, GetCurrentProcessId(),
               t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
    char narrow[MAX_PATH * 3 + 64] = "";
    WideCharToMultiByte(CP_UTF8, 0, path, -1, narrow, sizeof(narrow), nullptr, nullptr);
    HANDLE f = CreateFileW(path, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (f == INVALID_HANDLE_VALUE) {
        log << "crash-dump: could not create " << narrow << " (error " << GetLastError() << ")\n";
        return;
    }
    MINIDUMP_EXCEPTION_INFORMATION mei = {};
    mei.ThreadId = GetCurrentThreadId();
    mei.ExceptionPointers = ep;
    mei.ClientPointers = FALSE;
    const auto type = static_cast<MINIDUMP_TYPE>(MiniDumpWithFullMemory | MiniDumpWithHandleData);
    const BOOL ok = MiniDumpWriteDump(GetCurrentProcess(), GetCurrentProcessId(), f, type,
                                      ep ? &mei : nullptr, nullptr, nullptr);
    const DWORD err = ok ? 0 : GetLastError();
    CloseHandle(f);
    if (ok) {
        log << "crash-dump: " << narrow << "\n";
    } else {
        DeleteFileW(path);
        log << "crash-dump: MiniDumpWriteDump failed (0x" << std::hex << err << std::dec << ")\n";
    }
}

// Module + offset first: needs no symbols, survives a hosed heap. Then the
// dump (when asked), then the stack walk, which may allocate.
LONG WINAPI CrashTracer(EXCEPTION_POINTERS* ep) {
    std::ostream& log = std::cerr;
    char line[1024];
    log << "\n__MAGERIE_CRASH__\n";
    // A debug-layer break lands here with its message still queued.
    DrainD3DDebugMessagesToStderr();

    const EXCEPTION_RECORD* er = ep && ep->ExceptionRecord ? ep->ExceptionRecord : nullptr;
    if (er) {
        snprintf(line, sizeof(line), "code=0x%08lX ip=%p flags=0x%lX\n",
                 (unsigned long)er->ExceptionCode, er->ExceptionAddress,
                 (unsigned long)er->ExceptionFlags);
        log << line;
        if (er->ExceptionCode == EXCEPTION_ACCESS_VIOLATION && er->NumberParameters >= 2) {
            ULONG_PTR rw = er->ExceptionInformation[0];
            const char* op = rw == 0 ? "read" : (rw == 1 ? "write" : "execute");
            snprintf(line, sizeof(line), "access-violation: %s at 0x%p\n",
                     op, (void*)er->ExceptionInformation[1]);
            log << line;
        }
        HMODULE mod = nullptr;
        if (GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS |
                                   GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                               (LPCWSTR)er->ExceptionAddress, &mod) && mod) {
            wchar_t modPath[MAX_PATH] = L"";
            GetModuleFileNameW(mod, modPath, MAX_PATH);
            char narrow[MAX_PATH] = "";
            WideCharToMultiByte(CP_UTF8, 0, modPath, -1, narrow, sizeof(narrow), nullptr, nullptr);
            snprintf(line, sizeof(line), "ip-module: %s base=%p +0x%llX\n", narrow, (void*)mod,
                     (unsigned long long)((uintptr_t)er->ExceptionAddress - (uintptr_t)mod));
            log << line;
        }
    }
    FlushLog();
    WriteCrashDump(ep, log);
    FlushLog();

    if (ep && ep->ContextRecord) {
        HANDLE proc = GetCurrentProcess();
        HANDLE thread = GetCurrentThread();
        SymSetOptions(SYMOPT_LOAD_LINES | SYMOPT_DEFERRED_LOADS | SYMOPT_UNDNAME);
        // The exe names its PDB by file name only (/PDBALTPATH, so no build
        // machine's path ships in it): look for it beside the exe.
        wchar_t symDir[MAX_PATH] = {};
        const DWORD symLen = GetModuleFileNameW(nullptr, symDir, MAX_PATH);
        if (symLen > 0 && symLen < MAX_PATH) {
            if (wchar_t* slash = wcsrchr(symDir, L'\\')) *slash = L'\0';
        } else {
            symDir[0] = L'\0';
        }
        if (SymInitializeW(proc, symDir[0] ? symDir : nullptr, TRUE)) {
            CONTEXT ctx = *ep->ContextRecord;
            STACKFRAME64 sf = {};
            sf.AddrPC.Offset = ctx.Rip;    sf.AddrPC.Mode = AddrModeFlat;
            sf.AddrFrame.Offset = ctx.Rbp; sf.AddrFrame.Mode = AddrModeFlat;
            sf.AddrStack.Offset = ctx.Rsp; sf.AddrStack.Mode = AddrModeFlat;
            char symBuf[sizeof(SYMBOL_INFO) + 512];
            for (int i = 0; i < 64; i++) {
                if (!StackWalk64(IMAGE_FILE_MACHINE_AMD64, proc, thread, &sf, &ctx, nullptr,
                                 SymFunctionTableAccess64, SymGetModuleBase64, nullptr)) break;
                if (sf.AddrPC.Offset == 0) break;
                SYMBOL_INFO* sym = reinterpret_cast<SYMBOL_INFO*>(symBuf);
                sym->SizeOfStruct = sizeof(SYMBOL_INFO);
                sym->MaxNameLen = 512;
                DWORD64 disp = 0;
                const char* name = "?";
                if (SymFromAddr(proc, sf.AddrPC.Offset, &disp, sym)) name = sym->Name;
                IMAGEHLP_LINE64 li = {}; li.SizeOfStruct = sizeof(li);
                DWORD lineDisp = 0;
                char loc[320] = "";
                if (SymGetLineFromAddr64(proc, sf.AddrPC.Offset, &lineDisp, &li)) {
                    snprintf(loc, sizeof(loc), " (%s:%lu)", li.FileName, (unsigned long)li.LineNumber);
                }
                snprintf(line, sizeof(line), "  #%02d 0x%016llX %s+0x%llX%s\n", i,
                         (unsigned long long)sf.AddrPC.Offset, name, (unsigned long long)disp, loc);
                log << line;
            }
        }
    }
    log << "__MAGERIE_CRASH_END__\n";
    FlushLog();
    return EXCEPTION_EXECUTE_HANDLER;
}

std::filesystem::path LogPath(const std::string& utf8) {
    if (!utf8.empty()) {
        const std::wstring w = os::Utf8ToWide(utf8.c_str());
        if (!w.empty()) return std::filesystem::absolute(std::filesystem::path(w));
    }
    wchar_t exe[MAX_PATH];
    if (GetModuleFileNameW(nullptr, exe, MAX_PATH)) {
        return std::filesystem::path(exe).parent_path() / "magerie_test_output.txt";
    }
    return "magerie_test_output.txt";
}

// Our own handle, so the sharing mode lets a test read the log back (a
// CRT-opened one fails with ERROR_SHARING_VIOLATION), duped onto both
// descriptors: one write position, or a __TEST_RESULTS_JSON__ marker gets
// overwritten. Never freopen: a second freopen of the path onto stderr fails
// EACCES and leaves stderr closed, and the next write is __fastfail
// (0xC0000409, empty log).
bool CaptureCrtStreams(const std::filesystem::path& path) {
    HANDLE h = CreateFileW(path.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
                           CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    const int fd = _open_osfhandle(reinterpret_cast<intptr_t>(h), _O_WRONLY | _O_TEXT);   // text: CRLF
    if (fd < 0) {
        CloseHandle(h);
        return false;
    }
    // A GUI process with no console has no descriptor behind stdout/stderr
    // (_fileno is -2): give each one first (NUL), then dup the log onto it.
    FILE* reopened = nullptr;
    if (_fileno(stdout) < 0) freopen_s(&reopened, "NUL", "w", stdout);
    if (_fileno(stderr) < 0) freopen_s(&reopened, "NUL", "w", stderr);
    const bool outOk = _fileno(stdout) >= 0 && _dup2(fd, _fileno(stdout)) == 0;
    const bool errOk = _fileno(stderr) >= 0 && _dup2(fd, _fileno(stderr)) == 0;
    _close(fd);   // the dups keep the handle
    if (!outOk || !errOk) return false;
    setvbuf(stdout, nullptr, _IONBF, 0);   // a crash must not eat the tail
    setvbuf(stderr, nullptr, _IONBF, 0);
    return true;
}

} // namespace

void OpenTestLog(const std::string& path) {
    const std::filesystem::path logPath = LogPath(path);
    // The fallback leaves fprintf(stderr) dark (~39 native diagnostics);
    // windows-test-mode-capture.test.tsx goes red there.
    if (!CaptureCrtStreams(logPath)) {
        g_fallbackLog.open(logPath, std::ios::out | std::ios::trunc);
        if (g_fallbackLog.is_open()) {
            g_origCout = std::cout.rdbuf(g_fallbackLog.rdbuf());
            g_origCerr = std::cerr.rdbuf(g_fallbackLog.rdbuf());
        }
    }
    _putenv_s("MAGERIE_TEST_LOG", logPath.string().c_str());
    // windows-test-mode-capture.test.tsx greps all three.
    fprintf(stderr, "[test-mode] crt stderr captured\n");
    std::cout << "[test-mode] iostream cout captured" << std::endl;
    std::cerr << "[test-mode] iostream cerr captured" << std::endl;
    SetUnhandledExceptionFilter(CrashTracer);
    // scripts/check-crash-dump.ps1 crashes a test process here on purpose:
    // an access violation the crash tracer above handles.
    if (const char* crash = std::getenv("MAGERIE_CRASH_AT_START_FOR_TESTS"); crash && std::string(crash) == "1") {
        fprintf(stderr, "[test-mode] crashing on purpose (MAGERIE_CRASH_AT_START_FOR_TESTS)\n");
        volatile int* nowhere = nullptr;
        *nowhere = 1;
    }
    // #1133: a shard that ends with code 1 and no results says here whether it
    // left through the CRT (exit(), or WinMain returning: this line) or was
    // ended from outside (TerminateProcess runs no handler: no line).
    std::atexit([] { fprintf(stderr, "[test-mode] process exit through the CRT\n"); });
}

std::string OpenSessionLog() {
    WindowsFileSystem fs;   // only for the folder rule: no watch thread starts
    const std::string dir = SessionLog::Dir(fs);
    if (dir.empty()) return {};
    std::error_code ec;
    const std::filesystem::path folder = OsFsPath(dir);
    std::filesystem::create_directories(folder, ec);

    std::vector<SessionLog::File> files;
    for (const auto& e : std::filesystem::directory_iterator(folder, ec)) {
        std::error_code fec;
        if (!e.is_regular_file(fec)) continue;
        const std::u8string name = e.path().filename().u8string();
        files.push_back({std::string(name.begin(), name.end()),
                         static_cast<int64_t>(e.last_write_time(fec).time_since_epoch().count()),
                         static_cast<uint64_t>(e.file_size(fec))});
    }
    for (const std::string& name : SessionLog::ToPrune(std::move(files))) {
        std::filesystem::remove(folder / std::filesystem::path(std::u8string(name.begin(), name.end())), ec);
    }

    const unsigned long pid = GetCurrentProcessId();
    const std::string path = fs.Join({dir, SessionLog::FileName(pid)});
    if (!CaptureCrtStreams(OsFsPath(path))) return {};
    // getenv hands these bytes back as they are: UTF-8 for the instance's logPath.
    _putenv_s("MAGERIE_SESSION_LOG", path.c_str());
    SetUnhandledExceptionFilter(CrashTracer);

    SYSTEMTIME t;
    GetLocalTime(&t);
    fprintf(stderr, "[session-log] Magerie pid %lu, %04u-%02u-%02u %02u:%02u:%02u\n", pid,
            t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
    if (const char* probe = std::getenv("MAGERIE_SESSION_LOG_PROBE_FOR_TESTS"); probe && std::string(probe) == "1") {
        fprintf(stderr, "[session-log] probe: crt stderr\n");
        std::cerr << "[session-log] probe: iostream cerr" << std::endl;
    }
    return path;
}

void CloseTestLog() {
    std::cout.flush();
    FlushLog();
    if (g_origCout) std::cout.rdbuf(g_origCout);
    if (g_origCerr) std::cerr.rdbuf(g_origCerr);
    if (g_fallbackLog.is_open()) g_fallbackLog.close();
}

} // namespace magerie
