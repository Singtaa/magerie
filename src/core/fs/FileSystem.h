#pragma once

#include <string>
#include <vector>
#include <functional>
#include <variant>
#include <cstdint>
#include <memory>

#include "fs/Volume.h"

namespace magerie {

// File statistics - matches js/src/fs/types.ts FileStats
struct FileStats {
    std::string name;
    std::string path;       // Absolute path
    bool isDirectory;
    bool isFile;
    uint64_t size;          // Bytes (0 for directories)
    uint64_t createdAt;     // Unix timestamp ms
    uint64_t modifiedAt;    // Unix timestamp ms
    uint32_t mode = 0;      // POSIX permission bits (st_mode & 07777); 0 on Windows (ACLs)
};

// What a file held when it was read, for IFileSystem::UpdateFileIfUnchanged:
// its bytes, or that nothing was there.
struct FileSnapshot {
    bool existed = false;
    std::string content;
};

// Outcome of IFileSystem::WriteFileAtomic.
enum class AtomicWriteOutcome {
    Written,   // `path` now holds the new content
    Exists,    // exclusive write: `path` already existed and was left untouched
};

// Outcome of IFileSystem::PublishFile.
struct PublishOutcome {
    std::string path;        // where the file is now
    bool keptAside = false;  // not at the destination, which could not be replaced
};

// "<dir>/<stem> (n)<ext>" for "<dir>/<stem><ext>": where PublishFile keeps a
// file whose destination it could not replace (n from 2).
std::string KeptAsidePath(const std::string& finalPath, int n);

// An exclusive lock on a file, held by this object and released when it is
// destroyed (IFileSystem::TryLockFile). The OS also releases it when the
// process ends, however it ends, which is what makes it a liveness signal:
// a lock anyone can take belongs to nobody alive (#734).
class FileLock {
public:
    virtual ~FileLock() = default;
};

// Error codes - matches js/src/fs/types.ts FSErrorCode
enum class FSErrorCode {
    NotFound,           // Path doesn't exist
    Permission,         // No permission to access
    IsDirectory,        // Expected file, got directory
    NotDirectory,       // Expected directory, got file
    AlreadyExists,      // Path already exists
    NotEmpty,           // Directory not empty (for delete)
    InvalidPath,        // Malformed path
    Unknown             // Other errors
};

// Error structure - matches js/src/fs/types.ts FSError
struct FSError {
    FSErrorCode code;
    std::string message;
    std::string path;
};

// Result type for operations that can fail
template<typename T>
using FSResult = std::variant<T, FSError>;

// Helper to create success result
template<typename T>
FSResult<T> FSSuccess(T value) {
    return value;
}

// Helper to create error result
template<typename T>
FSResult<T> FSFailure(FSErrorCode code, const std::string& message, const std::string& path = "") {
    return FSError{code, message, path};
}

// Void success type
struct FSVoid {};

// Watch event types
enum class WatchEventType {
    Create,
    Modify,
    Delete,
    Rename
};

// Watch event
struct WatchEvent {
    WatchEventType type;
    std::string path;
    std::string oldPath;    // For rename events
};

// Watch callback
using WatchCallback = std::function<void(const WatchEvent&)>;

// Watch handle for unsubscribing
using WatchHandle = uint64_t;

// Read directory options
struct ReadDirOptions {
    bool includeHidden = false;
    bool recursive = false;
    int maxDepth = -1;  // -1 = unlimited
};

// Default ignore patterns for file watching
// These are common directories/files that generate many events but are rarely useful
inline const std::vector<std::string> DEFAULT_IGNORE_PATTERNS = {
    ".git",
    ".git/**",
    "node_modules",
    "node_modules/**",
    ".DS_Store",
    "Thumbs.db",
    "*.swp",
    "*.tmp",
    "*~",
    ".idea",
    ".idea/**",
    ".vscode",
    ".vscode/**",
    "__pycache__",
    "__pycache__/**",
    "*.pyc",
    ".Trash",
    ".Trash/**",
};

// Watch options
struct WatchOptions {
    bool recursive = false;
    int debounceMs = 500;
    std::vector<std::string> ignorePatterns = DEFAULT_IGNORE_PATTERNS;
};

// Check if a path matches any of the ignore patterns
// Supports glob patterns: * (any chars except /), ** (any chars including /)
bool MatchesIgnorePattern(const std::string& path,
                          const std::vector<std::string>& patterns);

// Check if a path component (filename or dirname) matches a pattern
bool MatchesGlobPattern(const std::string& text, const std::string& pattern);

// Abstract file system interface
class IFileSystem {
public:
    virtual ~IFileSystem() = default;

    // Reading

    // Check if path exists
    virtual bool Exists(const std::string& path) = 0;

    // Get file/directory stats
    virtual FSResult<FileStats> Stat(const std::string& path) = 0;

    // Read directory contents
    virtual FSResult<std::vector<FileStats>> ReadDir(const std::string& path,
                                                      const ReadDirOptions& options = {}) = 0;

    // Up to `length` bytes of `path` from `offset`: fewer at its end, none
    // past it. Opened shared for read, write and delete, so a reader never
    // blocks a replace on a share. The working copy reads a document's
    // SQLite header this way.
    virtual FSResult<std::vector<uint8_t>> ReadFileRange(const std::string& path, uint64_t offset, size_t length) = 0;

    // Read file contents as string (UTF-8)
    virtual FSResult<std::string> ReadFile(const std::string& path) = 0;

    // Read file contents as binary
    virtual FSResult<std::vector<uint8_t>> ReadFileBuffer(const std::string& path) = 0;

    // Writing

    // Write string to file (creates if doesn't exist, overwrites if does)
    virtual FSResult<FSVoid> WriteFile(const std::string& path, const std::string& content) = 0;

    // Write binary to file
    virtual FSResult<FSVoid> WriteFileBuffer(const std::string& path,
                                              const std::vector<uint8_t>& content) = 0;

    // Create directory (creates parent directories if needed)
    virtual FSResult<FSVoid> Mkdir(const std::string& path) = 0;

    // Write `content` to `path` so no reader ever sees a partial, or briefly
    // world-readable, file: a fresh temp file in the same directory (exclusive
    // create, never following a symlink) at POSIX `mode` (exactly, whatever the
    // umask; Windows: an owner + SYSTEM protected DACL, `mode` ignored),
    // flushed to disk, then renamed over `path`. `exclusive`: never replace an
    // existing `path` (returns Exists), for minting a secret exactly once when
    // two processes race. For credentials and anything a helper reads.
    virtual FSResult<AtomicWriteOutcome> WriteFileAtomic(const std::string& path,
                                                         const std::string& content,
                                                         int mode, bool exclusive) = 0;

    // Replace a file a person may manage themselves (settings.json, #871) so
    // a kill at any point leaves the old content or the new, never a mix:
    // a temp file beside the real one, flushed, then one replace (on Windows
    // waiting out a holder, #866). It keeps what the file is: a symlink at
    // `path` (a dotfiles repo) stays a link and its target is replaced, and
    // the target keeps its permissions (POSIX mode; Windows: an access list
    // of its own); a new file gets what a plain write gives it. Credentials
    // and helper scripts use WriteFileAtomic, which does neither.
    virtual FSResult<FSVoid> UpdateFileAtomic(const std::string& path, const std::string& content) = 0;

    // UpdateFileAtomic for a read-edit-write of a file someone else also
    // writes (Codex's config.toml, Codex review high 2): the replace happens
    // only while the file still holds `before`. The check runs after the temp
    // file is written, just before the replace, and again after it on the
    // file the replace displaced (an atomic swap on macOS, ReplaceFileW's
    // backup on Windows), so an edit made since the read is never lost.
    // False, nothing of ours left in place: it changed; read it again and
    // redo the edit. A write the recovery cannot put back is kept beside the
    // file (.magerie-kept-<pid>-<n>) and named in the error, never deleted.
    // The window left: a writer holding the file open from before the
    // replace, writing into it after, for as long as it holds it
    // (fs/README.md).
    virtual FSResult<bool> UpdateFileIfUnchanged(const std::string& path, const std::string& content,
                                                 const FileSnapshot& before) = 0;

    // Create `path` holding `content` only when nothing is there yet: one
    // exclusive create (POSIX O_CREAT | O_EXCL; Windows CREATE_NEW), with no
    // temp file and no rename, so on a network share the server decides. That
    // holds between a Windows client and a process on the Mac, where SQLite's
    // locks do not.
    // False when something is already at `path`, or (Windows) a deleted
    // file's name there is still delete-pending, refused like one (#1117).
    // Plain permissions (0644; Windows: what the folder gives), so another
    // machine's account can read it. On Windows a refused create asks the
    // server past the SMB client's cache, which keeps a name another machine
    // deleted for 9-14 s, and
    // creates again when the server says it is gone. `hidden`: Windows sets
    // the hidden attribute too (a POSIX name that starts with "." is hidden
    // already). For the document's owner file.
    virtual FSResult<bool> CreateExclusive(const std::string& path, const std::string& content, bool hidden) = 0;

    // Write `content` over `path` in place: the same file opened, written from
    // the start and cut to length, never a temp file or a rename, so the name
    // is never briefly missing and a share's server stamps the modified time
    // with its own clock. `create`: make it when absent; otherwise an absent
    // file is NotFound. `hidden`: a file it makes gets the hidden attribute
    // on Windows, as CreateExclusive's does; one already there keeps its own.
    // Never refused for a hidden file (Windows refuses a plain write onto one,
    // #928). A reader can see it part-written. For the owner file's heartbeat
    // and a take-over.
    virtual FSResult<FSVoid> OverwriteInPlace(const std::string& path, const std::string& content, bool create, bool hidden) = 0;

    // Create `path` if absent and restrict it to its owner (0700; Windows: an
    // owner + SYSTEM protected DACL, inherited by what is created inside).
    // Refuses a symlink or reparse point.
    virtual FSResult<FSVoid> EnsurePrivateDir(const std::string& path) = 0;

    // Put a finished temp file in place at `finalPath` (#872): one replace,
    // never a delete first, so what is at `finalPath` survives a publish that
    // fails. On Windows a replace another handle blocks waits it out
    // (kHeldFileWaitMs, #866). A destination still not replaceable (held
    // longer, a folder) is left as it was and the file is kept beside it as
    // KeptAsidePath(finalPath, 2), (3), ..., or where it is when no such name
    // can be taken: the file is never lost. An error only when `tmpPath` is
    // gone.
    virtual FSResult<PublishOutcome> PublishFile(const std::string& tmpPath, const std::string& finalPath) = 0;

    // Copy one file's bytes to `destPath`, replacing a file there: a clone
    // where the volume can (APFS: instant, blocks shared until written), else
    // a copy. `progress(done, total)` is called on this thread as it goes, and
    // returning false stops the copy (the destination is deleted; the result
    // is an error). `flush`: the destination reaches stable storage before
    // this returns (on a share, the server has it). Metadata is not promised
    // either way (a clone keeps the source's permissions).
    // For the working copy, whose documents can be a gigabyte.
    virtual FSResult<FSVoid> CopyFileData(const std::string& srcPath, const std::string& destPath,
                                          const std::function<bool(uint64_t done, uint64_t total)>& progress,
                                          bool flush) = 0;

    // Replace `finalPath` with `tmpPath` in one rename, never a delete first,
    // waiting out a holder as PublishFile does (Windows, kHeldFileWaitMs).
    // Unlike PublishFile it never keeps the file anywhere else: a destination
    // it cannot replace is an error, and `tmpPath` stays where it is. The
    // working copy's copy-back lands this way.
    // Not "ReplaceFile": <windows.h> defines that as ReplaceFileW.
    virtual FSResult<FSVoid> RenameOver(const std::string& tmpPath, const std::string& finalPath) = 0;

    // Modifying

    // Rename/move file or directory. A file replaces a file at `newPath` on
    // every platform (POSIX rename); a directory onto an existing name is
    // refused on Windows, so a caller clears that first.
    virtual FSResult<FSVoid> Rename(const std::string& oldPath, const std::string& newPath) = 0;

    // Copy file or directory
    virtual FSResult<FSVoid> Copy(const std::string& srcPath, const std::string& destPath) = 0;

    // Delete file or empty directory
    virtual FSResult<FSVoid> Delete(const std::string& path) = 0;

    // Delete directory and all contents (recursive)
    virtual FSResult<FSVoid> DeleteRecursive(const std::string& path) = 0;

    // Locking

    // Take an exclusive lock on `path` (created if missing) without
    // waiting. nullptr when anyone else holds it: another process, or
    // another lock in this one (the lock belongs to the open file, not to
    // the process). Held until the returned object is destroyed, or the
    // process ends. Advisory: it does not stop anyone reading or writing
    // the file. The handle is not inherited by child processes. (#734)
    virtual std::unique_ptr<FileLock> TryLockFile(const std::string& path) = 0;

    // Watching

    // Watch path for changes, returns handle for unsubscribing
    virtual WatchHandle Watch(const std::string& path,
                              WatchCallback callback,
                              const WatchOptions& options = {}) = 0;

    // Stop watching
    virtual void Unwatch(WatchHandle handle) = 0;

    // Path Utilities

    // Join path segments
    virtual std::string Join(const std::vector<std::string>& segments) = 0;

    // Get directory name from path
    virtual std::string Dirname(const std::string& path) = 0;

    // Get file name from path
    virtual std::string Basename(const std::string& path) = 0;

    // Get file extension (including dot)
    virtual std::string Extname(const std::string& path) = 0;

    // Resolve relative path to absolute
    virtual std::string Resolve(const std::string& path) = 0;

    // What a symbolic link at `path` names, as written in it (relative to
    // the link's folder or absolute), whether or not that is there; "" when
    // `path` is not a link. Windows reads a junction too. A path policy
    // judges a link that leads nowhere by where it would lead.
    virtual std::string ReadLink(const std::string& path) = 0;

    // Get platform-specific path separator
    virtual std::string Separator() const = 0;

    // Get home directory
    virtual std::string HomeDir() const = 0;

    // Get temp directory
    virtual std::string TempDir() const = 0;

    // The running app bundle's identifier (macOS: CFBundleIdentifier, e.g.
    // com.magerie.app.dev). "" where there is none: Windows, a unit-test
    // binary outside a bundle. Read by runtime/AppDataDir to tell a staged
    // build (the real id) from every other dev launch.
    virtual std::string BundleIdentifier() const { return std::string{}; }

    // This machine's name as its OS gives it (macOS: the Computer Name, e.g.
    // "Ana’s MacBook Pro (2)"; Windows: the DNS host name, e.g. "Workstation"),
    // as UTF-8. "" when unknown. The document's owner file names it.
    virtual std::string MachineName() const { return std::string{}; }

    // What kind of volume `path` is on, asked of the nearest folder that
    // exists (a Save As target need not yet): the rule in Volume.h. A path
    // through a symbolic link is judged where the link leads. Unknown when the
    // OS cannot say.
    virtual VolumeKind VolumeOf(const std::string& path) = 0;

    // Absolute path to the app bundle's Resources directory (macOS:
    // `Magerie.app/Contents/Resources`; Windows: `<exe-dir>/Resources`).
    // Locates assets copied in at build time (`assets/mal/library.mage`,
    // `assets/brush-shapes/*`, the metallib, etc.) when the binary is
    // launched from outside the project root
    // (Launchpad / Finder / Dock / `open Magerie.app`), where CWD is `/`
    // and relative paths don't resolve.
    //
    // Returns "" if the binary isn't running inside an app bundle (e.g.
    // a unit-test harness with no NSBundle). Callers should treat empty
    // as "fall back to CWD-relative search."
    virtual std::string BundleResourceDir() const = 0;

    // Leave the folder `path`, and everything under it, out of the user's
    // backups (#957). macOS: Time Machine's NSURLIsExcludedFromBackupKey,
    // which survives, covers the subtree and costs nothing when already set.
    // False when the OS refused. Windows: nothing to set, true. File
    // History's default folders and OneDrive's known-folder backup (Desktop,
    // Documents, Pictures) leave out a folder at the profile root, where the
    // session root lives (AppData::SessionRoot).
    virtual bool ExcludeFromBackup(const std::string& path) { (void)path; return true; }

    // Whether backups leave `path` out: it, or a folder above it, carries
    // ExcludeFromBackup's flag (tests read it back). False where the platform
    // has no such flag, even after ExcludeFromBackup returned true.
    virtual bool IsExcludedFromBackup(const std::string& path) { (void)path; return false; }
};

// The process's file system: the one spelling of PlatformServices'
// fileSystem (runtime/PlatformServices.h). Fails loudly before the entry
// point installs the services.
IFileSystem& GetFileSystem();

// Test seam: a process killed partway through a write. Arms the NEXT
// WriteFile or WriteFileAtomic whose path ends with `pathSuffix` to put down
// only its first `bytes` bytes, where a kill would leave them, then fail:
// WriteFile truncates the destination itself; WriteFileAtomic leaves its
// temp file and never renames it over the destination. One shot; an empty
// suffix disarms. The platform write paths call TakeWriteInterrupt.
void InterruptNextWriteForTests(const std::string& pathSuffix, size_t bytes);
// True while an interrupt is armed and has not fired yet.
bool WriteInterruptArmed();

// Test seam: someone else's write landing in UpdateFileIfUnchanged's last
// window, after its final compare and before its replace (Codex review
// high 2). The hook runs once with the real file's path, then disarms; null
// disarms. The platform replace paths call RunBeforeReplaceForTests.
void SetBeforeReplaceForTests(std::function<void(const std::string& target)> hook);
void RunBeforeReplaceForTests(const std::string& target);
// The same in the recovery's window: after the replace found someone's
// write in the file it displaced, before Magerie puts that write back.
void SetBeforeRestoreForTests(std::function<void(const std::string& target)> hook);
void RunBeforeRestoreForTests(const std::string& target);
// Both armed at once with plain appends ("" leaves one unarmed): the next
// UpdateFileIfUnchanged meets `beforeReplace` appended to the file after its
// final compare, and `beforeRestore` appended to the file in its recovery;
// `deleteBeforeRestore`: the file deleted there instead (round 4).
// JS: magerie.fs._raceNextReplaceForTests.
void RaceNextReplaceForTests(const std::string& beforeReplace, const std::string& beforeRestore,
                             bool deleteBeforeRestore = false);
// The byte count to stop at when this write is the interrupted one (and
// disarms), else -1.
int64_t TakeWriteInterrupt(const std::string& path);

// How long a write on Windows waits out another handle holding its file
// (#866). A replace fails while any other handle has the target open,
// whatever its share mode; a plain write fails while one does not share
// writes; a rename while one does not share deletes. Antivirus, the search
// indexer, a backup tool or the magerie CLI hold a file for milliseconds,
// so WindowsFileSystem tries such a write or rename again (1 ms later, then
// 2, 4, ...) for up to this long, logging each blocked try. Not a delete:
// Stop deletes a dir while this process still holds its draft open.
//
// Measured (#866; probe on branch diag/866-replace-holds, never merged;
// Defender on; Get-Content, Node and .NET readers looping): blocked replace
// max 6.3 ms; blocked plain write max 16 ms, one outlier 145 ms (reader
// descheduled mid-hold); p99.9 under 3 ms; Defender alone blocked 8 of 50690
// replaces, each under 2 ms. 250 ms covers the outlier; a typical blocked
// write costs 1-2 ms. A caller that must not lose a longer-held write
// (AgentRuntimeFile, #857) keeps trying through the same writes.
constexpr int kHeldFileWaitMs = 250;

// Test seam (#866): another program reading `path`. Opens it for reading
// with `share` ("read", "readwrite" or "readwritedelete": the share modes of
// .NET's ReadAllText, PowerShell's Get-Content and Node's readFileSync) and
// closes it `releaseAfterMs` later on another thread, so a write made now
// meets the hold and can see it end. Windows only: elsewhere no reader
// blocks a write, and it returns false; false too when the file cannot be
// opened.
bool HoldFileForTests(const std::string& path, const std::string& share, int releaseAfterMs);

// Test seam (#871): a symbolic link at `link` to `target`, as a person who
// keeps a file in a dotfiles repo makes. False when it cannot be made (on
// Windows without Developer Mode or the privilege).
bool SymlinkForTests(const std::string& target, const std::string& link);

// Test seam: a junction at `link` to the folder `target` (absolute), which
// Windows makes with no privilege, so a folder-link case runs on a box
// without Developer Mode. False elsewhere, which has none.
bool JunctionForTests(const std::string& target, const std::string& link);

// Test seam (#939): the open asking DELETE access that CreateExclusive makes
// when its create is refused (WindowsFileSystem.cpp, GoneOnServer) keeps its
// handle `ms` before it closes it (0: at once, as the product does), so a
// read or a release of the file meanwhile meets it. Windows only: elsewhere no
// such open is made, and it returns false.
bool HoldDeleteProbesForTests(int ms);
// How many of those opens are holding their handle now (0 off Windows).
int DeleteProbesHeldForTests();

// Test seam (#1117): another program deletes `path` and keeps its handle open
// `releaseAfterMs` on another thread. The delete is the classic one (the file
// goes when its last handle closes), so until then the name is delete-pending:
// gone to a read, refused to a create (ERROR_ACCESS_DENIED, NT status
// STATUS_DELETE_PENDING). On NTFS that window is a delete's own few
// microseconds (DeleteFileW deletes POSIX-style there); on a volume without
// POSIX deletes (FAT, exFAT, an SMB share) it lasts while anyone has the file
// open. Windows only: elsewhere a deleted name is free at once, and it returns
// false; false too when the file cannot be opened or marked.
bool DeletePendingForTests(const std::string& path, int releaseAfterMs);

} // namespace magerie
