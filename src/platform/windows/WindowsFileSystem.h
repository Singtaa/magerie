#pragma once

#include "fs/FileSystem.h"
#include "fs/WatchEventBatcher.h"
#include <unordered_map>
#include <mutex>
#include <memory>
#include <atomic>
#include <thread>

// windows.h is required here since #287 item 13: WatchData carries the
// in-flight OVERLAPPED by value (the kernel writes completion status into
// it, so it must live as long as the watch — a forward declaration can't
// give the struct a size). Both includers (WindowsFileSystem.cpp,
// WinMain.cpp) are Windows-only TUs that pull windows.h anyway.
#include <windows.h>

namespace magerie {

// Windows implementation of the file system interface
// Uses Win32 API for file operations and ReadDirectoryChangesW for watching
class WindowsFileSystem : public IFileSystem {
public:
    WindowsFileSystem();
    ~WindowsFileSystem() override;

    // === Reading ===
    bool Exists(const std::string& path) override;
    FSResult<FileStats> Stat(const std::string& path) override;
    FSResult<std::vector<FileStats>> ReadDir(const std::string& path,
                                              const ReadDirOptions& options) override;
    FSResult<std::string> ReadFile(const std::string& path) override;
    FSResult<std::vector<uint8_t>> ReadFileBuffer(const std::string& path) override;

    // === Writing ===
    FSResult<FSVoid> WriteFile(const std::string& path, const std::string& content) override;
    FSResult<FSVoid> WriteFileBuffer(const std::string& path,
                                      const std::vector<uint8_t>& content) override;
    FSResult<FSVoid> Mkdir(const std::string& path) override;
    FSResult<AtomicWriteOutcome> WriteFileAtomic(const std::string& path, const std::string& content,
                                                 int mode, bool exclusive) override;
    FSResult<FSVoid> EnsurePrivateDir(const std::string& path) override;

    // === Modifying ===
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

    // === Locking ===
    std::unique_ptr<FileLock> TryLockFile(const std::string& path) override;

    // === Watching ===
    WatchHandle Watch(const std::string& path,
                      WatchCallback callback,
                      const WatchOptions& options) override;
    void Unwatch(WatchHandle handle) override;

    // === Path Utilities ===
    std::string Join(const std::vector<std::string>& segments) override;
    std::string Dirname(const std::string& path) override;
    std::string Basename(const std::string& path) override;
    std::string Extname(const std::string& path) override;
    std::string Resolve(const std::string& path) override;
    std::string ReadLink(const std::string& path) override;
    std::string Separator() const override { return "\\"; }
    std::string HomeDir() const override;
    std::string TempDir() const override;
    std::string BundleResourceDir() const override;
    std::string MachineName() const override;
    VolumeKind VolumeOf(const std::string& path) override;
    FSResult<std::vector<uint8_t>> ReadFileRange(const std::string& path, uint64_t offset, size_t length) override;
    FSResult<FSVoid> CopyFileData(const std::string& srcPath, const std::string& destPath,
                                  const std::function<bool(uint64_t, uint64_t)>& progress, bool flush) override;
    FSResult<FSVoid> RenameOver(const std::string& tmpPath, const std::string& finalPath) override;

private:
    // UpdateFileAtomic, and UpdateFileIfUnchanged when `before` is set.
    FSResult<bool> ReplaceAtomic(const std::string& path, const std::string& content, const FileSnapshot* before);
    bool StillAsRead(const std::string& target, const FileSnapshot& before);
    FSResult<bool> ReplaceIfUnchanged(const std::string& target, const std::wstring& wideTmp, const std::string& content,
                                      const FileSnapshot& before, const std::string& path);
    // Helper to convert Win32 error to FSError
    FSError Win32ToFSError(unsigned long error, const std::string& path);

    // Recursive copy helper
    FSResult<FSVoid> CopyRecursive(const std::string& src, const std::string& dest);

    // Normalize path separators (convert / to \)
    std::string NormalizePath(const std::string& path);

    // Watch data structure
    struct WatchData {
        HANDLE directoryHandle = nullptr;
        HANDLE overlappedEvent = nullptr;
        // The ONE in-flight OVERLAPPED for this watch. The same struct must
        // be passed to ReadDirectoryChangesW (arm) and GetOverlappedResult
        // (completion) - the kernel reports status/bytes through its
        // Internal/InternalHigh fields. Polling a different zeroed struct
        // (the pre-#287-item-13 code) always read "success, 0 bytes", so no
        // watch event was ever delivered on Windows. Lives in WatchData so
        // it outlives the async I/O; freed only after CancelIoEx + the
        // completion drain in Unwatch / the destructor.
        OVERLAPPED overlapped{};
        std::unique_ptr<WatchEventBatcher> batcher;
        std::string path;
        bool recursive = false;
        std::atomic<bool> active{true};
        std::vector<uint8_t> buffer;  // For ReadDirectoryChangesW
    };

    // CancelIoEx + wait for the cancelled completion so the kernel is done
    // writing into data->buffer / data->overlapped before they are freed.
    static void CancelAndDrainWatchIO(WatchData* data);

    // Worker thread for processing directory change notifications
    void WatchWorkerThread();

    // Process ReadDirectoryChangesW results
    void ProcessDirectoryChanges(WatchData* data, unsigned long bytesTransferred);

    // Start async read for a watch
    bool StartDirectoryWatch(WatchData* data);

    std::unordered_map<WatchHandle, std::unique_ptr<WatchData>> _watches;
    WatchHandle _nextWatchHandle = 1;
    std::mutex _watchMutex;

    // Worker thread for handling watch notifications
    std::thread _watchThread;
    std::atomic<bool> _watchThreadRunning{false};
    HANDLE _watchThreadWakeEvent = nullptr;
};

} // namespace magerie
