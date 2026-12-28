#pragma once

// Settings — native key/value persistence for app preferences.
//
// The schema (theme, keybindings, brush favorites, recent docs, cache
// caps, autosave config, MCP port, auth tokens, etc.) lives in the
// TypeScript `AppSettings` interface (`js/src/settings/types.ts`).
// Native treats every value as an opaque JSON-encoded string —
// mirroring how `Session` carries `viewportJson`. This keeps the
// schema-of-truth in one place and lets us add new fields without
// recompiling C++.
//
// The native side owns:
//   - the on-disk `~/.magerie/settings.json` blob
//   - the in-memory key/value map (one source of truth across
//     subsystems)
//   - the change-notification fanout (one callback per Settings
//     instance, fires after every mutation with the set of changed keys)
//
// Persistence is synchronous on every mutation by default. Debouncing
// for high-frequency callers (slider drags) lives in the JS shim —
// the same place that has the React batching context. Native exposes
// `Flush()` for callers who need fire-and-forget durability without
// waiting for the shim's debounce timer (auth-token writes etc.).
//
// Ownership: App owns a single `Settings` instance; JS receives an
// opaque handle and never owns the underlying object. Tests can
// construct additional instances pointing at scratch paths.

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

class Settings {
public:
    // Construct with an explicit file path. Production uses
    // `~/.magerie/settings.json`; tests pass a scratch path so they
    // don't clobber the user's real settings.
    static std::unique_ptr<Settings> Create(const std::string& filePath);
    ~Settings();
    Settings(const Settings&) = delete;
    Settings& operator=(const Settings&) = delete;

    const std::string& FilePath() const;

    // Persistence
    // Read the on-disk file into the in-memory map. Idempotent.
    // Missing file → empty map (defaults filled in by the JS shim).
    // Malformed JSON → empty map (caller treats as "no settings").
    // Returns true if a file was successfully parsed; false if the
    // file was missing or invalid.
    bool Load();

    // Force a synchronous write of the in-memory map to disk. Used
    // for { immediate: true } flushes. The JS shim debounces normal
    // writes; this bypasses that for callers who need durability.
    bool Save() const;

    // Read
    // Returns the JSON-encoded value for `key`, or std::nullopt if
    // the key isn't set. The JS shim parses and provides defaults.
    std::optional<std::string> Get(const std::string& key) const;
    bool                       Has(const std::string& key) const;

    // Snapshot of every entry. The shim uses this for the initial
    // `getAll()` read on SettingsProvider mount.
    std::unordered_map<std::string, std::string> GetAll() const;

    // Mutate
    // Store `value` (a JSON-encoded string) under `key`. Fires
    // OnChange with `[key]`. Does NOT auto-save — callers chain
    // `Save()` explicitly so multi-set callers (Replace, SetMany)
    // can coalesce. The binding layer's `set()` follows up with a
    // Save automatically.
    void Set(const std::string& key, const std::string& jsonValue);

    // Store many at once. Fires ONE OnChange with the deduped key
    // set; saves once. Used by the shim's batched-update path.
    void SetMany(const std::vector<std::pair<std::string, std::string>>& entries);

    // Remove a key. Fires OnChange if the key was present. No-op
    // otherwise (still no save).
    void Remove(const std::string& key);

    // Replace the entire map. Used by the JS shim's `reset()` path
    // (defaults rebuilt JS-side, pushed into native). Fires OnChange
    // with the union of old and new keys.
    void Replace(const std::unordered_map<std::string, std::string>& entries);

    // Synchronous "write everything we have right now" helper. Logs
    // and ignores FS errors — settings are non-critical, the user
    // can re-do the change. The bool return matches `Save()`.
    bool Flush() const;

    // Subscription
    using OnChangeCallback = std::function<void(const std::vector<std::string>& changedKeys)>;

    // Change listeners, one per owner: each window's App subscribes its
    // own (#748 follow-up; a single slot meant the newest window's hook
    // replaced every other's). Process-wide, not per instance, so a swap
    // of the singleton (SetSettings, tests) keeps them. `owner` is held
    // weakly: a listener whose owner is gone is skipped and dropped, so an
    // owner that dies without RemoveOnChange is harmless. Adding for an
    // owner that has a listener replaces it. Events fire synchronously on
    // the calling thread, outside the store's lock (settings IO is main-
    // thread today, no worker thread involved).
    static void AddOnChange(const std::shared_ptr<void>& owner, OnChangeCallback callback);
    static void RemoveOnChange(const std::shared_ptr<void>& owner);

private:
    Settings(const std::string& filePath);
    static void NotifyListeners(const std::vector<std::string>& changedKeys);
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

// Singleton accessor. Resolves the production settings path
// (`~/.magerie/settings.json`) lazily on first call and creates the
// instance. Subsequent calls return the same pointer. Returns
// nullptr when `magerie::GetFileSystem()` has no home dir resolved
// (test environments without an FS — the binding layer no-ops).
Settings* GetSettings();

// For tests: replace the singleton. The supplied instance is owned
// by the global. Pass nullptr to wipe.
void SetSettings(std::unique_ptr<Settings> instance);

}  // namespace magerie
