#pragma once

// SessionManager: native lifecycle, autosave, crash recovery (#145),
// reached from JS as `magerie.session` through js/src/document/session.ts.
//
// Native owns the session lifecycle (lock file, session state file,
// backup directory, autosave timer, retention sweep). JS owns the
// `BackupData` content: the document manifest + viewport, handed to
// native as opaque JSON bytes it never inspects.
//
// Why native: the autosave timer survives QuickJS event-loop idleness
// (no 30s wakeups when nothing is happening), session/lock/backup IO
// is consolidated with the rest of the native filesystem work, and
// the crash check runs before any document is open.
//
// Threading: public methods are main-thread. The autosave driver
// runs on a dedicated worker thread that sleeps `interval` ms and
// posts a "needs backup" task to the main-thread `TaskQueue`. The
// main-thread handler invokes the JS backup callback (SafeJSCall)
// for each dirty document, then writes the backup file natively.
// Worker never calls JS or touches FS directly.
//
// Ownership: `SessionManagerRegistry` (owned by App) holds the
// `std::unique_ptr<SessionManager>`. JS receives an opaque handle id
// and never owns the underlying object directly. Production has a
// single `root` instance; multiple instances are reserved for tests.
//
// Instances (#734): every running Magerie (a dev build next to the real
// one, a second Windows launch) owns its own dir under the session root and holds
// an OS lock on it for its life. Crash recovery offers only the dirs whose
// lock it can take, so one instance never reads, overwrites or deletes
// another's session. Two managers in one process behave the same way (the
// lock belongs to the open file), which is how the tests stand in for two
// instances.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace magerie {

class SessionManagerImpl;
class TaskQueue;

using SessionManagerId = std::string;
using SessionDocId     = std::string;

// Schema version of the on-disk session.json. Bumping this is a
// breaking change for crash recovery — the JS impl wrote "1.0.0" so
// the native impl reads/writes the same string for backward compat.
constexpr const char* kSessionStateVersion = "1.0.0";
// SessionState::kind of a headless Magerie's session (#1254).
constexpr const char* kHeadlessSessionKind = "headless";

// One tracked document. Mirrors `SessionDocument` in
// `js/src/document/session.ts`. The `viewport` field is opaque JSON
// (the JS `ViewportState` shape) — native does not interpret it.
struct SessionDocument {
    SessionDocId id;
    // Original on-disk path; empty for unsaved-new documents.
    std::string  filePath;
    // Most recent backup file path; empty when never backed up.
    std::string  backupPath;
    // ISO8601 timestamp of last backup; empty when never backed up.
    std::string  lastBackupAt;
    // Display name (from document.meta.name) for the recovery UI.
    std::string  name;
    // True when the document has unsaved edits — gates whether the
    // autosave tick targets this doc.
    bool         isDirty = false;
    // Opaque JSON string carrying the `ViewportState` shape from JS.
    // Native treats it as a byte payload; round-tripped verbatim.
    std::string  viewportJson;
};

// On-disk session state; what gets written to `session.json`.
struct SessionState {
    std::string                  version;          // kSessionStateVersion
    std::string                  startedAt;        // ISO8601
    std::string                  lastUpdatedAt;    // ISO8601
    // kHeadlessSessionKind for a headless Magerie (an agent's, `magerie
    // start`); empty for a person's window. Absent in older files.
    std::string                  kind;
    std::vector<SessionDocument> documents;
};

// Returned by `CheckForCrash`. When `crashed == true`, the JS
// recovery dialog walks `recoverableDocuments` and offers each one.
struct CrashCheckResult {
    bool                         crashed = false;
    std::optional<SessionState>  previousSession;
    std::vector<SessionDocument> recoverableDocuments;  // subset with backup file present
    int                          othersToRecover = 0;   // crashed windows left for another window (#955)
    int                          stillLocked = 0;       // with none offered: crashed sessions whose lock the OS has not freed yet, so check again (#1525)
};

// Options for `Create`. Mirrors `SessionManagerOptions` in JS minus
// the `fs` field (the native FileSystem singleton is borrowed).
struct SessionManagerOptions {
    // Autosave interval in ms. 0 disables the autosave timer (the
    // session still tracks state and writes session.json on every
    // mutation; only the periodic backup writeback is suppressed).
    uint32_t autoSaveIntervalMs   = 30000;
    // Hard cap on backup files retained per document. Older backups
    // are pruned after each successful autosave.
    uint32_t maxBackupsPerDocument = 5;
    // The session root holding every instance's dir (#734). Empty (the
    // default): AppData::SessionRoot, shared by every Magerie of the user.
    // Tests pass a private root so they never scan or wipe the real one.
    std::string rootDir;
    // A root whose dead sessions are offered too, from before #956
    // (AppData::OldSessionRoot when rootDir is empty).
    std::string oldRootDir;
    // This instance is a headless Magerie (#1254). Its session says so, and
    // its crash check offers only crashed headless sessions: a person's
    // unsaved work is never restored into, or discarded by, a board an
    // agent drives. A window's check offers every crashed session.
    bool headless = false;
};

// Why a backup was written — surfaced on `BackupComplete`.
enum class BackupTrigger : uint8_t {
    AutoSave,        // periodic timer tick
    ForcedBackup,    // explicit `RequestBackup` call (JS Cmd+S equivalent or pre-quit)
    PreShutdown,     // `Stop()` flushed a final backup
};

// Why a backup attempt failed — surfaced on `BackupFailed`.
enum class BackupFailureReason : uint8_t {
    CallbackReturnedNull,    // JS callback declined (e.g. document not loaded)
    DocumentNotTracked,      // requested doc id is not registered
    FileWriteError,          // FS write failed (disk full, permission, etc.)
    SerializationError,      // payload from JS was not valid JSON
};

// Event payloads fired by `OnChange`. One callback per handle —
// consumers dispatch on `kind`. Mirrors the ActionLog event shape.
enum class SessionEventKind : uint8_t {
    SessionStarted,         // `Start()` completed (lock file written)
    SessionEnded,           // `Stop()` completed (lock file removed)
    DocumentTracked,        // `RegisterDocument` added a new entry
    DocumentUntracked,      // `UnregisterDocument` removed an entry
    DocumentStateChanged,   // dirty/path/name/viewport mutation via `UpdateDocumentState`
    BackupStarted,          // about to write a backup file
    BackupComplete,         // backup file written; `backupPath` populated
    BackupFailed,           // write failed; `failureReason` populated
    CrashDetected,          // emitted once after `CheckForCrash` if crashed
};

struct SessionEvent {
    SessionEventKind kind = SessionEventKind::SessionStarted;
    SessionDocId     docId;            // empty for SessionStarted/Ended/CrashDetected
    std::string      backupPath;       // BackupComplete only
    std::optional<BackupTrigger>       backupTrigger;     // Backup* events
    std::optional<BackupFailureReason> failureReason;     // BackupFailed only
    std::optional<CrashCheckResult>    crashCheckResult;  // CrashDetected only
};

// JS-supplied callback that builds the backup payload for a dirty
// document. Returns the serialized `BackupData` JSON (the JS
// `BackupData` interface contains `document`, `viewport`,
// `backedUpAt`). Empty string means "skip this document this tick".
//
// Caller-side contract: the native side calls this from the main
// thread (never from the timer thread) via SafeJSCall. The JS side
// must therefore not block — return what it has cached, and rely on
// the `isDirty` flag to gate which docs get queried.
//
// `backupStem` is this backup's path without an extension
// (`<backupsDir>/<docId>-<ms>`), chosen once, before the call: the
// manifest is written to `<stem>.json`, and a sidecar archive the callback
// bakes goes to `<stem>.mage`, so rotation deletes the two together
// (#769: the JS bake named its archive from its own clock, the json was
// named after it, and no archive was ever rotated out).
using BackupDataCallback = std::function<std::string(const SessionDocId&, const std::string& backupStem)>;

// Public class. One per `SessionManagerId`; in production there is a
// single `root` manager (matching the singleton JS SessionManager).
class SessionManager {
public:
    // FS access goes through the global `magerie::GetFileSystem()`
    // singleton — no per-instance handle. `taskQueue` is borrowed by
    // the autosave driver in S2; pass nullptr until S2 lands and the
    // session will skip the periodic backup tick (RequestBackup still
    // works synchronously).
    static std::unique_ptr<SessionManager> Create(
        const SessionManagerId& id,
        const SessionManagerOptions& options,
        TaskQueue* taskQueue);
    ~SessionManager();
    SessionManager(const SessionManager&) = delete;
    SessionManager& operator=(const SessionManager&) = delete;

    const SessionManagerId& Id() const;

    // Initialization
    // Make this instance's own dir, <root>/instances/<id>, and take the OS
    // lock on its session.lock for the instance's life (#734). Idempotent.
    // Must run before any other operation. False when the dir cannot be
    // made or locked.
    bool Initialize();

    std::string GetSessionDir() const;
    std::string GetBackupsDir() const;
    // Where this instance keeps its untitled documents' .mage drafts
    // (js/src/document/draft.ts). Inside the instance dir, so a draft lives
    // exactly as long as its session: a clean exit removes it with the dir,
    // and after a crash it stays until the recovery prompt is resolved.
    std::string GetDraftsDir() const;

    // Crash detection
    // Offer the sessions of instances that are gone (#734): instance dirs
    // whose lock this call can take (the OS drops a lock however its
    // process ends), plus the pre-#734 flat layout under its old rule. A
    // live instance's session is never offered. One window restores one
    // crashed window's work (#955): this claims the most recently updated
    // dead session with something to restore, plus every dead one with
    // nothing to restore, and counts the rest in `othersToRecover` for
    // another window to claim. Claimed dirs keep their lock until
    // ClearCrashState or this manager's destruction, so two instances are
    // never offered the same session. A dead dir with no readable
    // session.json (never started) is removed.
    CrashCheckResult CheckForCrash();

    // Read a backup file as opaque JSON bytes. JS parses to
    // `BackupData`. Returns empty string on read failure or invalid
    // path. Used by the recovery UI.
    std::string ReadBackup(const std::string& backupPath);

    // Remove the crashed sessions CheckForCrash claimed: their dirs, with
    // session.json, lock and backups (the flat layout: its lock,
    // session.json and backups). Called after the recovery UI's Recover or
    // Discard. Never touches a live instance, this one included (#734), or
    // a crashed one left for another window (#955).
    void ClearCrashState();

    // After a Restore (#954): ClearCrashState once every dirty document has a
    // backup of this session's with its archive (a manifest-only one has no
    // paint), or once no document is dirty (saved), so a crash before then
    // still offers the crashed session. Call after Start.
    void ClearCrashStateOnBackup();

    // Session lifecycle
    // Init `SessionState`, persist session.json, start the autosave
    // worker thread. Remakes this instance's dir if a Stop removed it. No-op
    // if already running.
    bool Start();

    // Stop the worker thread, flush a final autosave (PreShutdown
    // trigger), then remove this instance's dir, lock and backups included:
    // a clean exit leaves nothing to recover (#734). Destroying a running
    // manager without Stop leaves the dir behind with its lock released,
    // which is what a crash looks like to the next instance.
    bool Stop();

    bool IsRunning() const;
    SessionState GetSessionState() const;

    // Document tracking
    // Register a JS-supplied callback that produces backup payloads.
    // Replaces any prior callback. Must be called before `Start` (or
    // immediately after) so the first autosave tick has a callback
    // to invoke. Pass an empty std::function to clear.
    void SetBackupCallback(BackupDataCallback callback);

    // Insert (or replace) a tracked document. The full SessionDocument
    // is JS-supplied so the binding layer doesn't need per-field
    // setters; native preserves `backupPath`/`lastBackupAt` from any
    // existing entry with the same id (matches JS impl).
    void RegisterDocument(const SessionDocument& doc);

    // Mutate a subset of fields. Empty string / nullopt means "leave
    // alone". Splits `RegisterDocument`'s update-existing path into a
    // dedicated call so the binding layer's signatures stay terse.
    struct DocumentUpdate {
        std::optional<std::string> filePath;
        std::optional<std::string> name;
        std::optional<bool>        isDirty;
        std::optional<std::string> viewportJson;
    };
    void UpdateDocumentState(const SessionDocId& id, const DocumentUpdate& update);

    // Remove a document. Deletes its backup file if present.
    void UnregisterDocument(const SessionDocId& id);

    std::vector<SessionDocument> GetTrackedDocuments() const;
    const SessionDocument* GetDocument(const SessionDocId& id) const;

    // Backups
    // Force an immediate backup of one document. Bypasses the timer
    // and the dirty-flag check. Used for Cmd+S parity (JS calls this
    // on explicit save) and pre-quit flush.
    bool RequestBackup(const SessionDocId& id, BackupTrigger trigger = BackupTrigger::ForcedBackup);

    // Test hooks
    // Run one autosave tick synchronously on the calling thread,
    // bypassing the worker. Exposed via `magerie.session._triggerAutoSaveTickForTests()`
    // so JS tests can verify the tick semantics without sleeping the
    // configured interval. NOT a production API.
    void TriggerAutoSaveTickForTests();
    // Stamp every backup name with `ms` instead of the clock (0 = the
    // clock again), so a test can put two backups in one millisecond on
    // every platform (#779). Exposed via `_pinBackupClockForTests(ms)`.
    // NOT a production API.
    void PinBackupClockForTests(int64_t ms);
    // Called each time this manager lets go of a session's lock while it
    // removes that session: its own in Stop, each claimed one in
    // ClearCrashState. That is where a launching instance's crash scan can
    // land, so a test runs one there (#865). Empty = none. Exposed via
    // `_onLockReleasedForTests(cb)`. NOT a production API.
    void SetLockReleasedHookForTests(std::function<void()> hook);

    // Subscription
    using OnChangeCallback = std::function<void(const SessionEvent&)>;
    // Pass an empty callback (default-constructed std::function) to
    // clear. Events fire synchronously on the main thread (never on
    // the timer thread — events are posted via TaskQueue).
    void SetOnChange(OnChangeCallback callback);

private:
    SessionManager(const SessionManagerId& id,
                   const SessionManagerOptions& options,
                   TaskQueue* taskQueue);
    std::unique_ptr<SessionManagerImpl> _impl;
};

// Registry — App-owned, manages multiple SessionManager lifetimes.
// In production there is one (`root`); reserved for tests and future
// multi-document scoping. Mirrors `ActionLogRegistry` shape.
class SessionManagerRegistry {
public:
    SessionManagerRegistry();
    ~SessionManagerRegistry();
    SessionManagerRegistry(const SessionManagerRegistry&) = delete;
    SessionManagerRegistry& operator=(const SessionManagerRegistry&) = delete;

    SessionManager* Create(const SessionManagerOptions& options,
                           TaskQueue* taskQueue);
    SessionManager* Register(std::unique_ptr<SessionManager> mgr);
    SessionManager* Get(const SessionManagerId& id);
    const SessionManager* Get(const SessionManagerId& id) const;
    bool Release(const SessionManagerId& id);
    void ForEach(const std::function<void(SessionManager&)>& fn);
    size_t Size() const;

private:
    struct Impl;
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
