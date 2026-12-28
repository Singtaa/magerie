#pragma once

#include "fs/FileSystem.h"
#include "fs/WatchEventBatcher.h"
#include <unordered_map>
#include <mutex>
#include <memory>
#include <CoreServices/CoreServices.h>

namespace magerie {

class AppleFileSystem : public IFileSystem {
public:
    AppleFileSystem();
    ~AppleFileSystem() override;

    // Reading
    bool Exists(const std::string& path) override;
    FSResult<FileStats> Stat(const std::string& path) override;
    FSResult<std::vector<FileStats>> ReadDir(const std::string& path,
                                              const ReadDirOptions& options) override;
    FSResult<std::string> ReadFile(const std::string& path) override;
    FSResult<std::vector<uint8_t>> ReadFileBuffer(const std::string& path) override;

    // Writing
    FSResult<FSVoid> WriteFile(const std::string& path, const std::string& content) override;
    FSResult<FSVoid> WriteFileBuffer(const std::string& path,
                                      const std::vector<uint8_t>& content) override;
    FSResult<FSVoid> Mkdir(const std::string& path) override;
    FSResult<AtomicWriteOutcome> WriteFileAtomic(const std::string& path, const std::string& content,
                                                 int mode, bool exclusive) override;
    FSResult<FSVoid> EnsurePrivateDir(const std::string& path) override;

    // Modifying
    FSResult<FSVoid> UpdateFileAtomic(const std::string& path, const std::string& content) override;
    FSResult<bool> UpdateFileIfUnchanged(const std::string& path, const std::string& content,
                                         const FileSnapshot& before) override;
    FSResult<bool> CreateExclusive(const std::string& path, const std::string& content, bool hidden) override;
    FSResult<FSVoid> OverwriteInPlace(const std::string& path, const std::string& content, bool create, bool hidden) override;
    FSResult<PublishOutcome> PublishFile(const std::string& tmpPath, const std::string& finalPath) override;
    FSResult<FSVoid> Rename(const std::string& oldPath, const std::string& newPath) override;
    FSResult<FSVoid> Copy(const std::string& srcPath, const std::string& destPath) override;
    FSResult<FSVoid> Delete(const std::string& path) override;
    FSResult<FSVoid> DeleteRecursive(const std::string& path) override;

    // Locking
    std::unique_ptr<FileLock> TryLockFile(const std::string& path) override;

    // Watching
    WatchHandle Watch(const std::string& path,
                      WatchCallback callback,
                      const WatchOptions& options) override;
    void Unwatch(WatchHandle handle) override;

    // Path Utilities
    std::string Join(const std::vector<std::string>& segments) override;
    std::string Dirname(const std::string& path) override;
    std::string Basename(const std::string& path) override;
    std::string Extname(const std::string& path) override;
    std::string Resolve(const std::string& path) override;
    std::string ReadLink(const std::string& path) override;
    std::string Separator() const override { return "/"; }
    std::string HomeDir() const override;
    std::string TempDir() const override;
    std::string BundleResourceDir() const override;
    std::string BundleIdentifier() const override;
    std::string MachineName() const override;
    VolumeKind VolumeOf(const std::string& path) override;
    FSResult<std::vector<uint8_t>> ReadFileRange(const std::string& path, uint64_t offset, size_t length) override;
    FSResult<FSVoid> CopyFileData(const std::string& srcPath, const std::string& destPath,
                                  const std::function<bool(uint64_t, uint64_t)>& progress, bool flush) override;
    FSResult<FSVoid> RenameOver(const std::string& tmpPath, const std::string& finalPath) override;
    bool ExcludeFromBackup(const std::string& path) override;
    bool IsExcludedFromBackup(const std::string& path) override;

private:
    // UpdateFileAtomic, and UpdateFileIfUnchanged when `before` is set.
    FSResult<bool> ReplaceAtomic(const std::string& path, const std::string& content, const FileSnapshot* before);
    FSResult<bool> SwapInIfUnchanged(const std::string& tmp, const std::string& target, const std::string& content,
                                     const FileSnapshot& before, const std::string& path);
    // Helper to convert errno to FSError
    FSError ErrnoToFSError(int err, const std::string& path);

    // Recursive copy helper
    FSResult<FSVoid> CopyRecursive(const std::string& src, const std::string& dest);

    // Recursive delete helper
    FSResult<FSVoid> DeleteRecursiveImpl(const std::string& path);

    // Watch data structure
    struct WatchData {
        FSEventStreamRef stream = nullptr;
        std::unique_ptr<WatchEventBatcher> batcher;
        std::string path;
        bool recursive = false;
    };

    // FSEvents callback
    static void FSEventsCallback(ConstFSEventStreamRef streamRef,
                                  void* clientCallBackInfo,
                                  size_t numEvents,
                                  void* eventPaths,
                                  const FSEventStreamEventFlags eventFlags[],
                                  const FSEventStreamEventId eventIds[]);

    std::unordered_map<WatchHandle, WatchData> _watches;
    WatchHandle _nextWatchHandle = 1;
    std::mutex _watchMutex;
};

} // namespace magerie
