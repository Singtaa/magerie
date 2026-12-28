// held_app.h on Windows: CreateProcessW with a three-handle inherit list, as
// magerie-launcher.ps1's Start-Child does.

#include "tools/route/held_app.h"

#include "os/WinString.h"

#include <windows.h>
#include <shellapi.h>

namespace magerie::route {

namespace {

// One argument as CommandLineToArgvW reads it back.
std::wstring Quote(const std::wstring& a) {
    if (!a.empty() && a.find_first_of(L" \t\"") == std::wstring::npos) return a;
    std::wstring o = L"\"";
    size_t slashes = 0;
    for (const wchar_t c : a) {
        if (c == L'\\') { slashes++; continue; }
        if (c == L'"') o.append(slashes * 2 + 1, L'\\');
        else o.append(slashes, L'\\');
        slashes = 0;
        o += c;
    }
    o.append(slashes * 2, L'\\');
    return o + L"\"";
}

HANDLE OpenLog(const std::string& path) {
    SECURITY_ATTRIBUTES sa{sizeof(sa), nullptr, TRUE};
    return CreateFileW(os::Utf8ToWide(path).c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa,
                       CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
}

class WinHeldApp final : public HeldApp {
public:
    WinHeldApp(HANDLE process, HANDLE pipe, DWORD pid) : _process(process), _pipe(pipe), _pid(pid) {}
    ~WinHeldApp() override {
        ClosePipe();
        if (_watch != INVALID_HANDLE_VALUE) FindCloseChangeNotification(_watch);
        CloseHandle(_process);
    }
    long Pid() const override { return static_cast<long>(_pid); }
    bool Exited(int ms) override { return WaitForSingleObject(_process, static_cast<DWORD>(ms)) == WAIT_OBJECT_0; }
    bool WaitExitOrDirChange(const std::string& dir, int ms) override {
        if (_watch == INVALID_HANDLE_VALUE) {
            // The runtime file is written in place or replaced (AgentRuntimeFile).
            _watch = FindFirstChangeNotificationW(os::Utf8ToWide(dir).c_str(), FALSE,
                                                  FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_SIZE);
            if (_watch == INVALID_HANDLE_VALUE) return Exited(ms < 20 ? ms : 20);  // no folder yet: look again soon
        }
        HANDLE both[2] = {_process, _watch};
        const DWORD r = WaitForMultipleObjects(2, both, FALSE, static_cast<DWORD>(ms));
        // Re-armed before the caller reads, so a change after the read signals.
        if (r == WAIT_OBJECT_0 + 1) FindNextChangeNotification(_watch);
        return r == WAIT_OBJECT_0;
    }
    void ClosePipe() override {
        if (_pipe) { CloseHandle(_pipe); _pipe = nullptr; }
    }

private:
    HANDLE _process;
    HANDLE _pipe;
    DWORD _pid;
    HANDLE _watch = INVALID_HANDLE_VALUE;
};

} // namespace

std::unique_ptr<HeldApp> StartHeldApp(const std::string& exe, const std::vector<std::string>& args,
                                      const std::string& errPath, const std::string& outPath, std::string& error) {
    const std::wstring wexe = os::Utf8ToWide(exe);
    std::wstring cmd = Quote(wexe);
    for (const auto& a : args) cmd += L" " + Quote(os::Utf8ToWide(a));

    // Neither end inheritable, then the read end alone made so: the write end
    // never is, so no other child of this process holds the pipe open.
    SECURITY_ATTRIBUTES plain{sizeof(plain), nullptr, FALSE};
    HANDLE read = nullptr, write = nullptr;
    if (!CreatePipe(&read, &write, &plain, 0)) { error = "CreatePipe failed"; return nullptr; }
    SetHandleInformation(read, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    HANDLE out = OpenLog(outPath), err = OpenLog(errPath);
    std::unique_ptr<HeldApp> app;
    if (out == INVALID_HANDLE_VALUE || err == INVALID_HANDLE_VALUE) {
        error = "could not write its log in " + errPath;
    } else {
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
        std::vector<char> listBuf(size);
        auto* list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(listBuf.data());
        HANDLE inherit[3] = {read, out, err};
        if (InitializeProcThreadAttributeList(list, 1, 0, &size) &&
            UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherit, sizeof(inherit), nullptr, nullptr)) {
            STARTUPINFOEXW si{};
            si.StartupInfo.cb = sizeof(si);
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = read;
            si.StartupInfo.hStdOutput = out;
            si.StartupInfo.hStdError = err;
            si.lpAttributeList = list;
            // Its own process group, no console, and out of this shell's job
            // when the job allows it (an agent's one-shot shell ends its job's
            // processes with it); a job that forbids breaking away keeps it.
            const DWORD flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW;
            PROCESS_INFORMATION pi{};
            std::wstring line = cmd;
            BOOL ok = CreateProcessW(wexe.c_str(), line.data(), nullptr, nullptr, TRUE, flags | CREATE_BREAKAWAY_FROM_JOB,
                                     nullptr, nullptr, &si.StartupInfo, &pi);
            if (!ok && GetLastError() == ERROR_ACCESS_DENIED) {
                line = cmd;
                ok = CreateProcessW(wexe.c_str(), line.data(), nullptr, nullptr, TRUE, flags, nullptr, nullptr, &si.StartupInfo, &pi);
            }
            if (ok) {
                CloseHandle(pi.hThread);
                app = std::make_unique<WinHeldApp>(pi.hProcess, write, pi.dwProcessId);
            } else {
                error = "CreateProcess failed (error " + std::to_string(GetLastError()) + ")";
            }
            DeleteProcThreadAttributeList(list);
        } else {
            error = "could not limit its inherited handles";
        }
    }
    CloseHandle(read);
    if (out != INVALID_HANDLE_VALUE) CloseHandle(out);
    if (err != INVALID_HANDLE_VALUE) CloseHandle(err);
    if (!app) CloseHandle(write);
    return app;
}

std::vector<std::string> Utf8Args(int argc, char** argv) {
    int n = 0;
    LPWSTR* w = CommandLineToArgvW(GetCommandLineW(), &n);
    std::vector<std::string> out;
    if (!w) {
        for (int i = 0; i < argc; i++) out.emplace_back(argv[i]);
        return out;
    }
    for (int i = 0; i < n; i++) out.push_back(os::WideToUtf8(w[i]));
    LocalFree(w);
    return out;
}

std::string AbsolutePath(const std::string& path) {
    const std::wstring w = os::Utf8ToWide(path);
    const DWORD n = GetFullPathNameW(w.c_str(), 0, nullptr, nullptr);
    if (!n) return path;
    std::wstring full(n, L'\0');
    const DWORD got = GetFullPathNameW(w.c_str(), n, full.data(), nullptr);
    full.resize(got);
    return os::WideToUtf8(full);
}

} // namespace magerie::route
