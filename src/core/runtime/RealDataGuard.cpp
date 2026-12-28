#include "runtime/RealDataGuard.h"
#include "runtime/AppDataDir.h"

#include "fs/FileSystem.h"

#include <algorithm>
#include <cctype>
#include <mutex>

namespace magerie {
namespace RealDataGuard {
namespace {

std::mutex g_mutex;
std::vector<std::string> g_roots;
std::vector<Touch> g_touches;
size_t g_dropped = 0;
bool g_caseFold = false;

std::string Normalize(std::string p) {
    std::replace(p.begin(), p.end(), '\\', '/');
    if (g_caseFold) {
        for (char& ch : p) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    }
    while (p.size() > 1 && p.back() == '/') p.pop_back();
    return p;
}

bool UnderRoot(const std::string& path) {
    const std::string p = Normalize(path);
    for (const std::string& root : g_roots) {
        if (p.size() < root.size() || p.compare(0, root.size(), root) != 0) continue;
        if (p.size() == root.size() || p[root.size()] == '/') return true;
    }
    return false;
}

void Note(const char* op, const std::string& path) {
    if (path.empty()) return;
    std::lock_guard<std::mutex> lock(g_mutex);
    if (g_roots.empty() || !UnderRoot(path)) return;
    if (g_touches.size() < kKept) g_touches.push_back({op, path});
    else ++g_dropped;
}

// Forwards every call; notes each path argument under a guarded folder.
class GuardedFileSystem final : public IFileSystem {
public:
    explicit GuardedFileSystem(IFileSystem* inner) : _in(inner) {}

    bool Exists(const std::string& path) override { Note("Exists", path); return _in->Exists(path); }
    FSResult<FileStats> Stat(const std::string& path) override { Note("Stat", path); return _in->Stat(path); }
    FSResult<std::vector<FileStats>> ReadDir(const std::string& path, const ReadDirOptions& options) override {
        Note("ReadDir", path);
        return _in->ReadDir(path, options);
    }
    FSResult<std::vector<uint8_t>> ReadFileRange(const std::string& path, uint64_t offset, size_t length) override {
        Note("ReadFileRange", path);
        return _in->ReadFileRange(path, offset, length);
    }
    FSResult<std::string> ReadFile(const std::string& path) override { Note("ReadFile", path); return _in->ReadFile(path); }
    FSResult<std::vector<uint8_t>> ReadFileBuffer(const std::string& path) override {
        Note("ReadFileBuffer", path);
        return _in->ReadFileBuffer(path);
    }
    FSResult<FSVoid> WriteFile(const std::string& path, const std::string& content) override {
        Note("WriteFile", path);
        return _in->WriteFile(path, content);
    }
    FSResult<FSVoid> WriteFileBuffer(const std::string& path, const std::vector<uint8_t>& content) override {
        Note("WriteFileBuffer", path);
        return _in->WriteFileBuffer(path, content);
    }
    FSResult<FSVoid> Mkdir(const std::string& path) override { Note("Mkdir", path); return _in->Mkdir(path); }
    FSResult<AtomicWriteOutcome> WriteFileAtomic(const std::string& path, const std::string& content, int mode, bool exclusive) override {
        Note("WriteFileAtomic", path);
        return _in->WriteFileAtomic(path, content, mode, exclusive);
    }
    FSResult<FSVoid> UpdateFileAtomic(const std::string& path, const std::string& content) override {
        Note("UpdateFileAtomic", path);
        return _in->UpdateFileAtomic(path, content);
    }
    FSResult<bool> UpdateFileIfUnchanged(const std::string& path, const std::string& content, const FileSnapshot& before) override {
        Note("UpdateFileIfUnchanged", path);
        return _in->UpdateFileIfUnchanged(path, content, before);
    }
    FSResult<bool> CreateExclusive(const std::string& path, const std::string& content, bool hidden) override {
        Note("CreateExclusive", path);
        return _in->CreateExclusive(path, content, hidden);
    }
    FSResult<FSVoid> OverwriteInPlace(const std::string& path, const std::string& content, bool create, bool hidden) override {
        Note("OverwriteInPlace", path);
        return _in->OverwriteInPlace(path, content, create, hidden);
    }
    FSResult<FSVoid> EnsurePrivateDir(const std::string& path) override {
        Note("EnsurePrivateDir", path);
        return _in->EnsurePrivateDir(path);
    }
    FSResult<PublishOutcome> PublishFile(const std::string& tmpPath, const std::string& finalPath) override {
        Note("PublishFile", tmpPath);
        Note("PublishFile", finalPath);
        return _in->PublishFile(tmpPath, finalPath);
    }
    FSResult<FSVoid> CopyFileData(const std::string& srcPath, const std::string& destPath,
                                  const std::function<bool(uint64_t done, uint64_t total)>& progress, bool flush) override {
        Note("CopyFileData", srcPath);
        Note("CopyFileData", destPath);
        return _in->CopyFileData(srcPath, destPath, progress, flush);
    }
    FSResult<FSVoid> RenameOver(const std::string& tmpPath, const std::string& finalPath) override {
        Note("RenameOver", tmpPath);
        Note("RenameOver", finalPath);
        return _in->RenameOver(tmpPath, finalPath);
    }
    FSResult<FSVoid> Rename(const std::string& oldPath, const std::string& newPath) override {
        Note("Rename", oldPath);
        Note("Rename", newPath);
        return _in->Rename(oldPath, newPath);
    }
    FSResult<FSVoid> Copy(const std::string& srcPath, const std::string& destPath) override {
        Note("Copy", srcPath);
        Note("Copy", destPath);
        return _in->Copy(srcPath, destPath);
    }
    FSResult<FSVoid> Delete(const std::string& path) override { Note("Delete", path); return _in->Delete(path); }
    FSResult<FSVoid> DeleteRecursive(const std::string& path) override {
        Note("DeleteRecursive", path);
        return _in->DeleteRecursive(path);
    }
    std::unique_ptr<FileLock> TryLockFile(const std::string& path) override {
        Note("TryLockFile", path);
        return _in->TryLockFile(path);
    }
    WatchHandle Watch(const std::string& path, WatchCallback callback, const WatchOptions& options) override {
        Note("Watch", path);
        return _in->Watch(path, std::move(callback), options);
    }
    void Unwatch(WatchHandle handle) override { _in->Unwatch(handle); }

    std::string Join(const std::vector<std::string>& segments) override { return _in->Join(segments); }
    std::string Dirname(const std::string& path) override { return _in->Dirname(path); }
    std::string Basename(const std::string& path) override { return _in->Basename(path); }
    std::string Extname(const std::string& path) override { return _in->Extname(path); }
    std::string Resolve(const std::string& path) override { Note("Resolve", path); return _in->Resolve(path); }
    std::string ReadLink(const std::string& path) override { Note("ReadLink", path); return _in->ReadLink(path); }
    std::string Separator() const override { return _in->Separator(); }
    std::string HomeDir() const override { return _in->HomeDir(); }
    std::string TempDir() const override { return _in->TempDir(); }
    std::string BundleIdentifier() const override { return _in->BundleIdentifier(); }
    std::string MachineName() const override { return _in->MachineName(); }
    VolumeKind VolumeOf(const std::string& path) override { Note("VolumeOf", path); return _in->VolumeOf(path); }
    std::string BundleResourceDir() const override { return _in->BundleResourceDir(); }
    bool ExcludeFromBackup(const std::string& path) override {
        Note("ExcludeFromBackup", path);
        return _in->ExcludeFromBackup(path);
    }
    bool IsExcludedFromBackup(const std::string& path) override {
        Note("IsExcludedFromBackup", path);
        return _in->IsExcludedFromBackup(path);
    }

private:
    IFileSystem* _in;
};

} // namespace

IFileSystem* Wrap(IFileSystem* inner) {
    const std::vector<std::string> dirs = AppData::PersonDirs(*inner);
    {
        std::lock_guard<std::mutex> lock(g_mutex);
        g_caseFold = inner->Separator() == "\\";
        for (const std::string& dir : dirs) g_roots.push_back(Normalize(dir));
    }
    return new GuardedFileSystem(inner);
}

void AddRoot(const std::string& path) {
    if (path.empty()) return;
    std::lock_guard<std::mutex> lock(g_mutex);
    const std::string root = Normalize(path);
    if (std::find(g_roots.begin(), g_roots.end(), root) == g_roots.end()) g_roots.push_back(root);
}

std::vector<std::string> Roots() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_roots;
}

std::vector<Touch> TakeTouches(size_t* dropped) {
    std::lock_guard<std::mutex> lock(g_mutex);
    std::vector<Touch> out;
    out.swap(g_touches);
    if (dropped) *dropped = g_dropped;
    g_dropped = 0;
    return out;
}

} // namespace RealDataGuard
} // namespace magerie
