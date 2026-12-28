#include "session/Session.h"
#include "os/Process.h"

#include "async/TaskQueue.h"
#include "fs/FileSystem.h"
#include "runtime/AppDataDir.h"
#include "runtime/CrashKillPoint.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <iomanip>
#include <mutex>
#include <sstream>
#include <thread>
#include <unordered_map>


namespace magerie {

namespace {

// Layout (#734): <root>/instances/<id>/{session.lock, session.json, backups/,
// drafts/} per running instance, <root> = AppData::SessionRoot by default
// (runtime/AppDataDir.h). Dead sessions at the pre-#956 root under the temp dir
// are offered too, and the pre-#734 flat layout (<root>/session.lock,
// session.json, backups/) is read as one old instance.
constexpr const char* kInstancesDirName = "instances";
constexpr const char* kBackupsDirName   = "backups";
constexpr const char* kDraftsDirName    = "drafts";
constexpr const char* kSessionFile      = "session.json";
constexpr const char* kLockFile         = "session.lock";
constexpr const char* kClaimFile        = "claimed";   // the pid of the instance whose prompt offers this dir

// Path helpers

std::string Join2(const std::string& a, const std::string& b) {
    return GetFileSystem().Join({a, b});
}

bool FsExists(const std::string& path) {
    return GetFileSystem().Exists(path);
}

bool FsDelete(const std::string& path) {
    auto r = GetFileSystem().Delete(path);
    return std::holds_alternative<FSVoid>(r);
}

// Every session write (session.json, each backup's .json) is atomic: a temp
// file, flushed, renamed over the destination. Recovery reads session.json to
// find anything at all, and a plain write truncates first, so a kill mid-write
// left an instance that recovers nothing; a backup's name is per millisecond,
// so a second backup in the same one truncated the file doc.backupPath named.
// Pinned by js/tests/session-atomic-writes.test.tsx.
bool FsWrite(const std::string& path, const std::string& content) {
    auto r = GetFileSystem().WriteFileAtomic(path, content, 0600, /*exclusive*/ false);
    return std::holds_alternative<AtomicWriteOutcome>(r);
}

bool FsRead(const std::string& path, std::string& out) {
    auto r = GetFileSystem().ReadFile(path);
    if (auto* s = std::get_if<std::string>(&r)) {
        out = *s;
        return true;
    }
    return false;
}

bool FsMkdir(const std::string& path) {
    auto r = GetFileSystem().Mkdir(path);
    return std::holds_alternative<FSVoid>(r);
}

bool FsDeleteRecursive(const std::string& path) {
    auto r = GetFileSystem().DeleteRecursive(path);
    return std::holds_alternative<FSVoid>(r);
}

// A fresh instance dir name: pid (for a human reading the dir), wall-clock
// ms and a process-wide counter (two managers in one process, as in tests).
std::string NewInstanceId() {
    static std::atomic<uint64_t> s_seq{0};
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    return std::to_string(static_cast<long long>(os::CurrentProcessId())) + "-"
        + std::to_string(static_cast<long long>(ms)) + "-"
        + std::to_string(static_cast<unsigned long long>(++s_seq));
}

// Delete each sidecar archive (.mage) in a backups dir that no backup
// manifest (.json) names (#769). Before the fix the archive and its json got
// their names from two clocks, so rotation, which deletes the archive with
// the json's stem, deleted none: every autosave left a whole board behind.
// A manifest names its archive by `archivePath` (the json written by JS);
// the file name alone is matched, which is unique (docId + ms) and appears
// verbatim inside the JSON string on every platform.
void PruneUnnamedArchives(const std::string& backupsDir) {
    auto r = GetFileSystem().ReadDir(backupsDir, {});
    const auto* files = std::get_if<std::vector<FileStats>>(&r);
    if (!files) return;
    const auto endsWith = [](const std::string& s, const char* ext) {
        const size_t n = std::strlen(ext);
        return s.size() >= n && s.compare(s.size() - n, n, ext) == 0;
    };
    std::vector<std::string> manifests;
    for (const auto& f : *files) {
        if (!endsWith(f.name, ".json")) continue;
        std::string text;
        if (FsRead(f.path, text)) manifests.push_back(std::move(text));
    }
    for (const auto& f : *files) {
        // A `.part` is an archive a kill caught mid-build (#778 stage 0):
        // never complete, never named.
        if (endsWith(f.name, ".mage.part")) { FsDelete(f.path); continue; }
        if (!endsWith(f.name, ".mage")) continue;
        const std::string quoted = f.name + "\"";
        bool named = false;
        for (const auto& m : manifests) {
            if (m.find(quoted) != std::string::npos) { named = true; break; }
        }
        if (!named) FsDelete(f.path);
    }
}

// Delete every backup (json manifest + sidecar .mage archive) in a dir.
void DeleteBackupsIn(const std::string& backupsDir) {
    auto r = GetFileSystem().ReadDir(backupsDir, {});
    if (auto* files = std::get_if<std::vector<FileStats>>(&r)) {
        for (const auto& f : *files) {
            const auto endsWith = [&](const std::string& ext) {
                return f.name.size() >= ext.size()
                    && f.name.compare(f.name.size() - ext.size(), ext.size(), ext) == 0;
            };
            if (endsWith(".json") || endsWith(".mage")) FsDelete(f.path);
        }
    }
}

// Time helpers

// Produce an ISO8601 timestamp matching `new Date().toISOString()` —
// `2026-05-15T16:34:20.000Z`. Millisecond precision, UTC, no offset.
std::string IsoNow() {
    using namespace std::chrono;
    auto now    = system_clock::now();
    auto secs   = time_point_cast<seconds>(now);
    auto millis = duration_cast<milliseconds>(now - secs).count();
    std::time_t t = system_clock::to_time_t(secs);
    std::tm tm{};
#if defined(_WIN32)
    gmtime_s(&tm, &t);
#else
    gmtime_r(&t, &tm);
#endif
    std::ostringstream os;
    os << std::put_time(&tm, "%Y-%m-%dT%H:%M:%S")
       << '.' << std::setw(3) << std::setfill('0') << millis << 'Z';
    return os.str();
}

// Minimal JSON serializer/parser for SessionState
//
// Format target: byte-compat with `JSON.stringify(sessionState, null, 2)`
// from `js/src/document/session.ts`. The `viewport` field is treated as
// opaque — the writer splices `viewportJson` verbatim and the reader
// extracts the matching `{...}` substring.

void JsonEscape(std::ostringstream& os, const std::string& s) {
    os << '"';
    for (char c : s) {
        switch (c) {
            case '"':  os << "\\\""; break;
            case '\\': os << "\\\\"; break;
            case '\b': os << "\\b";  break;
            case '\f': os << "\\f";  break;
            case '\n': os << "\\n";  break;
            case '\r': os << "\\r";  break;
            case '\t': os << "\\t";  break;
            default:
                if (static_cast<unsigned char>(c) < 0x20) {
                    os << "\\u" << std::hex << std::setw(4) << std::setfill('0')
                       << static_cast<int>(static_cast<unsigned char>(c)) << std::dec;
                } else {
                    os << c;
                }
        }
    }
    os << '"';
}

void WriteOptionalString(std::ostringstream& os, const std::string& s) {
    if (s.empty()) {
        os << "null";
    } else {
        JsonEscape(os, s);
    }
}

std::string SerializeSessionState(const SessionState& state) {
    std::ostringstream os;
    os << "{\n";
    os << "  \"version\": ";        JsonEscape(os, state.version);       os << ",\n";
    os << "  \"startedAt\": ";      JsonEscape(os, state.startedAt);     os << ",\n";
    os << "  \"lastUpdatedAt\": ";  JsonEscape(os, state.lastUpdatedAt); os << ",\n";
    if (!state.kind.empty()) { os << "  \"kind\": "; JsonEscape(os, state.kind); os << ",\n"; }
    os << "  \"documents\": [";
    for (size_t i = 0; i < state.documents.size(); i++) {
        const auto& d = state.documents[i];
        os << (i == 0 ? "\n    " : ",\n    ");
        os << "{\n";
        os << "      \"id\": ";            JsonEscape(os, d.id);    os << ",\n";
        os << "      \"filePath\": ";      WriteOptionalString(os, d.filePath);    os << ",\n";
        os << "      \"backupPath\": ";    WriteOptionalString(os, d.backupPath);  os << ",\n";
        os << "      \"lastBackupAt\": ";  WriteOptionalString(os, d.lastBackupAt); os << ",\n";
        os << "      \"name\": ";          JsonEscape(os, d.name);  os << ",\n";
        os << "      \"isDirty\": "        << (d.isDirty ? "true" : "false") << ",\n";
        os << "      \"viewport\": "       << (d.viewportJson.empty() ? "null" : d.viewportJson);
        os << "\n    }";
    }
    if (!state.documents.empty()) os << "\n  ";
    os << "]\n}\n";
    return os.str();
}

// Tiny tokenizing parser. Returns true on success, false on malformed
// input. On failure, `state` may be partially filled — caller treats
// failure as "no recoverable session". Designed for the known shape;
// it does NOT try to be a general JSON parser.
struct Parser {
    const std::string& src;
    size_t i = 0;

    explicit Parser(const std::string& s) : src(s) {}

    void Skip() {
        while (i < src.size()) {
            char c = src[i];
            if (c == ' ' || c == '\n' || c == '\r' || c == '\t') { i++; continue; }
            break;
        }
    }

    bool Match(char c) { Skip(); if (i < src.size() && src[i] == c) { i++; return true; } return false; }

    bool Expect(char c) { return Match(c); }

    bool ParseString(std::string& out) {
        Skip();
        if (i >= src.size() || src[i] != '"') return false;
        i++;
        out.clear();
        while (i < src.size()) {
            char c = src[i++];
            if (c == '"') return true;
            if (c == '\\') {
                if (i >= src.size()) return false;
                char e = src[i++];
                switch (e) {
                    case '"':  out.push_back('"');  break;
                    case '\\': out.push_back('\\'); break;
                    case '/':  out.push_back('/');  break;
                    case 'b':  out.push_back('\b'); break;
                    case 'f':  out.push_back('\f'); break;
                    case 'n':  out.push_back('\n'); break;
                    case 'r':  out.push_back('\r'); break;
                    case 't':  out.push_back('\t'); break;
                    case 'u': {
                        if (i + 4 > src.size()) return false;
                        unsigned cp = 0;
                        for (int k = 0; k < 4; k++) {
                            char h = src[i++];
                            cp <<= 4;
                            if      (h >= '0' && h <= '9') cp |= (h - '0');
                            else if (h >= 'a' && h <= 'f') cp |= (h - 'a' + 10);
                            else if (h >= 'A' && h <= 'F') cp |= (h - 'A' + 10);
                            else return false;
                        }
                        // Encode as UTF-8 (BMP only — surrogates not supported).
                        if (cp < 0x80) {
                            out.push_back(static_cast<char>(cp));
                        } else if (cp < 0x800) {
                            out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
                            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
                        } else {
                            out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
                            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
                            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
                        }
                        break;
                    }
                    default: return false;
                }
            } else {
                out.push_back(c);
            }
        }
        return false;
    }

    // Parses null | string into `out` (empty == null). Returns false on syntax error.
    bool ParseOptionalString(std::string& out) {
        Skip();
        if (i + 4 <= src.size() && src.compare(i, 4, "null") == 0) {
            i += 4;
            out.clear();
            return true;
        }
        return ParseString(out);
    }

    bool ParseBool(bool& out) {
        Skip();
        if (i + 4 <= src.size() && src.compare(i, 4, "true") == 0) { i += 4; out = true; return true; }
        if (i + 5 <= src.size() && src.compare(i, 5, "false") == 0) { i += 5; out = false; return true; }
        return false;
    }

    // Capture the raw substring of a value (object/array/literal) for
    // opaque carry-through. Used by `viewport`. Handles nested braces
    // and quoted strings (so braces inside strings don't unbalance).
    bool ParseRawValue(std::string& out) {
        Skip();
        if (i >= src.size()) return false;
        size_t start = i;
        if (src[i] == 'n') {
            // null
            if (i + 4 > src.size() || src.compare(i, 4, "null") != 0) return false;
            i += 4;
            out.clear();
            return true;
        }
        if (src[i] != '{' && src[i] != '[') return false;
        char open = src[i];
        char close = (open == '{') ? '}' : ']';
        int depth = 0;
        bool inStr = false;
        bool esc = false;
        for (; i < src.size(); i++) {
            char c = src[i];
            if (inStr) {
                if (esc) { esc = false; continue; }
                if (c == '\\') { esc = true; continue; }
                if (c == '"') inStr = false;
                continue;
            }
            if (c == '"') { inStr = true; continue; }
            if (c == open) depth++;
            else if (c == close) {
                depth--;
                if (depth == 0) {
                    i++;
                    out.assign(src, start, i - start);
                    return true;
                }
            }
        }
        return false;
    }

    bool ParseDocument(SessionDocument& d) {
        if (!Expect('{')) return false;
        bool first = true;
        while (true) {
            Skip();
            if (Match('}')) return true;
            if (!first && !Expect(',')) return false;
            first = false;
            std::string key;
            if (!ParseString(key)) return false;
            if (!Expect(':')) return false;
            if      (key == "id")           { if (!ParseString(d.id)) return false; }
            else if (key == "filePath")     { if (!ParseOptionalString(d.filePath)) return false; }
            else if (key == "backupPath")   { if (!ParseOptionalString(d.backupPath)) return false; }
            else if (key == "lastBackupAt") { if (!ParseOptionalString(d.lastBackupAt)) return false; }
            else if (key == "name")         { if (!ParseString(d.name)) return false; }
            else if (key == "isDirty")      { if (!ParseBool(d.isDirty)) return false; }
            else if (key == "viewport")     { if (!ParseRawValue(d.viewportJson)) return false; }
            else {
                // Skip unknown — read raw value (string, object, bool, number, null).
                std::string skip;
                Skip();
                if (i >= src.size()) return false;
                char c = src[i];
                if (c == '"') { if (!ParseString(skip)) return false; }
                else if (c == '{' || c == '[') { if (!ParseRawValue(skip)) return false; }
                else {
                    while (i < src.size() && src[i] != ',' && src[i] != '}') i++;
                }
            }
        }
    }

    bool ParseSessionState(SessionState& state) {
        if (!Expect('{')) return false;
        bool first = true;
        while (true) {
            Skip();
            if (Match('}')) return true;
            if (!first && !Expect(',')) return false;
            first = false;
            std::string key;
            if (!ParseString(key)) return false;
            if (!Expect(':')) return false;
            if      (key == "version")        { if (!ParseString(state.version)) return false; }
            else if (key == "startedAt")      { if (!ParseString(state.startedAt)) return false; }
            else if (key == "lastUpdatedAt")  { if (!ParseString(state.lastUpdatedAt)) return false; }
            else if (key == "kind")           { if (!ParseString(state.kind)) return false; }
            else if (key == "documents") {
                if (!Expect('[')) return false;
                bool firstD = true;
                while (true) {
                    Skip();
                    if (Match(']')) break;
                    if (!firstD && !Expect(',')) return false;
                    firstD = false;
                    SessionDocument d;
                    if (!ParseDocument(d)) return false;
                    state.documents.push_back(std::move(d));
                }
            } else {
                std::string skip;
                Skip();
                if (i >= src.size()) return false;
                char c = src[i];
                if (c == '"') { if (!ParseString(skip)) return false; }
                else if (c == '{' || c == '[') { if (!ParseRawValue(skip)) return false; }
                else {
                    while (i < src.size() && src[i] != ',' && src[i] != '}') i++;
                }
            }
        }
    }
};

bool ParseSessionStateString(const std::string& src, SessionState& out) {
    Parser p(src);
    return p.ParseSessionState(out);
}

} // namespace

// Impl

class SessionManagerImpl {
public:
    SessionManagerImpl(const SessionManagerId& id,
                       const SessionManagerOptions& options,
                       TaskQueue* taskQueue)
        : _id(id), _options(options), _taskQueue(taskQueue) {}

    const SessionManagerId& Id() const { return _id; }

    bool Initialize() {
        IFileSystem& fs = GetFileSystem();
        _rootDir = _options.rootDir.empty() ? AppData::SessionRoot(fs) : _options.rootDir;
        _oldRootDir = _options.rootDir.empty() ? AppData::OldSessionRoot(fs) : _options.oldRootDir;
        if (_oldRootDir == _rootDir) _oldRootDir.clear();
        _instancesDir = Join2(_rootDir, kInstancesDirName);
        if (!EnsureOwnDir()) return false;
        // Crash-recovery scratch, out of Time Machine (#957). The flag covers
        // the subtree and survives, so the root is enough; setting it on
        // every launch also covers a root an older build made.
        fs.ExcludeFromBackup(_rootDir);
        return true;
    }

    std::string GetSessionDir() const { return _sessionDir; }
    std::string GetBackupsDir() const { return _backupsDir; }
    std::string GetDraftsDir() const { return _draftsDir; }

    // Offer a session whose owner is gone (#734). An instance dir is dead
    // when its lock can be taken: the OS drops a lock however its process
    // ends. Keeping the lock CLAIMS the dir, so an instance launched while
    // this one's recovery prompt is up is not offered the same session; the
    // claim ends with ClearCrashState (after recover or decline) or with
    // this manager. A window restores one crashed window's work (#955): the
    // newest dead session with something to restore is claimed, the others
    // are let go for the windows the app opens for them. The old flat layout
    // counts as one instance under the old rule (lock + session.json =
    // crashed).
    CrashCheckResult CheckForCrash() {
        CrashCheckResult result;
        if (_instancesDir.empty()) return result;
        std::vector<Found> found;
        _stillLocked = 0;
        FindSessionsIn(_rootDir, found);
        if (!_oldRootDir.empty()) FindSessionsIn(_oldRootDir, found);   // an older version's (#956)
        std::stable_sort(found.begin(), found.end(), [](const Found& a, const Found& b) {
            return a.state.lastUpdatedAt > b.state.lastUpdatedAt;
        });
        for (auto& f : found) {
            // A headless Magerie leaves a person's sessions alone (#1254);
            // the lock goes with `found`, for the person's next window.
            if (_options.headless && f.state.kind != kHeadlessSessionKind) continue;
            if (!HasRecoverable(f.state)) {
                _claimed.push_back(std::move(f.claim));
            } else if (!_claimedRecoverable) {
                _claimed.push_back(std::move(f.claim));
                _claimedRecoverable = true;
            } else {
                result.othersToRecover++;   // its lock goes with `found`
            }
        }
        (_claimedRecoverable ? result.othersToRecover : result.stillLocked) += _stillLocked;
        for (const auto& c : _claimed) {
            if (!c.legacy) FsWrite(Join2(c.dir, kClaimFile), std::to_string(static_cast<long long>(os::CurrentProcessId())));
            SessionState parsed;
            if (!ReadSessionState(c.dir, parsed)) continue;
            result.crashed = true;
            if (!result.previousSession || parsed.lastUpdatedAt > result.previousSession->lastUpdatedAt) {
                result.previousSession = parsed;
            }
            for (const auto& doc : parsed.documents) {
                if (IsRecoverable(doc)) result.recoverableDocuments.push_back(doc);
            }
        }
        if (result.crashed) EmitCrashDetected(result);
        return result;
    }

    std::string ReadBackup(const std::string& backupPath) {
        std::string out;
        if (!FsRead(backupPath, out)) return {};
        return out;
    }

    // Discard the crashed sessions CheckForCrash claimed: remove their dirs
    // (session.json, lock, backups). Never touches a live instance's dir,
    // this one's included (#734).
    void ClearCrashState() {
        for (auto& c : _claimed) {
            // session.json goes while the claim's lock is still held (#865):
            // a scan that takes the lock after this finds no session to
            // offer, and if something still holds a file in the dir (Windows
            // cannot delete an open file), what is left is an orphan a later
            // scan removes. Then the lock, before the dir (Windows cannot
            // delete an open file's dir).
            FsDelete(Join2(c.dir, kSessionFile));
            c.lock.reset();
            LockReleasedForTests();
            if (c.legacy) {
                FsDelete(Join2(c.dir, kLockFile));
                DeleteBackupsIn(Join2(c.dir, kBackupsDirName));
            } else {
                if (!FsDeleteRecursive(c.dir)) {
                    fprintf(stderr, "[session] could not remove a recovered instance dir: %s\n", c.dir.c_str());
                    fflush(stderr);
                }
            }
        }
        _claimed.clear();
        _claimedRecoverable = false;
        _clearClaimedOnBackup = false;
    }

    void ClearCrashStateOnBackup() {
        _clearClaimedOnBackup = !_claimed.empty();
    }

    bool Start() {
        if (_running) return true;
        // A stopped manager removed its dir; a restart makes it again.
        if (!EnsureOwnDir()) return false;
        std::string now = IsoNow();

        _state.version       = kSessionStateVersion;
        _state.startedAt     = now;
        _state.lastUpdatedAt = now;
        _state.kind          = _options.headless ? kHeadlessSessionKind : "";
        _state.documents.clear();

        if (!PersistState()) return false;
        _running = true;
        _backupLifetime = MakeCancelToken();
        StartAutoSaveThread();
        EmitSimple(SessionEventKind::SessionStarted);
        return true;
    }

    bool Stop() {
        if (!_running) return true;
        // Cancel in-flight async autosave writes first — their completions
        // must not mutate doc state mid-shutdown. PreShutdown backups below
        // are synchronous, so they are unaffected.
        _backupLifetime->store(true);
        StopAutoSaveThread();
        // PreShutdown backup flush per spec — best-effort, only if a
        // callback is registered. Walk dirty docs, request a backup
        // each, swallow failures (next launch can still recover).
        if (_backupCallback) {
            for (const auto& doc : _state.documents) {
                if (!doc.isDirty) continue;
                RequestBackupInternal(doc.id, BackupTrigger::PreShutdown);
            }
        }
        // Final state persist (so PreShutdown updates land in session.json).
        _state.lastUpdatedAt = IsoNow();
        PersistState();
        ClearClaimedIfProtected();

        // A clean exit leaves nothing to recover: remove this instance's
        // dir, lock, backups and drafts included (#734). session.json goes
        // first, while the lock is still held (#865): another instance's
        // crash scan takes a dir whose lock it can get for a dead one, so a
        // scan landing between an unlock and this delete read a clean exit
        // as a crash. The lock next (Windows cannot remove a dir holding an
        // open file), then the rest, as in ClearCrashState: the live
        // document's draft is still open here (the JS runtime outlives Stop),
        // so on Windows the recursive delete leaves it, and what is left must
        // be an orphan the next launch removes, never a session it offers.
        _running = false;
        FsDelete(Join2(_sessionDir, kSessionFile));
        _ownLock.reset();
        LockReleasedForTests();
        FsDeleteRecursive(_sessionDir);
        EmitSimple(SessionEventKind::SessionEnded);
        return true;
    }

    ~SessionManagerImpl() {
        // Defensive — `Stop()` should already have joined, but in case
        // the impl is destroyed while running.
        _backupLifetime->store(true);
        StopAutoSaveThread();
    }

    // Test hook — drives one autosave tick on the calling thread,
    // bypassing the worker. Used by `native-session.test.tsx` so the
    // tick semantics can be verified without sleeping for the interval.
    void TriggerAutoSaveTickForTests() {
        _forceSyncBackup = true;
        DoAutoSaveTick();
        _forceSyncBackup = false;
    }

    void PinBackupClockForTests(int64_t ms) { _pinnedBackupClockMs = ms; }
    void SetLockReleasedHookForTests(std::function<void()> hook) { _lockReleasedHookForTests = std::move(hook); }
    void LockReleasedForTests() const { if (_lockReleasedHookForTests) _lockReleasedHookForTests(); }

    bool IsRunning() const { return _running; }
    SessionState GetSessionState() const { return _state; }

    void SetBackupCallback(BackupDataCallback cb) {
        _backupCallback = std::move(cb);
    }

    void RegisterDocument(const SessionDocument& doc) {
        if (!_running) return;
        SessionDocument record = doc;
        for (auto& existing : _state.documents) {
            if (existing.id == doc.id) {
                // Preserve backup info when re-registering (matches JS).
                record.backupPath   = existing.backupPath;
                record.lastBackupAt = existing.lastBackupAt;
                existing = record;
                Touch();
                EmitDoc(SessionEventKind::DocumentTracked, doc.id);
                return;
            }
        }
        _state.documents.push_back(record);
        Touch();
        EmitDoc(SessionEventKind::DocumentTracked, doc.id);
    }

    void UpdateDocumentState(const SessionDocId& id,
                             const SessionManager::DocumentUpdate& upd) {
        if (!_running) return;
        for (auto& d : _state.documents) {
            if (d.id != id) continue;
            if (upd.filePath.has_value())     d.filePath     = *upd.filePath;
            if (upd.name.has_value())         d.name         = *upd.name;
            if (upd.isDirty.has_value())      d.isDirty      = *upd.isDirty;
            if (upd.viewportJson.has_value()) d.viewportJson = *upd.viewportJson;
            Touch();
            EmitDoc(SessionEventKind::DocumentStateChanged, id);
            if (upd.isDirty == false) ClearClaimedIfProtected();
            return;
        }
    }

    void UnregisterDocument(const SessionDocId& id) {
        if (!_running) return;
        for (auto it = _state.documents.begin(); it != _state.documents.end(); ++it) {
            if (it->id != id) continue;
            // Best-effort delete of the backup file + its sidecar .mage
            // (#149 follow-up: JS bakes a sidecar alongside the json).
            if (!it->backupPath.empty()) {
                FsDelete(it->backupPath);
                std::string mage = it->backupPath;
                if (mage.size() >= 5 && mage.compare(mage.size() - 5, 5, ".json") == 0) {
                    mage.replace(mage.size() - 5, 5, ".mage");
                    if (FsExists(mage)) FsDelete(mage);
                }
            }
            _state.documents.erase(it);
            Touch();
            EmitDoc(SessionEventKind::DocumentUntracked, id);
            return;
        }
    }

    std::vector<SessionDocument> GetTrackedDocuments() const { return _state.documents; }

    const SessionDocument* GetDocument(const SessionDocId& id) const {
        for (const auto& d : _state.documents) {
            if (d.id == id) return &d;
        }
        return nullptr;
    }

    bool RequestBackup(const SessionDocId& id, BackupTrigger trigger) {
        return RequestBackupInternal(id, trigger);
    }

    void SetOnChange(SessionManager::OnChangeCallback cb) {
        _onChange = std::move(cb);
    }

private:
    struct Claimed {
        std::string               dir;
        std::unique_ptr<FileLock> lock;
        bool                      legacy = false;   // the pre-#734 flat layout at the root
    };
    // A dead session CheckForCrash locked, before it decides to claim it.
    struct Found {
        Claimed      claim;
        SessionState state;
    };

    bool RequestBackupInternal(const SessionDocId& id, BackupTrigger trigger) {
        if (!_running) return false;
        if (!_backupCallback) {
            EmitFailure(id, BackupFailureReason::CallbackReturnedNull, trigger);
            return false;
        }
        // Verify the doc is tracked.
        SessionDocument* doc = nullptr;
        for (auto& d : _state.documents) {
            if (d.id == id) { doc = &d; break; }
        }
        if (!doc) {
            EmitFailure(id, BackupFailureReason::DocumentNotTracked, trigger);
            return false;
        }
        EmitBackup(SessionEventKind::BackupStarted, id, "", trigger);
        // Snapshot the callback before invoking (see App.cpp). A JS
        // callback that re-registers itself can otherwise free the
        // running lambda's captures mid-call. Public RequestBackup
        // callers and the autosave loop don't pre-check, so this
        // snapshot also guards against a concurrent SetBackupCallback({}).
        auto backupCb = _backupCallback;
        // Phase timing, gated on env MAGERIE_TASK_SPIKE_US (same knob as the
        // TaskQueue [TASK-SPIKE] log). A whole autosave tick measured ~126ms
        // on the main thread in the 2026-06 Windows captures; the [BACKUP]
        // line names the split (JS payload build vs file write vs retention
        // scan) so the off-thread refactor targets the right phase.
        static const int64_t s_backupSpikeUs = []() {
            const char* e = std::getenv("MAGERIE_TASK_SPIKE_US");
            if (!e || !*e) return INT64_C(0);
            int64_t v = std::atoll(e);
            return v > 0 ? v : INT64_C(0);
        }();
        auto bkNow = []() { return std::chrono::steady_clock::now(); };
        auto bkUs = [](std::chrono::steady_clock::time_point a,
                       std::chrono::steady_clock::time_point b) {
            return std::chrono::duration_cast<std::chrono::microseconds>(b - a).count();
        };
        // One name for the backup, chosen here, before the callback: the
        // manifest goes to `<stem>.json` and the callback's sidecar archive
        // to `<stem>.mage`, so rotation by stem deletes both (#769).
        const std::string stem = Join2(_backupsDir, NextBackupName(id));
        auto tCb0 = bkNow();
        std::string payload = backupCb ? backupCb(id, stem) : std::string{};
        auto tCb1 = bkNow();
        if (payload.empty()) {
            EmitFailure(id, BackupFailureReason::CallbackReturnedNull, trigger);
            return false;
        }
        std::string backupPath = stem + ".json";

        // AutoSave ticks write off the main thread. The 2026-06 Windows
        // capture put a whole tick at ~126ms on the main thread (JS payload
        // build + sync FsWrite + ReadDir retention scan), parking the
        // rolling-average FPS at ~44 for a second. The JS payload build must
        // stay on main (QuickJS is single-threaded); the file write and
        // retention scan move to a TaskQueue worker, with the doc-state
        // update + events in the main-thread completion. Explicit
        // RequestBackup and PreShutdown stay fully synchronous: their
        // callers rely on the bool meaning "written" (tests assert
        // immediately; Stop() must not race app teardown).
        bool asyncWrite = trigger == BackupTrigger::AutoSave
                          && _taskQueue != nullptr
                          && !_forceSyncBackup;
        if (asyncWrite) {
            if (s_backupSpikeUs > 0) {
                int64_t cbUs = bkUs(tCb0, tCb1);
                if (cbUs >= s_backupSpikeUs) {
                    fprintf(stderr,
                            "[BACKUP] cb=%lldus write=async cleanup=async payload=%lldKB\n",
                            static_cast<long long>(cbUs),
                            static_cast<long long>(payload.size() / 1024));
                    fflush(stderr);
                }
            }
            std::string backupsDir = _backupsDir;
            size_t cap = _options.maxBackupsPerDocument;
            _taskQueue->Submit<bool>(
                [backupPath, payload = std::move(payload), backupsDir, id, cap]() {
                    bool ok = FsWrite(backupPath, payload);
                    if (ok) CleanupOldBackupsAt(backupsDir, id, cap);
                    return ok;
                },
                [this, id, backupPath, trigger](bool ok) {
                    if (!_running) return;
                    if (!ok) {
                        EmitFailure(id, BackupFailureReason::FileWriteError, trigger);
                        return;
                    }
                    // A backup written while this one was on the worker (an
                    // explicit one is written at once) stays the document's
                    // backup: adopting this older one would make recovery
                    // restore older work (#781).
                    for (auto& d : _state.documents) {
                        if (d.id == id) {
                            if (IsLaterBackup(backupPath, d.backupPath, id)) {
                                d.backupPath   = backupPath;
                                d.lastBackupAt = IsoNow();
                                Touch();
                            }
                            break;
                        }
                    }
                    EmitBackup(SessionEventKind::BackupComplete, id, backupPath, trigger);
                    ClearClaimedIfProtected();
                },
                _backupLifetime,
                "autosave-backup-write");
            // true = backup successfully STARTED (payload built). Write
            // success/failure arrives via BackupComplete / BackupFailure.
            return true;
        }

        auto tWr0 = bkNow();
        bool wrote = FsWrite(backupPath, payload);
        auto tWr1 = bkNow();
        if (!wrote) {
            EmitFailure(id, BackupFailureReason::FileWriteError, trigger);
            return false;
        }
        doc->backupPath   = backupPath;
        doc->lastBackupAt = IsoNow();
        Touch();
        EmitBackup(SessionEventKind::BackupComplete, id, backupPath, trigger);
        ClearClaimedIfProtected();
        // S3 — enforce per-doc retention cap on successful write.
        auto tCl0 = bkNow();
        CleanupOldBackups(id);
        auto tCl1 = bkNow();
        if (s_backupSpikeUs > 0) {
            int64_t cbUs = bkUs(tCb0, tCb1);
            int64_t wrUs = bkUs(tWr0, tWr1);
            int64_t clUs = bkUs(tCl0, tCl1);
            if (cbUs + wrUs + clUs >= s_backupSpikeUs) {
                fprintf(stderr,
                        "[BACKUP] cb=%lldus write=%lldus cleanup=%lldus payload=%lldKB\n",
                        static_cast<long long>(cbUs),
                        static_cast<long long>(wrUs),
                        static_cast<long long>(clUs),
                        static_cast<long long>(payload.size() / 1024));
                fflush(stderr);
            }
        }
        return true;
    }

    // `<doc>-<ms>`, or `<doc>-<ms>-<n>` for the n-th more in that same
    // millisecond (#779): two backups in one millisecond (an explicit backup
    // right after an autosave tick) once shared both files, so the second
    // replaced the first's .json and deleted its archive. Never earlier than
    // the last name this instance gave the document, so a clock stepped back
    // cannot reuse one either. This instance alone writes its backups dir
    // (it holds the lock), so what it minted is all that is there.
    std::string NextBackupName(const SessionDocId& id) {
        int64_t nowMs = _pinnedBackupClockMs != 0
            ? _pinnedBackupClockMs
            : std::chrono::duration_cast<std::chrono::milliseconds>(
                  std::chrono::system_clock::now().time_since_epoch()).count();
        auto& last = _lastBackupName[id];
        if (nowMs > last.ms) {
            last = {nowMs, 0};
        } else {
            last.seq++;
        }
        std::string name = id + "-" + std::to_string(last.ms);
        if (last.seq > 0) name += "-" + std::to_string(last.seq);
        return name;
    }

    // Mint order from a backup's file name (`<doc>-<ms>[-<n>].json`, with
    // `<doc>-` already stripped): rotation's tie-break when two backups'
    // modifiedAt match to the millisecond.
    static std::pair<int64_t, int64_t> BackupMintOrder(const std::string& rest) {
        int64_t ms = 0, seq = 0;
        size_t i = 0;
        while (i < rest.size() && rest[i] >= '0' && rest[i] <= '9') ms = ms * 10 + (rest[i++] - '0');
        if (i < rest.size() && rest[i] == '-') {
            i++;
            while (i < rest.size() && rest[i] >= '0' && rest[i] <= '9') seq = seq * 10 + (rest[i++] - '0');
        }
        return {ms, seq};
    }

    // True when `path` is a later backup of `id` than `current`, by mint
    // order (#781). An empty `current`, or one not named `<id>-...`, loses.
    static bool IsLaterBackup(const std::string& path, const std::string& current,
                              const SessionDocId& id) {
        const std::string prefix = id + "-";
        auto mint = [&prefix](const std::string& p, std::pair<int64_t, int64_t>& out) {
            size_t slash = p.find_last_of("/\\");
            std::string name = slash == std::string::npos ? p : p.substr(slash + 1);
            if (name.compare(0, prefix.size(), prefix) != 0) return false;
            out = BackupMintOrder(name.substr(prefix.size()));
            return true;
        };
        std::pair<int64_t, int64_t> cur, next;
        if (!mint(current, cur)) return true;
        return !mint(path, next) || next > cur;
    }

    // Remove backup files for `docId` beyond the configured retention
    // cap (`maxBackupsPerDocument`), oldest first by modifiedAt. Runs
    // after every successful write. The currently-active backupPath
    // is always kept (it's the newest by construction).
    // Static + parameterized so the async autosave write can run it on a
    // TaskQueue worker (touches only the filesystem, no impl state).
    void CleanupOldBackups(const SessionDocId& docId) {
        CleanupOldBackupsAt(_backupsDir, docId, _options.maxBackupsPerDocument);
    }
    static void CleanupOldBackupsAt(const std::string& backupsDir,
                                    const SessionDocId& docId,
                                    size_t maxBackups) {
        if (maxBackups == 0) return;
        auto r = GetFileSystem().ReadDir(backupsDir, {});
        const auto* files = std::get_if<std::vector<FileStats>>(&r);
        if (!files) return;
        std::string prefix = docId + "-";
        std::vector<const FileStats*> mine;
        for (const auto& f : *files) {
            if (f.name.size() <= prefix.size()) continue;
            if (f.name.compare(0, prefix.size(), prefix) != 0) continue;
            if (f.name.size() < 5 || f.name.compare(f.name.size() - 5, 5, ".json") != 0) continue;
            mine.push_back(&f);
        }
        if (mine.size() <= maxBackups) return;
        // Sort newest-first by modifiedAt, then by mint order: backups in
        // one millisecond tie on modifiedAt (#779).
        std::sort(mine.begin(), mine.end(), [&prefix](const FileStats* a, const FileStats* b) {
            if (a->modifiedAt != b->modifiedAt) return a->modifiedAt > b->modifiedAt;
            return BackupMintOrder(a->name.substr(prefix.size()))
                 > BackupMintOrder(b->name.substr(prefix.size()));
        });
        for (size_t i = maxBackups; i < mine.size(); i++) {
            FsDelete(mine[i]->path);
            CrashKillPointForTests("rotation-json-deleted");
            // Sidecar `.mage` written by the JS bake hook (#149
            // follow-up) sits next to the .json with the same stem.
            // Best-effort delete — JS pointed `BackupData.archivePath`
            // here, so when the json goes the archive must go too.
            std::string mage = mine[i]->path;
            if (mage.size() >= 5 && mage.compare(mage.size() - 5, 5, ".json") == 0) {
                mage.replace(mage.size() - 5, 5, ".mage");
                if (FsExists(mage)) FsDelete(mage);
            }
        }
    }

    void Touch() {
        _state.lastUpdatedAt = IsoNow();
        PersistState();
    }

    bool PersistState() {
        std::string sessionPath = Join2(_sessionDir, kSessionFile);
        std::string body        = SerializeSessionState(_state);
        return FsWrite(sessionPath, body);
    }

    // This instance's dir, locked for the instance's life (#734). The lock
    // is taken right after the dir is made and before anything else goes
    // in: until then another instance's crash check can take it and remove
    // the dir as never-started, so a lost race makes a fresh dir.
    bool EnsureOwnDir() {
        if (_ownLock && FsExists(_sessionDir)) return true;
        _ownLock.reset();
        for (int attempt = 0; attempt < 8; attempt++) {
            if (_sessionDir.empty() || attempt > 0) {
                _sessionDir = Join2(_instancesDir, NewInstanceId());
                _backupsDir = Join2(_sessionDir, kBackupsDirName);
                _draftsDir  = Join2(_sessionDir, kDraftsDirName);
            }
            if (!FsExists(_sessionDir) && !FsMkdir(_sessionDir)) continue;
            _ownLock = GetFileSystem().TryLockFile(Join2(_sessionDir, kLockFile));
            if (!_ownLock) continue;
            if (!FsExists(_backupsDir) && !FsMkdir(_backupsDir)) { _ownLock.reset(); continue; }
            if (!FsExists(_draftsDir) && !FsMkdir(_draftsDir)) { _ownLock.reset(); continue; }
            return true;
        }
        return false;
    }

    bool IsClaimed(const std::string& dir) const {
        for (const auto& c : _claimed) if (c.dir == dir) return true;
        return false;
    }

    // ClearCrashStateOnBackup's condition: every dirty document has a
    // backup of this session's with its archive (<stem>.mage, the pixels). A
    // manifest-only one, after a failed bake, has no paint: the crashed
    // session's archive would be the only copy.
    void ClearClaimedIfProtected() {
        if (!_clearClaimedOnBackup) return;
        for (const auto& d : _state.documents) {
            if (d.isDirty && !HasArchive(d.backupPath)) return;
        }
        ClearCrashState();
    }

    static bool HasArchive(const std::string& backupPath) {
        const std::string json = ".json";
        if (backupPath.size() <= json.size()
            || backupPath.compare(backupPath.size() - json.size(), json.size(), json) != 0) return false;
        return FsExists(backupPath.substr(0, backupPath.size() - json.size()) + ".mage");
    }

    static bool IsRecoverable(const SessionDocument& doc) {
        return !doc.backupPath.empty() && FsExists(doc.backupPath);
    }

    static bool HasRecoverable(const SessionState& state) {
        for (const auto& doc : state.documents) if (IsRecoverable(doc)) return true;
        return false;
    }

    static bool ReadSessionState(const std::string& dir, SessionState& out) {
        std::string content;
        if (!FsRead(Join2(dir, kSessionFile), content)) return false;
        return ParseSessionStateString(content, out);
    }

    // A crashed session with work to restore whose lock is still taken: no
    // running instance owns or offers it. Windows frees a killed process's
    // locks some time after the process is gone, so a Magerie started right
    // after a crash found the lock taken and offered no Restore (#1525): up to
    // 17 s on a PC at full load. Only says to look again; the lock still decides. The
    // dir's name starts with its owner's pid (NewInstanceId).
    bool IsCrashedButLocked(const std::string& dir) const {
        const size_t slash = dir.find_last_of("/\\");
        const long owner = std::strtol(dir.c_str() + (slash == std::string::npos ? 0 : slash + 1), nullptr, 10);
        if (owner <= 0 || os::IsProcessAlive(owner)) return false;
        std::string claimer;
        if (FsRead(Join2(dir, kClaimFile), claimer) && os::IsProcessAlive(std::strtol(claimer.c_str(), nullptr, 10))) return false;
        SessionState state;
        return ReadSessionState(dir, state) && HasRecoverable(state)
            && !(_options.headless && state.kind != kHeadlessSessionKind);
    }

    // The pre-#734 flat layout at the root: one old instance, old rule
    // (lock + session.json = crashed; a lock alone is an orphan). An old
    // version takes no OS lock, so one still running is offered once, as it
    // was before; the lock taken here only keeps two NEW instances from
    // offering it at once.
    // The dead sessions under `root`, each locked.
    void FindSessionsIn(const std::string& root, std::vector<Found>& found) {
        FindLegacySession(root, found);
        auto r = GetFileSystem().ReadDir(Join2(root, kInstancesDirName), {});
        auto* entries = std::get_if<std::vector<FileStats>>(&r);
        if (!entries) return;
        for (const auto& e : *entries) {
            if (!e.isDirectory || e.path == _sessionDir || IsClaimed(e.path)) continue;
            auto lock = GetFileSystem().TryLockFile(Join2(e.path, kLockFile));
            if (!lock) {   // its instance is alive, or another instance claimed it, or
                if (IsCrashedButLocked(e.path)) _stillLocked++;
                continue;
            }
            SessionState parsed;
            if (!ReadSessionState(e.path, parsed)) {
                // Never started (no session.json), or unreadable: nothing to
                // offer. Unlock before deleting (Windows cannot remove a dir
                // holding an open file).
                lock.reset();
                FsDeleteRecursive(e.path);
                continue;
            }
            // Archives no backup names leaked before #769 (one per autosave,
            // each a whole board): free them now. Recovery offers only what a
            // manifest names.
            PruneUnnamedArchives(Join2(e.path, kBackupsDirName));
            found.push_back(Found{Claimed{e.path, std::move(lock), false}, std::move(parsed)});
        }
    }

    void FindLegacySession(const std::string& root, std::vector<Found>& found) {
        if (IsClaimed(root)) return;
        const std::string lockPath = Join2(root, kLockFile);
        if (!FsExists(lockPath)) return;
        auto lock = GetFileSystem().TryLockFile(lockPath);
        if (!lock) return;
        SessionState parsed;
        if (!ReadSessionState(root, parsed)) {
            lock.reset();
            FsDelete(lockPath);
            return;
        }
        PruneUnnamedArchives(Join2(root, kBackupsDirName));   // #769, as for an instance
        found.push_back(Found{Claimed{root, std::move(lock), true}, std::move(parsed)});
    }

    void Emit(const SessionEvent& event) {
        if (_onChange) _onChange(event);
    }
    void EmitSimple(SessionEventKind k) {
        SessionEvent e; e.kind = k; Emit(e);
    }
    void EmitDoc(SessionEventKind k, const SessionDocId& id) {
        SessionEvent e; e.kind = k; e.docId = id; Emit(e);
    }
    void EmitBackup(SessionEventKind k, const SessionDocId& id,
                    const std::string& backupPath, BackupTrigger trigger) {
        SessionEvent e;
        e.kind = k;
        e.docId = id;
        e.backupPath = backupPath;
        e.backupTrigger = trigger;
        Emit(e);
    }
    void EmitFailure(const SessionDocId& id, BackupFailureReason reason, BackupTrigger trigger) {
        SessionEvent e;
        e.kind = SessionEventKind::BackupFailed;
        e.docId = id;
        e.failureReason = reason;
        e.backupTrigger = trigger;
        Emit(e);
    }
    void EmitCrashDetected(const CrashCheckResult& crash) {
        SessionEvent e;
        e.kind = SessionEventKind::CrashDetected;
        e.crashCheckResult = crash;
        Emit(e);
    }

    void StartAutoSaveThread() {
        if (_options.autoSaveIntervalMs == 0 || !_taskQueue) return;
        _autoSaveShutdown.store(false);
        _autoSaveThread = std::thread([this]() { AutoSaveLoop(); });
    }

    void StopAutoSaveThread() {
        if (!_autoSaveThread.joinable()) return;
        {
            std::lock_guard<std::mutex> lk(_autoSaveMutex);
            _autoSaveShutdown.store(true);
        }
        _autoSaveCv.notify_all();
        _autoSaveThread.join();
    }

    void AutoSaveLoop() {
        const auto interval = std::chrono::milliseconds(_options.autoSaveIntervalMs);
        while (true) {
            {
                std::unique_lock<std::mutex> lk(_autoSaveMutex);
                _autoSaveCv.wait_for(lk, interval, [this]() {
                    return _autoSaveShutdown.load();
                });
                if (_autoSaveShutdown.load()) return;
            }
            // Worker thread MUST NOT touch FS or JS directly. Post the
            // tick to the main thread; TaskQueue marshals it.
            if (!_taskQueue) return;
            // _backupLifetime as the cancel token: the completion captures a
            // raw `this`, so a tick queued right before Stop()/destruction
            // (JS-exposed release() can destroy a running manager) would
            // otherwise run against a dangling manager when the main thread
            // drains completions. Stop() and the destructor set the token
            // before joining this loop. (#287 item 15)
            _taskQueue->Submit<int>(
                []() { return 0; },
                [this](int) {
                    if (!_running) return;
                    DoAutoSaveTick();
                },
                _backupLifetime,
                "autosave-tick");
        }
    }

    void DoAutoSaveTick() {
        if (!_running) return;
        if (!_backupCallback) return;
        // Snapshot doc ids first — RequestBackupInternal mutates the
        // documents vector (via Touch → state mutation) which would
        // invalidate iterators if walked directly.
        std::vector<SessionDocId> dirty;
        dirty.reserve(_state.documents.size());
        for (const auto& d : _state.documents) {
            if (d.isDirty) dirty.push_back(d.id);
        }
        for (const auto& id : dirty) {
            RequestBackupInternal(id, BackupTrigger::AutoSave);
        }
    }

    SessionManagerId      _id;
    SessionManagerOptions _options;
    TaskQueue*            _taskQueue = nullptr;  // Borrowed; drives main-thread dispatch.
    std::string           _rootDir;       // every instance's dirs live under it (#734)
    std::string           _oldRootDir;    // a pre-#956 root still read for dead sessions
    std::string           _instancesDir;
    std::string           _sessionDir;    // this instance's own dir
    std::string           _backupsDir;
    std::string           _draftsDir;     // untitled documents' .mage files
    // Held for this instance's life; the OS drops it on any exit, which is
    // what tells another instance this dir is dead (#734).
    std::unique_ptr<FileLock> _ownLock;
    // Crashed sessions CheckForCrash offered, locked until ClearCrashState.
    std::vector<Claimed>  _claimed;
    bool                  _claimedRecoverable = false;   // one crashed window's work per window (#955)
    bool                  _clearClaimedOnBackup = false; // ClearCrashStateOnBackup (#954)
    SessionState          _state;
    bool                  _running = false;
    BackupDataCallback    _backupCallback;
    // Lifetime token for in-flight async autosave writes: set true on
    // Stop()/destruction so a worker completion landing afterwards is
    // skipped by the TaskQueue instead of touching dead state. Re-armed
    // on Start() (a stopped manager can be restarted).
    CancelToken           _backupLifetime = MakeCancelToken();
    // TriggerAutoSaveTickForTests promises "on the calling thread" —
    // forces the synchronous write path for the ticks it drives.
    bool                  _forceSyncBackup = false;
    // The last backup name given each document (NextBackupName, #779).
    struct BackupName { int64_t ms = 0; int64_t seq = 0; };
    std::unordered_map<SessionDocId, BackupName> _lastBackupName;
    int64_t               _pinnedBackupClockMs = 0;   // PinBackupClockForTests
    std::function<void()> _lockReleasedHookForTests;  // SetLockReleasedHookForTests
    int                   _stillLocked = 0;           // this check's IsCrashedButLocked dirs
    SessionManager::OnChangeCallback _onChange;

    // Autosave timer (S2). Worker thread sleeps `autoSaveIntervalMs`
    // and posts a tick to the main thread via TaskQueue. The thread
    // never touches FS or JS directly.
    std::thread             _autoSaveThread;
    std::mutex              _autoSaveMutex;
    std::condition_variable _autoSaveCv;
    std::atomic<bool>       _autoSaveShutdown{false};
};

// SessionManager

std::unique_ptr<SessionManager> SessionManager::Create(
    const SessionManagerId& id,
    const SessionManagerOptions& options,
    TaskQueue* taskQueue) {
    if (id.empty()) return nullptr;
    return std::unique_ptr<SessionManager>(new SessionManager(id, options, taskQueue));
}

SessionManager::SessionManager(const SessionManagerId& id,
                               const SessionManagerOptions& options,
                               TaskQueue* taskQueue)
    : _impl(std::make_unique<SessionManagerImpl>(id, options, taskQueue)) {}

SessionManager::~SessionManager() = default;

const SessionManagerId& SessionManager::Id() const { return _impl->Id(); }

bool SessionManager::Initialize() { return _impl->Initialize(); }
std::string SessionManager::GetSessionDir() const { return _impl->GetSessionDir(); }
std::string SessionManager::GetBackupsDir() const { return _impl->GetBackupsDir(); }
std::string SessionManager::GetDraftsDir() const { return _impl->GetDraftsDir(); }

CrashCheckResult SessionManager::CheckForCrash() { return _impl->CheckForCrash(); }
std::string SessionManager::ReadBackup(const std::string& p) { return _impl->ReadBackup(p); }
void SessionManager::ClearCrashState() { _impl->ClearCrashState(); }
void SessionManager::ClearCrashStateOnBackup() { _impl->ClearCrashStateOnBackup(); }

bool SessionManager::Start() { return _impl->Start(); }
bool SessionManager::Stop() { return _impl->Stop(); }
bool SessionManager::IsRunning() const { return _impl->IsRunning(); }
SessionState SessionManager::GetSessionState() const { return _impl->GetSessionState(); }

void SessionManager::SetBackupCallback(BackupDataCallback cb) { _impl->SetBackupCallback(std::move(cb)); }
void SessionManager::RegisterDocument(const SessionDocument& d) { _impl->RegisterDocument(d); }
void SessionManager::UpdateDocumentState(const SessionDocId& id, const DocumentUpdate& u) {
    _impl->UpdateDocumentState(id, u);
}
void SessionManager::UnregisterDocument(const SessionDocId& id) { _impl->UnregisterDocument(id); }
std::vector<SessionDocument> SessionManager::GetTrackedDocuments() const { return _impl->GetTrackedDocuments(); }
const SessionDocument* SessionManager::GetDocument(const SessionDocId& id) const { return _impl->GetDocument(id); }

bool SessionManager::RequestBackup(const SessionDocId& id, BackupTrigger trigger) {
    return _impl->RequestBackup(id, trigger);
}

void SessionManager::TriggerAutoSaveTickForTests() { _impl->TriggerAutoSaveTickForTests(); }
void SessionManager::PinBackupClockForTests(int64_t ms) { _impl->PinBackupClockForTests(ms); }
void SessionManager::SetLockReleasedHookForTests(std::function<void()> hook) { _impl->SetLockReleasedHookForTests(std::move(hook)); }

void SessionManager::SetOnChange(OnChangeCallback cb) { _impl->SetOnChange(std::move(cb)); }

// SessionManagerRegistry

struct SessionManagerRegistry::Impl {
    std::unordered_map<SessionManagerId, std::unique_ptr<SessionManager>> sessions;
    uint64_t nextSeq = 1;
};

SessionManagerRegistry::SessionManagerRegistry() : _impl(std::make_unique<Impl>()) {}
SessionManagerRegistry::~SessionManagerRegistry() = default;

SessionManager* SessionManagerRegistry::Create(const SessionManagerOptions& options,
                                                TaskQueue* taskQueue) {
    if (!_impl) return nullptr;
    SessionManagerId id = "session-" + std::to_string(_impl->nextSeq++);
    auto mgr = SessionManager::Create(id, options, taskQueue);
    if (!mgr) return nullptr;
    SessionManager* raw = mgr.get();
    _impl->sessions[id] = std::move(mgr);
    return raw;
}

SessionManager* SessionManagerRegistry::Register(std::unique_ptr<SessionManager> mgr) {
    if (!_impl || !mgr) return nullptr;
    SessionManagerId id = mgr->Id();
    if (id.empty()) return nullptr;
    if (_impl->sessions.find(id) != _impl->sessions.end()) return nullptr;
    SessionManager* raw = mgr.get();
    _impl->sessions[id] = std::move(mgr);
    return raw;
}

SessionManager* SessionManagerRegistry::Get(const SessionManagerId& id) {
    if (!_impl) return nullptr;
    auto it = _impl->sessions.find(id);
    return it == _impl->sessions.end() ? nullptr : it->second.get();
}

const SessionManager* SessionManagerRegistry::Get(const SessionManagerId& id) const {
    if (!_impl) return nullptr;
    auto it = _impl->sessions.find(id);
    return it == _impl->sessions.end() ? nullptr : it->second.get();
}

bool SessionManagerRegistry::Release(const SessionManagerId& id) {
    if (!_impl) return false;
    auto it = _impl->sessions.find(id);
    if (it == _impl->sessions.end()) return false;
    _impl->sessions.erase(it);
    return true;
}

void SessionManagerRegistry::ForEach(const std::function<void(SessionManager&)>& fn) {
    if (!_impl || !fn) return;
    for (auto& kv : _impl->sessions) {
        if (kv.second) fn(*kv.second);
    }
}

size_t SessionManagerRegistry::Size() const {
    return _impl ? _impl->sessions.size() : 0;
}

} // namespace magerie
