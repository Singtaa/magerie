#include "os/Spawn.h"
#include "os/WinString.h"
#include <chrono>
#include <cstdlib>
#include <thread>
#include <windows.h>

namespace magerie::os {

namespace {

bool IsFile(const std::wstring& path) {
    const DWORD attrs = GetFileAttributesW(path.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_DIRECTORY);
}

// The ';'-separated entries of an environment list, quotes stripped, empties dropped.
std::vector<std::wstring> ListEntries(const wchar_t* list) {
    std::vector<std::wstring> out;
    std::wstring entry;
    for (const wchar_t* p = list;; ++p) {
        if (*p == L';' || *p == L'\0') {
            if (!entry.empty()) out.push_back(std::move(entry));
            entry.clear();
            if (*p == L'\0') break;
        } else if (*p != L'"') {
            entry += *p;
        }
    }
    return out;
}

} // namespace

bool IsExecutableFile(const std::string& path) {
    return IsFile(Utf8ToWide(path));
}

std::string FindOnPath(const std::string& name) {
    const wchar_t* path = _wgetenv(L"PATH");
    if (!path) return {};
    const wchar_t* pathExt = _wgetenv(L"PATHEXT");
    // Only what CreateProcess starts: PATHEXT also lists .JS, .VBS, .PY and more.
    std::vector<std::wstring> exts;
    for (std::wstring& ext : ListEntries(pathExt && *pathExt ? pathExt : L".COM;.EXE;.BAT;.CMD")) {
        if (_wcsicmp(ext.c_str(), L".COM") == 0 || _wcsicmp(ext.c_str(), L".EXE") == 0 ||
            _wcsicmp(ext.c_str(), L".BAT") == 0 || _wcsicmp(ext.c_str(), L".CMD") == 0) exts.push_back(std::move(ext));
    }
    const std::wstring wideName = Utf8ToWide(name);
    for (std::wstring& dir : ListEntries(path)) {
        if (dir.back() != L'\\' && dir.back() != L'/') dir += L'\\';
        for (const std::wstring& ext : exts) {
            const std::wstring candidate = dir + wideName + ext;
            if (IsFile(candidate)) return WideToUtf8(candidate);
        }
    }
    return {};
}

// Quote one argv element for the CreateProcess command line, per the CRT's
// argv parsing rules (backslash-run + quote escaping).
static void AppendQuotedArg(std::string& cmd, const std::string& arg) {
    if (!cmd.empty()) cmd += ' ';
    if (!arg.empty() && arg.find_first_of(" \t\"") == std::string::npos) {
        cmd += arg;
        return;
    }
    cmd += '"';
    size_t backslashes = 0;
    for (char ch : arg) {
        if (ch == '\\') {
            backslashes++;
            continue;
        }
        if (ch == '"') {
            cmd.append(backslashes * 2 + 1, '\\');
            cmd += '"';
            backslashes = 0;
            continue;
        }
        cmd.append(backslashes, '\\');
        cmd += ch;
        backslashes = 0;
    }
    cmd.append(backslashes * 2, '\\');
    cmd += '"';
}

ProcessResult RunProcess(const std::string& exe,
                         const std::vector<std::string>& args,
                         int timeoutMs) {
    return RunProcess(exe, args, timeoutMs, {});
}

ProcessResult RunProcess(const std::string& exe,
                         const std::vector<std::string>& args,
                         int timeoutMs,
                         const std::vector<EnvChange>& env) {
    ProcessResult result;

    // This process's environment with `env` applied, as a block for
    // CreateProcessW: NAME=value entries, each ended by a 0, then one more.
    std::wstring envBlock;
    if (!env.empty()) {
        auto sameName = [](const std::wstring& a, const std::wstring& b) {
            return a.size() == b.size() && CompareStringOrdinal(a.data(), (int)a.size(), b.data(), (int)b.size(), TRUE) == CSTR_EQUAL;
        };
        std::vector<std::wstring> wideChanges;
        for (const EnvChange& c : env) wideChanges.push_back(Utf8ToWide(c.name));
        if (wchar_t* block = GetEnvironmentStringsW()) {
            for (const wchar_t* p = block; *p; p += wcslen(p) + 1) {
                const std::wstring kv = p;
                // A leading '=' is part of a hidden per-drive entry's name (=C:).
                const size_t eq = kv.find(L'=', 1);
                const std::wstring name = kv.substr(0, eq);
                bool changed = false;
                for (const std::wstring& n : wideChanges) changed = changed || sameName(n, name);
                if (!changed) { envBlock += kv; envBlock += L'\0'; }
            }
            FreeEnvironmentStringsW(block);
        }
        for (const EnvChange& c : env) {
            if (!c.value) continue;
            envBlock += Utf8ToWide(c.name + "=" + *c.value);
            envBlock += L'\0';
        }
        envBlock += L'\0';
    }

    SECURITY_ATTRIBUTES sa{};
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE outRead = nullptr, outWrite = nullptr;
    HANDLE errRead = nullptr, errWrite = nullptr;
    if (!CreatePipe(&outRead, &outWrite, &sa, 0)) return result;
    if (!CreatePipe(&errRead, &errWrite, &sa, 0)) {
        CloseHandle(outRead); CloseHandle(outWrite);
        return result;
    }
    SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(errRead, HANDLE_FLAG_INHERIT, 0);

    std::string cmdLine;
    AppendQuotedArg(cmdLine, exe);
    for (const auto& a : args) AppendQuotedArg(cmdLine, a);
    std::wstring wideCmdLine = Utf8ToWide(cmdLine);

    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdOutput = outWrite;
    si.hStdError = errWrite;
    si.hStdInput = INVALID_HANDLE_VALUE;
    PROCESS_INFORMATION pi{};

    // .cmd / .bat shims (the npm-installed `claude.cmd`) need cmd.exe; pass
    // CREATE_NO_WINDOW so no console flashes over the app.
    BOOL ok = CreateProcessW(nullptr, wideCmdLine.data(), nullptr, nullptr, TRUE,
                             CREATE_NO_WINDOW | (env.empty() ? 0 : CREATE_UNICODE_ENVIRONMENT),
                             env.empty() ? nullptr : envBlock.data(), nullptr, &si, &pi);
    CloseHandle(outWrite);
    CloseHandle(errWrite);
    if (!ok) {
        CloseHandle(outRead);
        CloseHandle(errRead);
        return result;
    }
    CloseHandle(pi.hThread);

    const ULONGLONG deadline = GetTickCount64() + (timeoutMs > 0 ? (ULONGLONG)timeoutMs : 10000ULL);
    bool timedOut = false;
    bool outOpen = true, errOpen = true;
    char buf[4096];
    // Drain-with-deadline loop: PeekNamedPipe keeps the reads non-blocking so
    // the wall clock is always honored.
    while (outOpen || errOpen) {
        if (GetTickCount64() >= deadline) { timedOut = true; break; }
        bool readAny = false;
        DWORD avail = 0, got = 0;
        if (outOpen) {
            if (PeekNamedPipe(outRead, nullptr, 0, nullptr, &avail, nullptr)) {
                if (avail > 0 && ReadFile(outRead, buf, sizeof(buf), &got, nullptr) && got > 0) {
                    result.out.append(buf, got);
                    readAny = true;
                }
            } else {
                outOpen = false; // broken pipe: child closed stdout
            }
        }
        avail = 0; got = 0;
        if (errOpen) {
            if (PeekNamedPipe(errRead, nullptr, 0, nullptr, &avail, nullptr)) {
                if (avail > 0 && ReadFile(errRead, buf, sizeof(buf), &got, nullptr) && got > 0) {
                    result.err.append(buf, got);
                    readAny = true;
                }
            } else {
                errOpen = false;
            }
        }
        if (!readAny) {
            // Nothing buffered: if the child has exited, one final drain pass
            // ran above; otherwise yield briefly.
            if (WaitForSingleObject(pi.hProcess, 0) == WAIT_OBJECT_0 && !readAny) {
                DWORD availOut = 0, availErr = 0;
                PeekNamedPipe(outRead, nullptr, 0, nullptr, &availOut, nullptr);
                PeekNamedPipe(errRead, nullptr, 0, nullptr, &availErr, nullptr);
                if (availOut == 0 && availErr == 0) break;
            } else {
                Sleep(15);
            }
        }
    }
    CloseHandle(outRead);
    CloseHandle(errRead);

    if (timedOut) {
        TerminateProcess(pi.hProcess, 1);
        WaitForSingleObject(pi.hProcess, 2000);
        CloseHandle(pi.hProcess);
        return result;
    }

    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD exitCode = (DWORD)-1;
    GetExitCodeProcess(pi.hProcess, &exitCode);
    CloseHandle(pi.hProcess);
    result.ran = true;
    result.status = (int)exitCode;
    return result;
}

namespace {

class WinChild final : public ChildProcess {
public:
    WinChild(HANDLE process, DWORD pid, HANDLE in, HANDLE out) : _process(process), _pid(pid), _in(in), _out(out) {}
    ~WinChild() override {
        CloseInput();
        if (_out) CloseHandle(_out);
        HANDLE process = _process;
        if (_exited) {
            CloseHandle(process);
            return;
        }
        // The child exits on the EOF; ended if it has not gone in 5 s.
        std::thread([process] {
            if (WaitForSingleObject(process, 5000) != WAIT_OBJECT_0) TerminateProcess(process, 1);
            CloseHandle(process);
        }).detach();
    }
    bool Write(const std::string& text) override {
        if (!_in) return false;
        DWORD done = 0;
        return WriteFile(_in, text.data(), static_cast<DWORD>(text.size()), &done, nullptr) && done == text.size();
    }
    void CloseInput() override {
        if (_in) CloseHandle(_in);
        _in = nullptr;
    }
    std::string ReadOutput() override {
        std::string out;
        if (!_out) return out;
        char buf[4096];
        for (;;) {
            DWORD avail = 0, got = 0;
            if (!PeekNamedPipe(_out, nullptr, 0, nullptr, &avail, nullptr)) {
                CloseHandle(_out);  // broken: the child closed its stdout
                _out = nullptr;
                break;
            }
            if (avail == 0) break;
            if (!ReadFile(_out, buf, avail < sizeof(buf) ? avail : static_cast<DWORD>(sizeof(buf)), &got, nullptr) || got == 0) break;
            out.append(buf, got);
        }
        return out;
    }
    bool Exited(int* status) override {
        if (!_exited) {
            if (WaitForSingleObject(_process, 0) != WAIT_OBJECT_0) return false;
            DWORD code = static_cast<DWORD>(-1);
            GetExitCodeProcess(_process, &code);
            _exited = true;
            _status = static_cast<int>(code);
        }
        if (status) *status = _status;
        return true;
    }
    void Kill() override {
        if (!_exited) TerminateProcess(_process, 1);
    }
    long Pid() const override { return static_cast<long>(_pid); }

private:
    HANDLE _process;
    DWORD _pid;
    HANDLE _in;
    HANDLE _out;
    bool _exited = false;
    int _status = -1;
};

} // namespace

std::unique_ptr<ChildProcess> StartProcess(const std::string& exe,
                                           const std::vector<std::string>& args,
                                           const std::vector<std::pair<std::string, std::string>>& env,
                                           const std::string& stderrPath) {
    SECURITY_ATTRIBUTES sa{};
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;
    HANDLE inRead = nullptr, inWrite = nullptr, outRead = nullptr, outWrite = nullptr;
    if (!CreatePipe(&inRead, &inWrite, &sa, 0)) return nullptr;
    if (!CreatePipe(&outRead, &outWrite, &sa, 0)) {
        CloseHandle(inRead); CloseHandle(inWrite);
        return nullptr;
    }
    // The parent's ends stay out of the child.
    SetHandleInformation(inWrite, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(outRead, HANDLE_FLAG_INHERIT, 0);

    std::string cmdLine;
    AppendQuotedArg(cmdLine, exe);
    for (const auto& a : args) AppendQuotedArg(cmdLine, a);
    std::wstring wideCmdLine = Utf8ToWide(cmdLine);

    // The caller's environment, each override set over it (a block of
    // NUL-ended name=value strings, ended by another NUL).
    std::wstring block;
    if (wchar_t* current = GetEnvironmentStringsW()) {
        for (const wchar_t* e = current; *e; e += wcslen(e) + 1) {
            const std::wstring var(e);
            const size_t eq = var.find(L'=', 1);
            bool replaced = false;
            for (const auto& [name, value] : env) {
                const std::wstring wname = Utf8ToWide(name);
                if (eq == wname.size() && _wcsnicmp(var.c_str(), wname.c_str(), eq) == 0) replaced = true;
            }
            if (!replaced) block += var + L'\0';
        }
        FreeEnvironmentStringsW(current);
    }
    for (const auto& [name, value] : env) {
        if (!value.empty()) block += Utf8ToWide(name + "=" + value) + L'\0';
    }
    block += L'\0';

    HANDLE errFile = CreateFileW(Utf8ToWide(stderrPath.empty() ? "NUL" : stderrPath).c_str(), GENERIC_WRITE, FILE_SHARE_READ,
                                 &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (errFile == INVALID_HANDLE_VALUE) {
        CloseHandle(inRead); CloseHandle(inWrite); CloseHandle(outRead); CloseHandle(outWrite);
        return nullptr;
    }

    // The child inherits these three handles and no other: a ConPTY shell
    // started with bInheritHandles holds every inheritable handle, and one
    // holding the stdin's write end would keep the EOF from coming.
    HANDLE inherit[3] = {inRead, outWrite, errFile};
    SIZE_T attrSize = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &attrSize);
    std::vector<unsigned char> attrBuf(attrSize);
    auto* attrs = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(attrBuf.data());
    const bool listed = InitializeProcThreadAttributeList(attrs, 1, 0, &attrSize) &&
                        UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherit, sizeof(inherit), nullptr, nullptr);
    BOOL ok = FALSE;
    PROCESS_INFORMATION pi{};
    if (listed) {
        STARTUPINFOEXW si{};
        si.StartupInfo.cb = sizeof(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = inRead;
        si.StartupInfo.hStdOutput = outWrite;
        si.StartupInfo.hStdError = errFile;
        si.lpAttributeList = attrs;
        ok = CreateProcessW(nullptr, wideCmdLine.data(), nullptr, nullptr, TRUE,
                            CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT, block.data(), nullptr,
                            &si.StartupInfo, &pi);
        DeleteProcThreadAttributeList(attrs);
    }
    CloseHandle(inRead);
    CloseHandle(outWrite);
    CloseHandle(errFile);
    if (!ok) {
        CloseHandle(inWrite);
        CloseHandle(outRead);
        return nullptr;
    }
    CloseHandle(pi.hThread);
    return std::make_unique<WinChild>(pi.hProcess, pi.dwProcessId, inWrite, outRead);
}

} // namespace magerie::os
