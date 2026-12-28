#include "platform/windows/WindowsCommandPath.h"

#include "os/CommandPath.h"
#include "os/WinString.h"

#include <windows.h>

#include <filesystem>
#include <optional>
#include <vector>

namespace magerie::windows {
namespace {

// The user environment's key. MAGERIE_USER_PATH_KEY names another HKCU key
// in its place, so a test writes a key of its own and never the person's
// PATH; it only ever redirects this one write.
std::wstring EnvironmentKey() {
    if (const wchar_t* k = ::_wgetenv(L"MAGERIE_USER_PATH_KEY"); k && *k) return k;
    return L"Environment";
}

bool ReadUserPath(HKEY key, std::wstring& value, DWORD& type) {
    DWORD size = 0;
    LONG r = ::RegQueryValueExW(key, L"Path", nullptr, &type, nullptr, &size);
    if (r == ERROR_FILE_NOT_FOUND) { value.clear(); type = REG_EXPAND_SZ; return true; }
    if (r != ERROR_SUCCESS || (type != REG_SZ && type != REG_EXPAND_SZ)) return false;
    std::vector<wchar_t> buf(size / sizeof(wchar_t) + 1, L'\0');
    r = ::RegQueryValueExW(key, L"Path", nullptr, &type, reinterpret_cast<BYTE*>(buf.data()), &size);
    if (r != ERROR_SUCCESS) return false;
    value.assign(buf.data());
    return true;
}

bool WriteUserPath(HKEY key, const std::wstring& value, DWORD type) {
    const DWORD bytes = static_cast<DWORD>((value.size() + 1) * sizeof(wchar_t));
    return ::RegSetValueExW(key, L"Path", 0, type, reinterpret_cast<const BYTE*>(value.c_str()), bytes) == ERROR_SUCCESS;
}

void BroadcastEnvironmentChange() {
    // Explorer re-reads the user environment, so a terminal opened from it
    // next has the folder. A shell already open keeps its own PATH.
    DWORD_PTR result = 0;
    ::SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, reinterpret_cast<LPARAM>(L"Environment"),
        SMTO_ABORTIFHUNG, 2000, &result);
}

// Where an install records the PATH entry it appended, so an uninstall takes
// away only that (Codex review medium 8), and where the first launch's offer
// is marked: under Magerie's own HKCU key, or, when MAGERIE_USER_PATH_KEY
// redirects the PATH, beside the test's key.
std::wstring RecordKey() {
    if (const wchar_t* k = ::_wgetenv(L"MAGERIE_USER_PATH_KEY"); k && *k) return std::wstring(k) + L"-record";
    return L"Software\\DragonGround\\Magerie";
}
constexpr wchar_t kRecordValue[] = L"CommandPathEntry";

std::string ReadRecord() {
    HKEY key = nullptr;
    if (::RegOpenKeyExW(HKEY_CURRENT_USER, RecordKey().c_str(), 0, KEY_READ, &key) != ERROR_SUCCESS) return "";
    DWORD type = 0, size = 0;
    std::string out;
    if (::RegQueryValueExW(key, kRecordValue, nullptr, &type, nullptr, &size) == ERROR_SUCCESS && type == REG_SZ && size > 0) {
        std::vector<wchar_t> buf(size / sizeof(wchar_t) + 1, L'\0');
        if (::RegQueryValueExW(key, kRecordValue, nullptr, &type, reinterpret_cast<BYTE*>(buf.data()), &size) == ERROR_SUCCESS) {
            out = os::WideToUtf8(buf.data());
        }
    }
    ::RegCloseKey(key);
    return out;
}

void WriteRecord(const std::wstring& entry) {
    HKEY key = nullptr;
    if (::RegCreateKeyExW(HKEY_CURRENT_USER, RecordKey().c_str(), 0, nullptr, 0, KEY_WRITE, nullptr, &key, nullptr) != ERROR_SUCCESS) return;
    if (entry.empty()) {
        ::RegDeleteValueW(key, kRecordValue);
    } else {
        const DWORD bytes = static_cast<DWORD>((entry.size() + 1) * sizeof(wchar_t));
        ::RegSetValueExW(key, kRecordValue, 0, REG_SZ, reinterpret_cast<const BYTE*>(entry.c_str()), bytes);
    }
    ::RegCloseKey(key);
}

os::CommandPathProbe Probe() {
    os::CommandPathProbe probe;
    probe.expand = [](const std::string& entry) {
        const std::wstring w = os::Utf8ToWide(entry);
        const DWORD n = ::ExpandEnvironmentStringsW(w.c_str(), nullptr, 0);
        if (n == 0) return entry;
        std::wstring out(n, L'\0');
        ::ExpandEnvironmentStringsW(w.c_str(), out.data(), n);
        out.resize(n - 1);
        return os::WideToUtf8(out);
    };
    probe.holdsCommand = [](const std::string& folder) {
        std::error_code ec;
        return std::filesystem::is_regular_file(std::filesystem::path(os::Utf8ToWide(folder)) / L"magerie.cmd", ec);
    };
    return probe;
}

// The registry behind the planner (os/CommandPath.h): HKCU\\Environment's
// Path (or MAGERIE_USER_PATH_KEY's), and Magerie's record beside it.
os::UserPathStore RegistryStore() {
    os::UserPathStore store;
    store.readPath = []() -> std::optional<std::string> {
        HKEY key = nullptr;
        if (::RegCreateKeyExW(HKEY_CURRENT_USER, EnvironmentKey().c_str(), 0, nullptr, 0, KEY_READ, nullptr, &key, nullptr) != ERROR_SUCCESS) return std::nullopt;
        std::wstring value;
        DWORD type = REG_EXPAND_SZ;
        const bool ok = ReadUserPath(key, value, type);
        ::RegCloseKey(key);
        if (!ok) return std::nullopt;
        return os::WideToUtf8(value);
    };
    store.writePath = [](const std::string& next) {
        HKEY key = nullptr;
        if (::RegCreateKeyExW(HKEY_CURRENT_USER, EnvironmentKey().c_str(), 0, nullptr, 0, KEY_READ | KEY_WRITE, nullptr, &key, nullptr) != ERROR_SUCCESS) return false;
        // Keep the value's type: REG_EXPAND_SZ holds %VARS%.
        std::wstring was;
        DWORD type = REG_EXPAND_SZ;
        bool ok = ReadUserPath(key, was, type);
        if (ok) ok = WriteUserPath(key, os::Utf8ToWide(next), type);
        ::RegCloseKey(key);
        return ok;
    };
    store.readRecord = [] { return ReadRecord(); };
    store.writeRecord = [](const std::string& entry) { WriteRecord(os::Utf8ToWide(entry)); };
    return store;
}

} // namespace

std::wstring CommandDirOfThisApp() {
    std::wstring exe(MAX_PATH, L'\0');
    while (true) {
        const DWORD n = ::GetModuleFileNameW(nullptr, exe.data(), static_cast<DWORD>(exe.size()));
        if (n == 0) return L"";
        if (n < exe.size()) { exe.resize(n); break; }
        exe.resize(exe.size() * 2);
    }
    return (std::filesystem::path(exe).parent_path() / L"Resources" / L"bin").wstring();
}

bool AddCommandDirToUserPath(const std::wstring& dir) {
    if (dir.empty()) return false;
    bool changed = false;
    const bool ok = os::AddCommandDirToPath(RegistryStore(), os::WideToUtf8(dir), Probe(), &changed);
    if (changed) BroadcastEnvironmentChange();
    return ok;
}

bool RemoveCommandDirFromUserPath(const std::wstring& dir) {
    if (dir.empty()) return false;
    bool changed = false;
    const bool ok = os::RemoveCommandDirFromPath(RegistryStore(), os::WideToUtf8(dir), Probe(), &changed);
    if (changed) BroadcastEnvironmentChange();
    return ok;
}

void OfferCommandPathOnce() {
    HKEY key = nullptr;
    // Beside the record: under a test's or harness's MAGERIE_USER_PATH_KEY
    // the marker is redirected with the PATH (Codex re-review medium 10).
    if (::RegCreateKeyExW(HKEY_CURRENT_USER, RecordKey().c_str(), 0, nullptr, 0, KEY_READ | KEY_WRITE, nullptr, &key, nullptr) != ERROR_SUCCESS) return;
    DWORD offered = 0, size = sizeof(offered), type = 0;
    const bool seen = ::RegQueryValueExW(key, L"CommandPathOffered", nullptr, &type, reinterpret_cast<BYTE*>(&offered), &size) == ERROR_SUCCESS && offered;
    if (!seen && AddCommandDirToUserPath(CommandDirOfThisApp())) {
        offered = 1;
        ::RegSetValueExW(key, L"CommandPathOffered", 0, REG_DWORD, reinterpret_cast<const BYTE*>(&offered), sizeof(offered));
    }
    ::RegCloseKey(key);
}

} // namespace magerie::windows
