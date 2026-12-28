// Windows implementation of magerie::DialogProvider (declared in core/dialogs/DialogProvider.h).
//
// Backed by:
//   - MessageBoxW for alerts
//   - IFileOpenDialog / IFileSaveDialog (Common Item Dialog API) for file pickers
//   - ShellExecuteW for OpenUrl
//   - WindowsEyedropper (a screen colour sampler overlay) for ShowEyedropper;
//     Windows has no system one
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "dialogs/DialogProvider.h"
#include "os/WinString.h"
#include "runtime/TestConfig.h"
#include "async/MainThreadQueue.h"
#include "platform/windows/WindowsDialogs.h"
#include "platform/windows/WindowsEyedropper.h"

#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <wrl/client.h>

#include <cstdio>
#include <cstring>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace magerie {

namespace {

// The window a dialog belongs to (#748): the asking App's (one per process
// here, so the same window GetActiveWindow found unless another was active),
// else this thread's active window. Call on the main thread: GetActiveWindow
// is per-thread.
HWND OwnerWindow(void* parent) {
    HWND asked = static_cast<HWND>(parent);
    return asked && ::IsWindow(asked) ? asked : ::GetActiveWindow();
}

// AnswerNextSavePanel's one-shot answer (WindowsDialogs.h). Main thread only.
std::string g_nextSaveAnswer;
ULONGLONG g_nextSaveAnswerAt = 0;
constexpr ULONGLONG kSaveAnswerLapseMs = 10000;

// A headless app (WindowsHeadlessHost.h) has no window to put a dialog on and
// nobody to answer it (docs/design/headless.md): every dialog is answered at
// once and the answer logged, so it never blocks the agent server. Mirrors
// AppleDialogProvider.
bool HeadlessApp() { return g_testConfig.HeadlessApp(); }

class WindowsDialogProvider : public DialogProvider {
public:
    void ShowAlert(const AlertOptions& options, AlertCallback callback) override {
        if (HeadlessApp()) {
            // Cancel, or a lone OK (UnattendedAlertAnswer): nothing a person
            // did not choose happens because nobody was there.
            const int answer = UnattendedAlertAnswer(options);
            fprintf(stderr, "[headless] answered alert \"%s\" (%s) with button %d\n",
                    options.title.c_str(), options.message.c_str(), answer);
            NoteSuppressedDialog(options.title, AlertButtonLabel(options, answer));
            if (callback) MainThreadQueue::Post([callback, answer]() { callback(answer); });
            return;
        }
        // Test mode: never present a blocking MessageBox (it hangs the headless
        // run waiting for a click). Log to stderr + answer with the default button.
        // Marshalled through MainThreadQueue like every callback here, so it never
        // reenters the QuickJS call that invoked us. Mirrors AppleDialogProvider.
        if (g_testConfig.testMode) {
            fprintf(stderr, "[test-mode] suppressed alert: %s - %s\n",
                    options.title.c_str(), options.message.c_str());
            NoteSuppressedDialog(options.title, AlertButtonLabel(options, options.defaultButtonIndex >= 0 ? options.defaultButtonIndex : 0));
            if (callback) {
                int idx = options.defaultButtonIndex >= 0 ? options.defaultButtonIndex : 0;
                MainThreadQueue::Post([callback, idx]() { callback(idx); });
            }
            return;
        }
        AlertOptions opts = options;
        AlertCallback cb = std::move(callback);

        // Capture the owner window HERE, on the calling (main) thread.
        // GetActiveWindow() is per-thread; on a fresh worker it returns
        // nullptr, which left the MessageBox unowned (it could fall behind
        // the main window). (#287 item 14)
        HWND owner = OwnerWindow(opts.parentWindow);

        // Drive MessageBox on a worker thread so it doesn't reentrantly block
        // the message loop while JS still expects to keep ticking. The result
        // callback is marshalled back through MainThreadQueue below - the
        // DialogBindings lambda calls straight into QuickJS (single-threaded
        // VM), so invoking it from this worker was a data race against the
        // main loop's JS execution. (A previous comment here claimed JS-side
        // adapters already marshalled; nothing did. #287 item 14, #191.)
        std::thread([opts = std::move(opts), cb = std::move(cb), owner]() {
            std::wstring title = os::Utf8ToWide(opts.title.empty() ? "Alert" : opts.title);
            std::wstring body  = os::Utf8ToWide(opts.message);

            UINT type = MB_OK;
            // MessageBox can't render arbitrary button labels; pick the closest
            // standard layout based on button count. For >3 buttons we degrade
            // to OK/Cancel + map result to defaultButtonIndex/cancelButtonIndex.
            int n = static_cast<int>(opts.buttons.size());
            if (n >= 3) type = MB_YESNOCANCEL;
            else if (n == 2) type = MB_OKCANCEL;

            if (opts.isDestructive) type |= MB_ICONWARNING;
            else type |= MB_ICONINFORMATION;

            // Default button shortcut (Enter key)
            if (opts.defaultButtonIndex == 1) type |= MB_DEFBUTTON2;
            else if (opts.defaultButtonIndex == 2) type |= MB_DEFBUTTON3;

            int result = ::MessageBoxW(owner, body.c_str(), title.c_str(), type);

            int buttonIndex = 0;
            // Map MessageBox return → caller's button index. The defaults assume
            // [first=OK/Yes, second=Cancel/No, third=Cancel].
            switch (result) {
                case IDOK:
                case IDYES:   buttonIndex = 0; break;
                case IDNO:    buttonIndex = (n >= 3) ? 1 : 0; break;
                case IDCANCEL: buttonIndex = (opts.cancelButtonIndex >= 0)
                                  ? opts.cancelButtonIndex
                                  : (n - 1); break;
                default: buttonIndex = 0; break;
            }
            if (cb) {
                MainThreadQueue::Post([cb, buttonIndex]() { cb(buttonIndex); });
            }
        }).detach();
    }

    void ShowOpenPanel(const OpenPanelOptions& options, OpenPanelCallback callback) override {
        // Test mode and headless: no modal file picker; return the cancelled (empty) result.
        if (g_testConfig.testMode || HeadlessApp()) {
            fprintf(stderr, "[%s] suppressed Open panel (no modal)\n", HeadlessApp() ? "headless" : "test-mode");
            if (HeadlessApp()) NoteSuppressedDialog(options.title.empty() ? "Open" : options.title, "Cancel");
            if (callback) MainThreadQueue::Post([callback]() { callback({}); });
            return;
        }
        OpenPanelOptions opts = options;
        OpenPanelCallback cb = std::move(callback);

        // Owner captured on the calling thread; callback marshalled via
        // MainThreadQueue. See ShowAlert for the rationale. (#287 item 14)
        HWND owner = OwnerWindow(opts.parentWindow);

        std::thread([opts = std::move(opts), cb = std::move(cb), owner]() {
            // Each worker that touches COM needs its own apartment init —
            // CoInitializeEx must be called once per thread.
            ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

            std::vector<std::string> paths;
            ComPtr<IFileOpenDialog> dialog;
            HRESULT hr = ::CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                                            IID_PPV_ARGS(&dialog));
            if (FAILED(hr)) {
                if (cb) {
                    MainThreadQueue::Post([cb, paths]() { cb(paths); });
                }
                ::CoUninitialize();
                return;
            }

            DWORD flags = 0;
            dialog->GetOptions(&flags);
            if (opts.directory) flags |= FOS_PICKFOLDERS;
            if (opts.multiple)  flags |= FOS_ALLOWMULTISELECT;
            flags |= FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_FILEMUSTEXIST;
            dialog->SetOptions(flags);

            std::wstring titleWide = os::Utf8ToWide(opts.title);
            if (!titleWide.empty()) dialog->SetTitle(titleWide.c_str());

            // File-type filter. Win32 spec: e.g. {{L"Images", L"*.png;*.jpg"}}.
            std::vector<std::wstring> extStorage;
            std::vector<COMDLG_FILTERSPEC> filters;
            std::wstring extPattern;
            if (!opts.directory && !opts.allowedExtensions.empty()) {
                for (const auto& ext : opts.allowedExtensions) {
                    if (!extPattern.empty()) extPattern += L";";
                    extPattern += L"*.";
                    extPattern += os::Utf8ToWide(ext);
                }
                extStorage.push_back(L"Allowed");
                extStorage.push_back(extPattern);
                filters.push_back({extStorage[0].c_str(), extStorage[1].c_str()});
                static const COMDLG_FILTERSPEC kAll{L"All files", L"*.*"};
                filters.push_back(kAll);
                dialog->SetFileTypes(static_cast<UINT>(filters.size()), filters.data());
                dialog->SetFileTypeIndex(1);
            }

            if (!opts.defaultPath.empty()) {
                std::wstring widePath = os::Utf8ToWide(opts.defaultPath);
                ComPtr<IShellItem> folder;
                if (SUCCEEDED(::SHCreateItemFromParsingName(widePath.c_str(), nullptr, IID_PPV_ARGS(&folder)))) {
                    dialog->SetFolder(folder.Get());
                }
            }

            hr = dialog->Show(owner);
            if (SUCCEEDED(hr)) {
                if (opts.multiple) {
                    ComPtr<IShellItemArray> items;
                    if (SUCCEEDED(dialog->GetResults(&items))) {
                        DWORD count = 0;
                        items->GetCount(&count);
                        for (DWORD i = 0; i < count; ++i) {
                            ComPtr<IShellItem> item;
                            if (SUCCEEDED(items->GetItemAt(i, &item))) {
                                PWSTR pathW = nullptr;
                                if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &pathW))) {
                                    paths.push_back(os::WideToUtf8(pathW));
                                    ::CoTaskMemFree(pathW);
                                }
                            }
                        }
                    }
                } else {
                    ComPtr<IShellItem> item;
                    if (SUCCEEDED(dialog->GetResult(&item))) {
                        PWSTR pathW = nullptr;
                        if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &pathW))) {
                            paths.push_back(os::WideToUtf8(pathW));
                            ::CoTaskMemFree(pathW);
                        }
                    }
                }
            }

            if (cb) {
                MainThreadQueue::Post([cb, paths = std::move(paths)]() { cb(paths); });
            }
            ::CoUninitialize();
        }).detach();
    }

    void ShowSavePanel(const SavePanelOptions& options, SavePanelCallback callback) override {
        // An armed answer (AnswerNextSavePanel): the panel's Save, without the
        // panel. Delivered like a real dialog's result, on a later main-thread
        // drain.
        if (!g_nextSaveAnswer.empty()) {
            std::string answer = std::move(g_nextSaveAnswer);
            g_nextSaveAnswer.clear();
            if (::GetTickCount64() - g_nextSaveAnswerAt < kSaveAnswerLapseMs) {
                if (callback) MainThreadQueue::Post([callback, answer]() { callback(answer); });
                return;
            }
        }
        // Test mode and headless: no modal save picker; return the cancelled (empty) path.
        if (g_testConfig.testMode || HeadlessApp()) {
            fprintf(stderr, "[%s] suppressed Save panel (no modal)\n", HeadlessApp() ? "headless" : "test-mode");
            if (HeadlessApp()) NoteSuppressedDialog(options.title.empty() ? "Save" : options.title, "Cancel");
            if (callback) MainThreadQueue::Post([callback]() { callback(""); });
            return;
        }
        SavePanelOptions opts = options;
        SavePanelCallback cb = std::move(callback);

        // Owner captured on the calling thread; callback marshalled via
        // MainThreadQueue. See ShowAlert for the rationale. (#287 item 14)
        HWND owner = OwnerWindow(opts.parentWindow);

        std::thread([opts = std::move(opts), cb = std::move(cb), owner]() {
            ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

            std::string resultPath;
            ComPtr<IFileSaveDialog> dialog;
            HRESULT hr = ::CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER,
                                            IID_PPV_ARGS(&dialog));
            if (FAILED(hr)) {
                if (cb) {
                    MainThreadQueue::Post([cb, resultPath]() { cb(resultPath); });
                }
                ::CoUninitialize();
                return;
            }

            DWORD flags = 0;
            dialog->GetOptions(&flags);
            flags |= FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT;
            dialog->SetOptions(flags);

            std::wstring titleWide = os::Utf8ToWide(opts.title);
            if (!titleWide.empty()) dialog->SetTitle(titleWide.c_str());

            std::wstring nameWide = os::Utf8ToWide(opts.defaultFileName);
            if (!nameWide.empty()) dialog->SetFileName(nameWide.c_str());

            // The folder to open in, as the open dialog's.
            if (!opts.defaultPath.empty()) {
                std::wstring dirWide = os::Utf8ToWide(opts.defaultPath);
                ComPtr<IShellItem> dirItem;
                if (SUCCEEDED(::SHCreateItemFromParsingName(dirWide.c_str(), nullptr, IID_PPV_ARGS(&dirItem)))) {
                    dialog->SetFolder(dirItem.Get());
                }
            }

            std::vector<std::wstring> extStorage;
            std::vector<COMDLG_FILTERSPEC> filters;
            std::wstring extPattern;
            if (!opts.allowedExtensions.empty()) {
                for (const auto& ext : opts.allowedExtensions) {
                    if (!extPattern.empty()) extPattern += L";";
                    extPattern += L"*.";
                    extPattern += os::Utf8ToWide(ext);
                }
                extStorage.push_back(L"Allowed");
                extStorage.push_back(extPattern);
                filters.push_back({extStorage[0].c_str(), extStorage[1].c_str()});
                dialog->SetFileTypes(static_cast<UINT>(filters.size()), filters.data());
                dialog->SetFileTypeIndex(1);

                // First extension is the default suffix the dialog appends when
                // the user types a bare name.
                std::wstring defaultExt = os::Utf8ToWide(opts.allowedExtensions[0]);
                dialog->SetDefaultExtension(defaultExt.c_str());
            }

            hr = dialog->Show(owner);
            if (SUCCEEDED(hr)) {
                ComPtr<IShellItem> item;
                if (SUCCEEDED(dialog->GetResult(&item))) {
                    PWSTR pathW = nullptr;
                    if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &pathW))) {
                        resultPath = os::WideToUtf8(pathW);
                        ::CoTaskMemFree(pathW);
                    }
                }
            }

            if (cb) {
                MainThreadQueue::Post([cb, resultPath = std::move(resultPath)]() { cb(resultPath); });
            }
            ::CoUninitialize();
        }).detach();
    }

    void ShowEyedropper(EyedropperCallback callback) override {
        if ((g_testConfig.testMode && !EyedropperProbeArmed()) || HeadlessApp()) {
            // The overlay would cover the desktop of whoever runs the suite
            // (or of the person beside a headless app).
            fprintf(stderr, "[%s] suppressed Eyedropper (no modal)\n", HeadlessApp() ? "headless" : "test-mode");
            if (callback) MainThreadQueue::Post([callback]() { callback(""); });
            return;
        }
        StartEyedropper([callback](const std::string& hex) {
            if (callback) callback(hex);
        });
    }

    // Only the eyedropper: alerts are MessageBoxW on a worker thread, with no
    // native object whose lifetime the probe could watch.
    PresentProbeState PresentProbeForTests(const std::string& op) override {
        const EyedropperProbeState e = EyedropperProbe(op);
        PresentProbeState s;
        s.supported = true;
        s.alerts = false;
        s.presented = e.presented;
        s.alive = e.alive;
        return s;
    }

    void OpenUrl(const std::string& url) override {
        std::wstring wide = os::Utf8ToWide(url);
        ::ShellExecuteW(nullptr, L"open", wide.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    }

    std::string VideosFolder() override {
        // A profile the process was given (%USERPROFILE%, as the golden
        // path's sandbox sets it) holds its Videos too, as it holds the
        // settings and recents (WindowsFileSystem::HomeDir): the known folder
        // is the account's whatever %USERPROFILE% says.
        if (const std::string given = GivenProfile(); !given.empty()) return given + "\\Videos";
        PWSTR path = nullptr;
        std::string out;
        if (SUCCEEDED(::SHGetKnownFolderPath(FOLDERID_Videos, 0, nullptr, &path)) && path) out = os::WideToUtf8(path);
        if (path) ::CoTaskMemFree(path);
        return out;
    }

    /** %USERPROFILE% when it is not the account's own profile, else "". */
    static std::string GivenProfile() {
        const wchar_t* env = ::_wgetenv(L"USERPROFILE");
        if (!env || !*env) return {};
        std::wstring given = env;
        while (given.size() > 3 && (given.back() == L'\\' || given.back() == L'/')) given.pop_back();
        PWSTR profile = nullptr;
        bool own = false;
        if (SUCCEEDED(::SHGetKnownFolderPath(FOLDERID_Profile, 0, nullptr, &profile)) && profile) {
            own = ::_wcsicmp(given.c_str(), profile) == 0;
        }
        if (profile) ::CoTaskMemFree(profile);
        return own ? std::string() : os::WideToUtf8(given);
    }

    bool RevealInFileManager(const std::string& path) override {
        const std::wstring wide = os::Utf8ToWide(path);
        if (::GetFileAttributesW(wide.c_str()) == INVALID_FILE_ATTRIBUTES) return false;
        // The shell's own COM, on this (the UI) thread.
        const HRESULT init = ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        PIDLIST_ABSOLUTE pidl = nullptr;
        bool ok = SUCCEEDED(::SHParseDisplayName(wide.c_str(), nullptr, &pidl, 0, nullptr)) && pidl;
        if (ok) ok = SUCCEEDED(::SHOpenFolderAndSelectItems(pidl, 0, nullptr, 0));
        if (pidl) ::CoTaskMemFree(pidl);
        if (SUCCEEDED(init)) ::CoUninitialize();
        return ok;
    }

    bool MoveToTrash(const std::string& path, std::string& error) override {
        const std::wstring wide = os::Utf8ToWide(path);
        const HRESULT init = ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        bool ok = false;
        {
            Microsoft::WRL::ComPtr<IFileOperation> op;
            Microsoft::WRL::ComPtr<IShellItem> item;
            HRESULT hr = ::CoCreateInstance(CLSID_FileOperation, nullptr, CLSCTX_ALL, IID_PPV_ARGS(&op));
            // FOF_ALLOWUNDO sends it to the Recycle Bin, not away.
            if (SUCCEEDED(hr)) hr = op->SetOperationFlags(FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI | FOFX_EARLYFAILURE);
            if (SUCCEEDED(hr)) hr = ::SHCreateItemFromParsingName(wide.c_str(), nullptr, IID_PPV_ARGS(&item));
            if (SUCCEEDED(hr)) hr = op->DeleteItem(item.Get(), nullptr);
            if (SUCCEEDED(hr)) hr = op->PerformOperations();
            BOOL aborted = FALSE;
            if (SUCCEEDED(hr)) op->GetAnyOperationsAborted(&aborted);
            ok = SUCCEEDED(hr) && !aborted;
            if (!ok) error = ::GetFileAttributesW(wide.c_str()) == INVALID_FILE_ATTRIBUTES ? "it is not there" : "the Recycle Bin refused it";
        }
        if (SUCCEEDED(init)) ::CoUninitialize();
        return ok;
    }
};

} // namespace

std::unique_ptr<DialogProvider> MakeWindowsDialogProvider() {
    return std::make_unique<WindowsDialogProvider>();
}

void AnswerNextSavePanel(const std::string& path) {
    g_nextSaveAnswer = path;
    g_nextSaveAnswerAt = ::GetTickCount64();
}

} // namespace magerie
