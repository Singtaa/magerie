#include "platform/apple/shared/AppleFileSystem.h"
#include <algorithm>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <sys/stat.h>
#include <dirent.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/mount.h>
#include <sys/param.h>
#include <cerrno>
#include <copyfile.h>
#include <sys/clonefile.h>
#include <pwd.h>
#include <dispatch/dispatch.h>
#import <Foundation/Foundation.h>
#import <SystemConfiguration/SystemConfiguration.h>

namespace magerie {

// No reader blocks a write here: rename(2) replaces a file whoever has it
// open, and opens never share-deny (FileSystem.h, #866).
bool HoldFileForTests(const std::string&, const std::string&, int) { return false; }

bool SymlinkForTests(const std::string& target, const std::string& link) {
    return symlink(target.c_str(), link.c_str()) == 0;
}

// Junctions are Windows'.
bool JunctionForTests(const std::string&, const std::string&) { return false; }

// No open here asks DELETE access: O_EXCL needs no probe past a cache.
bool HoldDeleteProbesForTests(int) { return false; }
int DeleteProbesHeldForTests() { return 0; }

// unlink(2) frees the name at once, whoever has the file open.
bool DeletePendingForTests(const std::string&, int) { return false; }

AppleFileSystem::AppleFileSystem() = default;

AppleFileSystem::~AppleFileSystem() {
    // Clean up all watches
    std::lock_guard<std::mutex> lock(_watchMutex);
    for (auto& [handle, data] : _watches) {
        FSEventStreamStop(data.stream);
        FSEventStreamInvalidate(data.stream);
        FSEventStreamRelease(data.stream);
    }
    _watches.clear();
}

FSError AppleFileSystem::ErrnoToFSError(int err, const std::string& path) {
    FSErrorCode code;
    std::string message;

    switch (err) {
        case ENOENT:
            code = FSErrorCode::NotFound;
            message = "Path not found";
            break;
        case EACCES:
        case EPERM:
            code = FSErrorCode::Permission;
            message = "Permission denied";
            break;
        case EISDIR:
            code = FSErrorCode::IsDirectory;
            message = "Is a directory";
            break;
        case ENOTDIR:
            code = FSErrorCode::NotDirectory;
            message = "Not a directory";
            break;
        case EEXIST:
            code = FSErrorCode::AlreadyExists;
            message = "Already exists";
            break;
        case ENOTEMPTY:
            code = FSErrorCode::NotEmpty;
            message = "Directory not empty";
            break;
        case EINVAL:
            code = FSErrorCode::InvalidPath;
            message = "Invalid path";
            break;
        default:
            code = FSErrorCode::Unknown;
            message = strerror(err);
            break;
    }

    return FSError{code, message, path};
}

bool AppleFileSystem::Exists(const std::string& path) {
    struct stat st;
    return stat(path.c_str(), &st) == 0;
}

FSResult<FileStats> AppleFileSystem::Stat(const std::string& path) {
    struct stat st;
    if (stat(path.c_str(), &st) != 0) {
        return ErrnoToFSError(errno, path);
    }

    FileStats stats;
    stats.path = path;
    stats.name = Basename(path);
    stats.isDirectory = S_ISDIR(st.st_mode);
    stats.isFile = S_ISREG(st.st_mode);
    stats.size = static_cast<uint64_t>(st.st_size);
    // Convert to milliseconds
    stats.createdAt = static_cast<uint64_t>(st.st_birthtimespec.tv_sec) * 1000 +
                      static_cast<uint64_t>(st.st_birthtimespec.tv_nsec) / 1000000;
    stats.modifiedAt = static_cast<uint64_t>(st.st_mtimespec.tv_sec) * 1000 +
                       static_cast<uint64_t>(st.st_mtimespec.tv_nsec) / 1000000;
    stats.mode = static_cast<uint32_t>(st.st_mode & 07777);

    return stats;
}

FSResult<std::vector<FileStats>> AppleFileSystem::ReadDir(const std::string& path,
                                                           const ReadDirOptions& options) {
    DIR* dir = opendir(path.c_str());
    if (!dir) {
        return ErrnoToFSError(errno, path);
    }

    std::vector<FileStats> entries;
    struct dirent* entry;

    while ((entry = readdir(dir)) != nullptr) {
        std::string name = entry->d_name;

        // Skip . and ..
        if (name == "." || name == "..") continue;

        // Skip hidden files unless requested
        if (!options.includeHidden && name[0] == '.') continue;

        std::string fullPath = Join({path, name});
        auto statResult = Stat(fullPath);

        if (std::holds_alternative<FileStats>(statResult)) {
            auto& stats = std::get<FileStats>(statResult);
            entries.push_back(stats);

            // Recurse into directories if requested
            if (options.recursive && stats.isDirectory) {
                int depth = options.maxDepth;
                if (depth != -1) depth--;

                if (depth != 0) {
                    ReadDirOptions subOptions = options;
                    subOptions.maxDepth = depth;

                    auto subResult = ReadDir(fullPath, subOptions);
                    if (std::holds_alternative<std::vector<FileStats>>(subResult)) {
                        auto& subEntries = std::get<std::vector<FileStats>>(subResult);
                        entries.insert(entries.end(), subEntries.begin(), subEntries.end());
                    }
                }
            }
        }
    }

    closedir(dir);

    // Sort: directories first, then alphabetically
    std::sort(entries.begin(), entries.end(), [](const FileStats& a, const FileStats& b) {
        if (a.isDirectory != b.isDirectory) {
            return a.isDirectory > b.isDirectory;
        }
        return a.name < b.name;
    });

    return entries;
}

FSResult<std::string> AppleFileSystem::ReadFile(const std::string& path) {
    // Check if it's a directory
    struct stat st;
    if (stat(path.c_str(), &st) != 0) {
        return ErrnoToFSError(errno, path);
    }
    if (S_ISDIR(st.st_mode)) {
        return FSError{FSErrorCode::IsDirectory, "Cannot read directory as file", path};
    }

    FILE* file = fopen(path.c_str(), "r");
    if (!file) {
        return ErrnoToFSError(errno, path);
    }

    fseek(file, 0, SEEK_END);
    long size = ftell(file);
    fseek(file, 0, SEEK_SET);

    std::string content(size, '\0');
    size_t read = fread(&content[0], 1, size, file);
    fclose(file);

    content.resize(read);
    return content;
}

FSResult<std::vector<uint8_t>> AppleFileSystem::ReadFileBuffer(const std::string& path) {
    // Check if it's a directory
    struct stat st;
    if (stat(path.c_str(), &st) != 0) {
        return ErrnoToFSError(errno, path);
    }
    if (S_ISDIR(st.st_mode)) {
        return FSError{FSErrorCode::IsDirectory, "Cannot read directory as file", path};
    }

    FILE* file = fopen(path.c_str(), "rb");
    if (!file) {
        return ErrnoToFSError(errno, path);
    }

    fseek(file, 0, SEEK_END);
    long size = ftell(file);
    fseek(file, 0, SEEK_SET);

    std::vector<uint8_t> content(size);
    size_t read = fread(content.data(), 1, size, file);
    fclose(file);

    content.resize(read);
    return content;
}

FSResult<FSVoid> AppleFileSystem::WriteFile(const std::string& path, const std::string& content) {
    // Create parent directories if needed
    std::string parent = Dirname(path);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return std::get<FSError>(result);
        }
    }

    FILE* file = fopen(path.c_str(), "w");
    if (!file) {
        return ErrnoToFSError(errno, path);
    }

    // Test seam (InterruptNextWriteForTests): a kill mid-write leaves the
    // destination itself truncated.
    if (const int64_t cut = TakeWriteInterrupt(path); cut >= 0) {
        fwrite(content.data(), 1, std::min(static_cast<size_t>(cut), content.size()), file);
        fclose(file);
        return FSError{FSErrorCode::Unknown, "Write interrupted (test)", path};
    }

    size_t written = fwrite(content.data(), 1, content.size(), file);
    fclose(file);

    if (written != content.size()) {
        return FSError{FSErrorCode::Unknown, "Failed to write all data", path};
    }

    return FSVoid{};
}

FSResult<FSVoid> AppleFileSystem::WriteFileBuffer(const std::string& path,
                                                   const std::vector<uint8_t>& content) {
    // Create parent directories if needed
    std::string parent = Dirname(path);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return std::get<FSError>(result);
        }
    }

    FILE* file = fopen(path.c_str(), "wb");
    if (!file) {
        return ErrnoToFSError(errno, path);
    }

    size_t written = fwrite(content.data(), 1, content.size(), file);
    fclose(file);

    if (written != content.size()) {
        return FSError{FSErrorCode::Unknown, "Failed to write all data", path};
    }

    return FSVoid{};
}

FSResult<FSVoid> AppleFileSystem::Mkdir(const std::string& path) {
    // Create parent directories recursively
    std::string parent = Dirname(path);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return result;
        }
    }

    if (mkdir(path.c_str(), 0755) != 0) {
        if (errno == EEXIST) {
            // Already exists, check if it's a directory
            struct stat st;
            if (stat(path.c_str(), &st) == 0 && S_ISDIR(st.st_mode)) {
                return FSVoid{};
            }
        }
        return ErrnoToFSError(errno, path);
    }

    return FSVoid{};
}

namespace {

// A fresh name beside `target`, in the SAME directory so the final rename or
// link never crosses a filesystem. O_EXCL + O_NOFOLLOW: a pre-planted file
// or symlink at the temp name is refused, never written through. The open
// fd, or -1 with errno set (EEXIST: no free name).
int OpenTempBeside(const std::string& target, mode_t perms, std::string& tmp) {
    for (int attempt = 0; attempt < 8; ++attempt) {
        tmp = target + ".tmp-" + std::to_string(getpid()) + "-" + std::to_string(arc4random());
        const int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, perms);
        if (fd >= 0 || errno != EEXIST) return fd;
    }
    errno = EEXIST;
    return -1;
}

constexpr int kWriteInterrupted = -1;

// All of `content` into the temp file, flushed to disk and closed: 0, or
// the errno with the temp file removed. The write seam for `path`
// (InterruptNextWriteForTests) stops it partway where a kill before the
// rename would, leaving the temp file and the destination as it was:
// kWriteInterrupted.
int FillTemp(int fd, const std::string& tmp, const std::string& path, const std::string& content) {
    if (const int64_t cut = TakeWriteInterrupt(path); cut >= 0) {
        ssize_t n = write(fd, content.data(), std::min(static_cast<size_t>(cut), content.size()));
        (void)n;
        close(fd);
        return kWriteInterrupted;
    }
    const char* data = content.data();
    size_t left = content.size();
    while (left > 0) {
        ssize_t n = write(fd, data, left);
        if (n < 0) {
            if (errno == EINTR) continue;
            const int e = errno;
            close(fd);
            unlink(tmp.c_str());
            return e;
        }
        data += n;
        left -= static_cast<size_t>(n);
    }
    if (fsync(fd) != 0 || close(fd) != 0) {
        const int e = errno;
        unlink(tmp.c_str());
        return e;
    }
    return 0;
}

}  // namespace

FSResult<AtomicWriteOutcome> AppleFileSystem::WriteFileAtomic(const std::string& path,
                                                              const std::string& content,
                                                              int mode, bool exclusive) {
    const mode_t perms = static_cast<mode_t>(mode) & 07777;
    std::string tmp;
    const int fd = OpenTempBeside(path, perms, tmp);
    if (fd < 0) {
        if (errno == EEXIST) return FSError{FSErrorCode::Unknown, "No free temp name for an atomic write", path};
        return ErrnoToFSError(errno, tmp);
    }
    // open() applied the umask; set the mode exactly.
    fchmod(fd, perms);
    if (const int e = FillTemp(fd, tmp, path, content); e != 0) {
        if (e == kWriteInterrupted) return FSError{FSErrorCode::Unknown, "Write interrupted (test)", path};
        return ErrnoToFSError(e, path);
    }

    if (exclusive) {
        // link() refuses an existing target: of two racing writers exactly
        // one creates `path`; the other sees Exists and reads the winner's.
        int rc = link(tmp.c_str(), path.c_str());
        int e = errno;
        unlink(tmp.c_str());
        if (rc == 0) return AtomicWriteOutcome::Written;
        if (e == EEXIST) return AtomicWriteOutcome::Exists;
        return ErrnoToFSError(e, path);
    }
    // rename() replaces a symlink at `path` rather than writing through it.
    if (rename(tmp.c_str(), path.c_str()) != 0) {
        int e = errno;
        unlink(tmp.c_str());
        return ErrnoToFSError(e, path);
    }
    return AtomicWriteOutcome::Written;
}

FSResult<FSVoid> AppleFileSystem::UpdateFileAtomic(const std::string& path, const std::string& content) {
    auto r = ReplaceAtomic(path, content, nullptr);
    if (auto* e = std::get_if<FSError>(&r)) return *e;
    return FSVoid{};
}

FSResult<bool> AppleFileSystem::UpdateFileIfUnchanged(const std::string& path, const std::string& content,
                                                      const FileSnapshot& before) {
    return ReplaceAtomic(path, content, &before);
}

FSResult<bool> AppleFileSystem::ReplaceAtomic(const std::string& path, const std::string& content,
                                              const FileSnapshot* before) {
    // The real file: a symlink at `path` stays a link and its target is what
    // is replaced (a dangling one: the file it names).
    std::string target = path;
    char resolved[PATH_MAX];
    if (realpath(path.c_str(), resolved)) {
        target = resolved;
    } else {
        char link[PATH_MAX];
        const ssize_t n = readlink(path.c_str(), link, sizeof(link) - 1);
        if (n > 0) {
            const std::string named(link, static_cast<size_t>(n));
            target = named[0] == '/' ? named : Dirname(path) + "/" + named;
        }
    }
    std::string parent = Dirname(target);
    if (!parent.empty() && !Exists(parent)) {
        auto made = Mkdir(parent);
        if (std::holds_alternative<FSError>(made)) return std::get<FSError>(made);
    }

    // The permissions the person left on it; a new file gets what a plain
    // write gives (0666 less the umask).
    struct stat st;
    const bool existed = stat(target.c_str(), &st) == 0;
    std::string tmp;
    const int fd = OpenTempBeside(target, 0666, tmp);
    if (fd < 0) {
        if (errno == EEXIST) return FSError{FSErrorCode::Unknown, "No free temp name for an atomic write", path};
        return ErrnoToFSError(errno, tmp);
    }
    if (existed) fchmod(fd, st.st_mode & 07777);
    if (const int e = FillTemp(fd, tmp, path, content); e != 0) {
        if (e == kWriteInterrupted) return FSError{FSErrorCode::Unknown, "Write interrupted (test)", path};
        return ErrnoToFSError(e, path);
    }
    // The last moment before the replace: still what the caller read?
    if (before) {
        struct stat now;
        bool same = false;
        if (stat(target.c_str(), &now) != 0) {
            same = !before->existed && errno == ENOENT;
        } else if (before->existed) {
            auto read = ReadFile(target);
            same = std::holds_alternative<std::string>(read) && std::get<std::string>(read) == before->content;
        }
        if (!same) {
            unlink(tmp.c_str());
            return false;
        }
        RunBeforeReplaceForTests(target);
        return SwapInIfUnchanged(tmp, target, content, *before, path);
    }
    if (rename(tmp.c_str(), target.c_str()) != 0) {
        const int e = errno;
        unlink(tmp.c_str());
        return ErrnoToFSError(e, path);
    }
    return true;
}

// A file Magerie cannot put back, moved to a name of its own beside
// `target` (`<target>.magerie-kept-<pid>-<n>`, never over a file there) and
// never deleted: the path it is now at (`from` itself when no name was free).
static std::string KeepBeside(const std::string& from, const std::string& target) {
    const std::string stem = target + ".magerie-kept-" + std::to_string(getpid()) + "-";
    for (int n = 0; n < 100; ++n) {
        const std::string name = stem + std::to_string(n);
        if (renamex_np(from.c_str(), name.c_str(), RENAME_EXCL) == 0) return name;
        if (errno != EEXIST) break;
    }
    return from;
}

static bool Holds(const FSResult<std::string>& read, const std::string& content) {
    return std::holds_alternative<std::string>(read) && std::get<std::string>(read) == content;
}

// The replace of UpdateFileIfUnchanged, checked after the fact (Codex
// re-review high 2): one atomic swap (renamex_np RENAME_SWAP) puts the new
// file in and leaves exactly the file it displaced at `tmp`; that is compared
// with what was read. A difference is someone's write landing between the
// last compare and the swap: swapped back, it stands, and the caller redoes
// its edit (false). A file that was not there goes in only while none is
// (RENAME_EXCL).
//
// The recovery deletes only a file holding Magerie's own new bytes or the
// bytes it read (round 3): any other write it cannot put back, one landing
// on Magerie's file before the swap back, or one the swap back could not
// return, is kept beside the file and named in the error. No second swap.
//
// What this cannot see: a writer that opened the file before the swap and
// writes into that open file after it, at any time until it closes it. Its
// bytes go to the displaced copy, which is deleted once it reads as `before`
// (its inode lives on while the writer holds it, unseen).
FSResult<bool> AppleFileSystem::SwapInIfUnchanged(const std::string& tmp, const std::string& target,
                                                  const std::string& content, const FileSnapshot& before,
                                                  const std::string& path) {
    if (!before.existed) {
        if (renamex_np(tmp.c_str(), target.c_str(), RENAME_EXCL) == 0) return true;
        const int e = errno;
        unlink(tmp.c_str());
        if (e == EEXIST) return false;
        return ErrnoToFSError(e, path);
    }
    if (renamex_np(tmp.c_str(), target.c_str(), RENAME_SWAP) != 0) {
        const int e = errno;
        unlink(tmp.c_str());
        // Gone since the compare: someone removed it. Theirs to have done.
        if (e == ENOENT) return false;
        return ErrnoToFSError(e, path);
    }
    if (Holds(ReadFile(tmp), before.content)) {
        unlink(tmp.c_str());
        return true;
    }
    // Someone's write was in its place: put it back.
    RunBeforeRestoreForTests(target);
    if (renamex_np(tmp.c_str(), target.c_str(), RENAME_SWAP) != 0) {
        const int e = errno;
        const std::string kept = KeepBeside(tmp, target);
        // The file was deleted after Magerie's write went in: the deletion
        // is the newest change and stands; the write before it is kept
        // beside, never brought back (round 4).
        if (e == ENOENT) {
            return FSError{FSErrorCode::Unknown, "The file was deleted while Magerie replaced it, so it stays deleted. "
                "A write that landed before that is kept at " + kept + ".", path};
        }
        return FSError{FSErrorCode::Unknown, std::string("A write landed while Magerie replaced the file, and putting it back failed (")
            + std::strerror(e) + "). Nothing is lost: that write is kept at " + kept + ".", path};
    }
    if (Holds(ReadFile(tmp), content)) {
        unlink(tmp.c_str());
        return false;
    }
    // A second write landed on Magerie's file before the swap back: the
    // first stands in the file, the second is kept beside it.
    const std::string kept = KeepBeside(tmp, target);
    return FSError{FSErrorCode::Unknown, "Two writes landed while Magerie replaced the file. Nothing is lost: one is in the file, the other is kept at "
        + kept + ". Merge them by hand.", path};
}

FSResult<FSVoid> AppleFileSystem::EnsurePrivateDir(const std::string& path) {
    struct stat st;
    if (lstat(path.c_str(), &st) != 0) {
        if (errno != ENOENT) return ErrnoToFSError(errno, path);
        std::string parent = Dirname(path);
        if (!parent.empty() && !Exists(parent)) {
            auto made = Mkdir(parent);
            if (std::holds_alternative<FSError>(made)) return made;
        }
        if (mkdir(path.c_str(), 0700) != 0 && errno != EEXIST) return ErrnoToFSError(errno, path);
        if (lstat(path.c_str(), &st) != 0) return ErrnoToFSError(errno, path);
    }
    if (S_ISLNK(st.st_mode)) {
        return FSError{FSErrorCode::Permission, "Refusing a symlink where a private directory belongs", path};
    }
    if (!S_ISDIR(st.st_mode)) {
        return FSError{FSErrorCode::NotDirectory, "Not a directory", path};
    }
    if ((st.st_mode & 07777) != 0700 && chmod(path.c_str(), 0700) != 0) {
        return ErrnoToFSError(errno, path);
    }
    return FSVoid{};
}

namespace {

// All of `content` written at the start of `fd`: 0, or the errno.
int WriteAllAt(int fd, const std::string& content) {
    const char* data = content.data();
    size_t left = content.size();
    off_t at = 0;
    while (left > 0) {
        const ssize_t n = pwrite(fd, data, left, at);
        if (n < 0) {
            if (errno == EINTR) continue;
            return errno;
        }
        data += n;
        at += n;
        left -= static_cast<size_t>(n);
    }
    return 0;
}

}  // namespace

FSResult<bool> AppleFileSystem::CreateExclusive(const std::string& path, const std::string& content, bool /*hidden*/) {
    const int fd = open(path.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
    if (fd < 0) {
        if (errno == EEXIST) return false;
        return ErrnoToFSError(errno, path);
    }
    // The umask does not narrow it: another machine's account reads it.
    (void)fchmod(fd, 0644);
    if (const int e = WriteAllAt(fd, content); e != 0) {
        close(fd);
        unlink(path.c_str());
        return ErrnoToFSError(e, path);
    }
    if (close(fd) != 0) {
        const int e = errno;
        unlink(path.c_str());
        return ErrnoToFSError(e, path);
    }
    return true;
}

FSResult<FSVoid> AppleFileSystem::OverwriteInPlace(const std::string& path, const std::string& content, bool create,
                                                   bool /*hidden*/) {
    const int flags = O_WRONLY | O_NOFOLLOW | O_CLOEXEC | (create ? O_CREAT : 0);
    const int fd = open(path.c_str(), flags, 0644);
    if (fd < 0) return ErrnoToFSError(errno, path);
    int e = WriteAllAt(fd, content);
    if (e == 0 && ftruncate(fd, static_cast<off_t>(content.size())) != 0) e = errno;
    if (close(fd) != 0 && e == 0) e = errno;
    if (e != 0) return ErrnoToFSError(e, path);
    return FSVoid{};
}

FSResult<PublishOutcome> AppleFileSystem::PublishFile(const std::string& tmpPath, const std::string& finalPath) {
    // rename(2) replaces a file in one step, whoever has it open (#872).
    if (rename(tmpPath.c_str(), finalPath.c_str()) == 0) return PublishOutcome{finalPath, false};
    const int err = errno;
    if (access(tmpPath.c_str(), F_OK) != 0) return ErrnoToFSError(err, tmpPath);
    // Not replaceable (a folder there): leave it and keep the file beside it.
    for (int n = 2; n < 100; ++n) {
        const std::string aside = KeptAsidePath(finalPath, n);
        if (renamex_np(tmpPath.c_str(), aside.c_str(), RENAME_EXCL) == 0) {
            fprintf(stderr, "[fs] publish %s: could not replace it (%s); kept the file as %s\n",
                    finalPath.c_str(), strerror(err), aside.c_str());
            return PublishOutcome{aside, true};
        }
        if (errno != EEXIST) break;
    }
    fprintf(stderr, "[fs] publish %s: could not replace it (%s) or keep the file beside it; kept it at %s\n",
            finalPath.c_str(), strerror(err), tmpPath.c_str());
    return PublishOutcome{tmpPath, true};
}

FSResult<FSVoid> AppleFileSystem::Rename(const std::string& oldPath, const std::string& newPath) {
    // Create parent directory of destination if needed
    std::string parent = Dirname(newPath);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return std::get<FSError>(result);
        }
    }

    if (rename(oldPath.c_str(), newPath.c_str()) != 0) {
        return ErrnoToFSError(errno, oldPath);
    }

    return FSVoid{};
}

FSResult<FSVoid> AppleFileSystem::Copy(const std::string& srcPath, const std::string& destPath) {
    struct stat st;
    if (stat(srcPath.c_str(), &st) != 0) {
        return ErrnoToFSError(errno, srcPath);
    }

    // Create parent directory of destination if needed
    std::string parent = Dirname(destPath);
    if (!parent.empty() && !Exists(parent)) {
        auto result = Mkdir(parent);
        if (std::holds_alternative<FSError>(result)) {
            return std::get<FSError>(result);
        }
    }

    if (S_ISDIR(st.st_mode)) {
        return CopyRecursive(srcPath, destPath);
    }

    // Use copyfile for single files (preserves metadata)
    if (copyfile(srcPath.c_str(), destPath.c_str(), nullptr,
                 COPYFILE_ALL | COPYFILE_NOFOLLOW) != 0) {
        return ErrnoToFSError(errno, srcPath);
    }

    return FSVoid{};
}

FSResult<FSVoid> AppleFileSystem::CopyRecursive(const std::string& src, const std::string& dest) {
    // Create destination directory
    auto mkdirResult = Mkdir(dest);
    if (std::holds_alternative<FSError>(mkdirResult)) {
        return std::get<FSError>(mkdirResult);
    }

    // Read source directory
    auto readResult = ReadDir(src, {.includeHidden = true});
    if (std::holds_alternative<FSError>(readResult)) {
        return std::get<FSError>(readResult);
    }

    auto& entries = std::get<std::vector<FileStats>>(readResult);
    for (const auto& entry : entries) {
        std::string srcChild = Join({src, entry.name});
        std::string destChild = Join({dest, entry.name});

        auto copyResult = Copy(srcChild, destChild);
        if (std::holds_alternative<FSError>(copyResult)) {
            return std::get<FSError>(copyResult);
        }
    }

    return FSVoid{};
}

// Delete and DeleteRecursive look at the path itself (lstat), never through
// it: a link is unlinked whatever it points at, and a dead link is still a
// name to remove. stat followed links: a dangling one failed the whole
// delete, and a link to a folder was descended into, emptying the folder it
// pointed at. DeleteRecursive lists the names itself, since ReadDir leaves
// out an entry it cannot stat (a dead link), and the folder then never
// empties.
FSResult<FSVoid> AppleFileSystem::Delete(const std::string& path) {
    struct stat st;
    if (lstat(path.c_str(), &st) != 0) {
        return ErrnoToFSError(errno, path);
    }

    if (S_ISDIR(st.st_mode)) {
        if (rmdir(path.c_str()) != 0) {
            return ErrnoToFSError(errno, path);
        }
    } else {
        if (unlink(path.c_str()) != 0) {
            return ErrnoToFSError(errno, path);
        }
    }

    return FSVoid{};
}

FSResult<FSVoid> AppleFileSystem::DeleteRecursive(const std::string& path) {
    struct stat st;
    if (lstat(path.c_str(), &st) != 0) {
        return ErrnoToFSError(errno, path);
    }

    if (!S_ISDIR(st.st_mode)) {
        return Delete(path);
    }

    std::vector<std::string> names;
    DIR* dir = opendir(path.c_str());
    if (!dir) return ErrnoToFSError(errno, path);
    while (struct dirent* entry = readdir(dir)) {
        const std::string name = entry->d_name;
        if (name != "." && name != "..") names.push_back(name);
    }
    closedir(dir);
    for (const auto& name : names) {
        std::string childPath = Join({path, name});
        auto deleteResult = DeleteRecursive(childPath);
        if (std::holds_alternative<FSError>(deleteResult)) {
            return std::get<FSError>(deleteResult);
        }
    }

    // Now delete the empty directory
    return Delete(path);
}

namespace {
// flock() belongs to the open file description, so a second open of the
// same file, in this process or another, cannot take it while this fd
// holds it; the kernel drops it when the fd closes or the process dies.
class AppleFileLock final : public FileLock {
public:
    explicit AppleFileLock(int fd) : _fd(fd) {}
    ~AppleFileLock() override { close(_fd); }
private:
    int _fd;
};
}  // namespace

std::unique_ptr<FileLock> AppleFileSystem::TryLockFile(const std::string& path) {
    // O_CLOEXEC: a child process (a Terminal node's shell) must not inherit
    // the fd, or the lock would outlive a crashed app (#734).
    const int fd = open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    if (fd < 0) return nullptr;
    if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
        close(fd);
        return nullptr;
    }
    return std::make_unique<AppleFileLock>(fd);
}

// FSEvents callback
void AppleFileSystem::FSEventsCallback(ConstFSEventStreamRef streamRef,
                                         void* clientCallBackInfo,
                                         size_t numEvents,
                                         void* eventPaths,
                                         const FSEventStreamEventFlags eventFlags[],
                                         const FSEventStreamEventId eventIds[]) {
    WatchData* data = static_cast<WatchData*>(clientCallBackInfo);
    if (!data || !data->batcher) return;

    char** paths = static_cast<char**>(eventPaths);
    if (!paths) return;

    for (size_t i = 0; i < numEvents; i++) {
        // Skip null paths (can happen in some edge cases)
        if (paths[i] == nullptr) continue;

        WatchEvent event;
        event.path = paths[i];

        FSEventStreamEventFlags flags = eventFlags[i];

        // Check Renamed FIRST - it takes priority over Created/Removed flags
        // because FSEvents may send combined flags (e.g., 0x10900 = Created | Renamed | IsFile)
        if (flags & kFSEventStreamEventFlagItemRenamed) {
            // FSEvents fires TWO rename events: one for old path, one for new path
            // Check if path exists to determine which this is:
            // - If exists: this is the NEW path (treat as create)
            // - If doesn't exist: this is the OLD path (treat as delete)
            struct stat st;
            if (stat(event.path.c_str(), &st) == 0) {
                event.type = WatchEventType::Create;
            } else {
                event.type = WatchEventType::Delete;
            }
        } else if (flags & kFSEventStreamEventFlagItemCreated) {
            event.type = WatchEventType::Create;
        } else if (flags & kFSEventStreamEventFlagItemRemoved) {
            event.type = WatchEventType::Delete;
        } else if (flags & kFSEventStreamEventFlagItemModified) {
            event.type = WatchEventType::Modify;
        } else {
            // Skip events we don't care about
            continue;
        }

        // Add event to batcher - it will filter, coalesce, and dispatch
        data->batcher->AddEvent(event);
    }
}

WatchHandle AppleFileSystem::Watch(const std::string& path,
                                    WatchCallback callback,
                                    const WatchOptions& options) {
    std::lock_guard<std::mutex> lock(_watchMutex);

    WatchHandle handle = _nextWatchHandle++;

    // Create batcher that dispatches individual events to the user's callback
    auto batcher = std::make_unique<WatchEventBatcher>(
        options.debounceMs,
        [callback](const BatchedWatchEvents& batch) {
            // Dispatch each event to the original callback
            for (const auto& event : batch.events) {
                callback(event);
            }
        },
        options.ignorePatterns
    );

    // Create watch data
    WatchData data;
    data.batcher = std::move(batcher);
    data.path = path;
    data.recursive = options.recursive;

    // Create CFString path
    CFStringRef cfPath = CFStringCreateWithCString(nullptr, path.c_str(), kCFStringEncodingUTF8);
    CFArrayRef pathsToWatch = CFArrayCreate(nullptr, (const void**)&cfPath, 1, &kCFTypeArrayCallBacks);

    // Store data in map first, then get pointer for context
    _watches[handle] = std::move(data);
    WatchData* dataPtr = &_watches[handle];

    FSEventStreamContext context = {0, dataPtr, nullptr, nullptr, nullptr};

    // Create the stream with minimal latency - batcher handles debouncing
    // Using kFSEventStreamCreateFlagNoDefer for immediate events
    FSEventStreamRef stream = FSEventStreamCreate(
        nullptr,
        &FSEventsCallback,
        &context,
        pathsToWatch,
        kFSEventStreamEventIdSinceNow,
        0.0,  // No FSEvents-level debounce, batcher handles it
        kFSEventStreamCreateFlagFileEvents |
        kFSEventStreamCreateFlagWatchRoot |
        kFSEventStreamCreateFlagNoDefer
    );

    _watches[handle].stream = stream;

    CFRelease(pathsToWatch);
    CFRelease(cfPath);

    // Schedule on main run loop
    FSEventStreamScheduleWithRunLoop(stream, CFRunLoopGetMain(), kCFRunLoopDefaultMode);
    FSEventStreamStart(stream);

    return handle;
}

void AppleFileSystem::Unwatch(WatchHandle handle) {
    std::lock_guard<std::mutex> lock(_watchMutex);

    auto it = _watches.find(handle);
    if (it == _watches.end()) return;

    // Stop the batcher first to cancel any pending timer
    if (it->second.batcher) {
        it->second.batcher->Stop();
    }

    // Then stop the FSEvents stream
    if (it->second.stream) {
        FSEventStreamStop(it->second.stream);
        FSEventStreamInvalidate(it->second.stream);
        FSEventStreamRelease(it->second.stream);
    }

    _watches.erase(it);
}

// Path Utilities

std::string AppleFileSystem::Join(const std::vector<std::string>& segments) {
    std::string result;
    for (const auto& seg : segments) {
        if (seg.empty()) continue;

        if (result.empty()) {
            result = seg;
        } else {
            // Remove trailing slash from result
            while (!result.empty() && result.back() == '/') {
                result.pop_back();
            }
            // Remove leading slash from segment
            size_t start = 0;
            while (start < seg.size() && seg[start] == '/') {
                start++;
            }
            if (start < seg.size()) {
                result += '/';
                result += seg.substr(start);
            }
        }
    }
    return result;
}

std::string AppleFileSystem::Dirname(const std::string& path) {
    if (path.empty()) return "";

    // Find last non-trailing slash
    size_t end = path.size();
    while (end > 0 && path[end - 1] == '/') {
        end--;
    }

    size_t lastSlash = path.rfind('/', end - 1);
    if (lastSlash == std::string::npos) {
        return "";
    }
    if (lastSlash == 0) {
        return "/";
    }

    return path.substr(0, lastSlash);
}

std::string AppleFileSystem::Basename(const std::string& path) {
    if (path.empty()) return "";

    // Remove trailing slashes
    size_t end = path.size();
    while (end > 0 && path[end - 1] == '/') {
        end--;
    }
    if (end == 0) return "/";

    size_t lastSlash = path.rfind('/', end - 1);
    if (lastSlash == std::string::npos) {
        return path.substr(0, end);
    }

    return path.substr(lastSlash + 1, end - lastSlash - 1);
}

std::string AppleFileSystem::Extname(const std::string& path) {
    std::string base = Basename(path);
    size_t dot = base.rfind('.');
    if (dot == std::string::npos || dot == 0) {
        return "";
    }
    return base.substr(dot);
}

std::string AppleFileSystem::Resolve(const std::string& path) {
    if (path.empty()) return "";

    // Handle home directory expansion
    std::string expandedPath = path;
    if (path[0] == '~') {
        expandedPath = HomeDir() + path.substr(1);
    }

    char resolved[PATH_MAX];
    if (realpath(expandedPath.c_str(), resolved) != nullptr) {
        return std::string(resolved);
    }

    // If realpath fails (path doesn't exist), try to normalize manually
    return expandedPath;
}

std::string AppleFileSystem::ReadLink(const std::string& path) {
    char link[PATH_MAX];
    const ssize_t n = readlink(path.c_str(), link, sizeof(link) - 1);
    return n > 0 ? std::string(link, static_cast<size_t>(n)) : std::string();
}

std::string AppleFileSystem::HomeDir() const {
    const char* home = getenv("HOME");
    if (home) return home;

    struct passwd* pw = getpwuid(getuid());
    if (pw) return pw->pw_dir;

    return "";
}

std::string AppleFileSystem::TempDir() const {
    // $TMPDIR first, as every POSIX tool does (#697): NSTemporaryDirectory
    // ignores it, so a per-run TMPDIR could not separate two test processes.
    // launchd sets TMPDIR to the same per-user folder for a normal launch.
    const char* env = std::getenv("TMPDIR");
    if (env && env[0] == '/') return std::string(env);
    NSString* tempDir = NSTemporaryDirectory();
    return std::string([tempDir UTF8String]);
}

std::string AppleFileSystem::BundleIdentifier() const {
    NSString* id = [[NSBundle mainBundle] bundleIdentifier];
    return id ? std::string([id UTF8String]) : std::string{};
}

std::string AppleFileSystem::MachineName() const {
    // The Computer Name from Sharing settings, as the Finder shows it.
    CFStringRef name = SCDynamicStoreCopyComputerName(nullptr, nullptr);
    if (!name) return std::string{};
    std::string out;
    const CFIndex max = CFStringGetMaximumSizeForEncoding(CFStringGetLength(name), kCFStringEncodingUTF8) + 1;
    std::vector<char> buf(static_cast<size_t>(max));
    if (CFStringGetCString(name, buf.data(), max, kCFStringEncodingUTF8)) out = buf.data();
    CFRelease(name);
    return out;
}

FSResult<std::vector<uint8_t>> AppleFileSystem::ReadFileRange(const std::string& path, uint64_t offset, size_t length) {
    const int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC);
    if (fd < 0) return ErrnoToFSError(errno, path);
    std::vector<uint8_t> out(length);
    size_t got = 0;
    while (got < length) {
        const ssize_t n = pread(fd, out.data() + got, length - got, static_cast<off_t>(offset + got));
        if (n < 0) {
            if (errno == EINTR) continue;
            const int err = errno;
            close(fd);
            return ErrnoToFSError(err, path);
        }
        if (n == 0) break;
        got += static_cast<size_t>(n);
    }
    close(fd);
    out.resize(got);
    return out;
}

namespace {

struct CopyProgressContext {
    const std::function<bool(uint64_t, uint64_t)>* progress = nullptr;
    uint64_t total = 0;
    bool stopped = false;
};

int CopyFileDataProgress(int what, int stage, copyfile_state_t state, const char*, const char*, void* ctx) {
    auto* c = static_cast<CopyProgressContext*>(ctx);
    if (what == COPYFILE_COPY_DATA && stage == COPYFILE_PROGRESS && c->progress && *c->progress) {
        off_t copied = 0;
        copyfile_state_get(state, COPYFILE_STATE_COPIED, &copied);
        if (!(*c->progress)(static_cast<uint64_t>(copied), c->total)) {
            c->stopped = true;
            return COPYFILE_QUIT;
        }
    }
    return COPYFILE_CONTINUE;
}

} // namespace

FSResult<FSVoid> AppleFileSystem::CopyFileData(const std::string& srcPath, const std::string& destPath,
                                               const std::function<bool(uint64_t, uint64_t)>& progress, bool flush) {
    struct stat st;
    if (stat(srcPath.c_str(), &st) != 0) return ErrnoToFSError(errno, srcPath);
    if (S_ISDIR(st.st_mode)) return FSFailure<FSVoid>(FSErrorCode::IsDirectory, "Is a directory", srcPath);
    const uint64_t total = static_cast<uint64_t>(st.st_size);
    unlink(destPath.c_str());
    if (clonefile(srcPath.c_str(), destPath.c_str(), CLONE_NOFOLLOW) == 0) {
        if (progress && !progress(total, total)) {
            unlink(destPath.c_str());
            return FSFailure<FSVoid>(FSErrorCode::Unknown, "Stopped", srcPath);
        }
    } else {
        // Another volume, or one that cannot clone: copy the bytes.
        CopyProgressContext ctx{&progress, total, false};
        copyfile_state_t state = copyfile_state_alloc();
        copyfile_state_set(state, COPYFILE_STATE_STATUS_CB, reinterpret_cast<const void*>(&CopyFileDataProgress));
        copyfile_state_set(state, COPYFILE_STATE_STATUS_CTX, &ctx);
        const int rc = copyfile(srcPath.c_str(), destPath.c_str(), state, COPYFILE_DATA);
        const int err = errno;
        copyfile_state_free(state);
        if (rc != 0 || ctx.stopped) {
            unlink(destPath.c_str());
            if (ctx.stopped) return FSFailure<FSVoid>(FSErrorCode::Unknown, "Stopped", srcPath);
            return ErrnoToFSError(err, srcPath);
        }
    }
    if (flush) {
        const int fd = open(destPath.c_str(), O_RDWR | O_CLOEXEC);
        if (fd < 0) return ErrnoToFSError(errno, destPath);
        // F_FULLFSYNC asks the drive too; a file system without it (smbfs)
        // takes a plain fsync, which reaches the server.
        const bool synced = fcntl(fd, F_FULLFSYNC) == 0 || fsync(fd) == 0;
        const int err = errno;
        close(fd);
        if (!synced) return ErrnoToFSError(err, destPath);
    }
    return FSVoid{};
}

FSResult<FSVoid> AppleFileSystem::RenameOver(const std::string& tmpPath, const std::string& finalPath) {
    // rename(2) replaces in one step, whoever has the file open.
    if (rename(tmpPath.c_str(), finalPath.c_str()) != 0) return ErrnoToFSError(errno, finalPath);
    return FSVoid{};
}

VolumeKind AppleFileSystem::VolumeOf(const std::string& path) {
    // statfs follows symbolic links, so a link into a share reads as the share.
    std::string at = path;
    for (int depth = 0; depth < 256 && !at.empty(); depth++) {
        struct statfs sfs;
        if (statfs(at.c_str(), &sfs) == 0) {
            return volume::FromMount((sfs.f_flags & MNT_LOCAL) != 0, sfs.f_fstypename);
        }
        if (errno != ENOENT && errno != ENOTDIR) return VolumeKind::Unknown;
        const std::string up = Dirname(at);
        if (up.empty() || up == at) break;
        at = up;
    }
    return VolumeKind::Unknown;
}

bool AppleFileSystem::ExcludeFromBackup(const std::string& path) {
    @autoreleasepool {
        NSString* p = [NSString stringWithUTF8String:path.c_str()];
        if (!p) return false;
        NSError* error = nil;
        if ([[NSURL fileURLWithPath:p isDirectory:YES] setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:&error]) return true;
        fprintf(stderr, "[fs] could not leave %s out of backups: %s\n", path.c_str(),
                error ? error.localizedDescription.UTF8String : "unknown");
        return false;
    }
}

bool AppleFileSystem::IsExcludedFromBackup(const std::string& path) {
    @autoreleasepool {
        NSString* p = [NSString stringWithUTF8String:path.c_str()];
        if (!p) return false;
        // A fresh NSURL: no resource value cached from an earlier read.
        NSNumber* excluded = nil;
        return [[NSURL fileURLWithPath:p isDirectory:YES] getResourceValue:&excluded forKey:NSURLIsExcludedFromBackupKey error:nil]
            && excluded.boolValue;
    }
}

std::string AppleFileSystem::BundleResourceDir() const {
    // Cached: bundle layout doesn't change at runtime.
    static std::string cached = []() -> std::string {
        NSBundle* main = [NSBundle mainBundle];
        if (!main) return "";
        NSString* path = [main resourcePath];
        if (!path) return "";
        return std::string([path UTF8String]);
    }();
    return cached;
}

} // namespace magerie
