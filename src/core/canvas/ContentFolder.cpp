#include "canvas/ContentFolder.h"

#include "runtime/ProcessCacheDir.h"
#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "storage/Sha256.h"

#include <cstdio>
#include <filesystem>
#include <fstream>
#include <system_error>
#include <utility>
#include <variant>

namespace magerie {

ContentFolder::ContentFolder(std::string defaultName, std::string extension)
    : _defaultName(std::move(defaultName)), _extension(std::move(extension)) {}

// A file name is 64 lowercase hex characters; anything else never reaches
// the filesystem (a manifest or an archive is file-controlled).
bool ContentFolder::IsHash(const std::string& h) {
    if (h.size() != 64) return false;
    for (char ch : h) {
        if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) return false;
    }
    return true;
}

void ContentFolder::SetFolder(const std::string& folder) {
    std::lock_guard<std::mutex> lock(_m);
    if (!_folder.empty() && _folder != folder) _pastFolders.push_back(_folder);
    _override = folder;
    _folder.clear();   // resolved again on the next use
}

std::string ContentFolder::FolderLocked() {
    if (!_folder.empty()) return _folder;
    if (!_override.empty()) {
        std::error_code ec;
        std::filesystem::create_directories(OsFsPath(_override), ec);
        if (!ec) _folder = _override;
    } else {
        _folder = ProcessCacheDir::For(GetFileSystem().TempDir(), _defaultName);
    }
    return _folder;
}

std::string ContentFolder::Folder() {
    std::lock_guard<std::mutex> lock(_m);
    return FolderLocked();
}

std::string ContentFolder::PathIn(const std::string& folder, const std::string& hash) const {
    if (folder.empty() || !IsHash(hash)) return "";
    return folder + "/" + hash + _extension;
}

std::string ContentFolder::PathFor(const std::string& hash) {
    return PathIn(Folder(), hash);
}

std::string ContentFolder::Write(const std::vector<uint8_t>& bytes) {
    if (bytes.empty()) return "";
    const std::string hash = Sha256::Compute(bytes);
    return WriteNamed(hash, bytes) == WriteOutcome::Failed ? "" : hash;
}

ContentFolder::WriteOutcome ContentFolder::WriteNamed(const std::string& hash,
                                                      const std::vector<uint8_t>& bytes) {
    if (bytes.empty()) return WriteOutcome::Failed;
    const std::string path = PathFor(hash);
    if (path.empty()) return WriteOutcome::Failed;
    // Exclusive: an existing file of this name holds these very bytes (it
    // is named by their hash), so it is left alone.
    auto wrote = GetFileSystem().WriteFileAtomic(
        path, std::string(reinterpret_cast<const char*>(bytes.data()), bytes.size()),
        0600, /* exclusive */ true);
    if (std::holds_alternative<FSError>(wrote)) {
        fprintf(stderr, "[ContentFolder] %s write failed: %s\n", _defaultName.c_str(),
                std::get<FSError>(wrote).message.c_str());
        return WriteOutcome::Failed;
    }
    if (std::get<AtomicWriteOutcome>(wrote) == AtomicWriteOutcome::Exists) return WriteOutcome::Existed;
    _filesWritten++;
    return WriteOutcome::Written;
}

std::string ContentFolder::Locate(const std::string& hash) {
    if (!IsHash(hash)) return "";
    std::vector<std::string> folders;
    {
        std::lock_guard<std::mutex> lock(_m);
        const std::string current = FolderLocked();
        if (!current.empty()) folders.push_back(current);
        folders.insert(folders.end(), _pastFolders.rbegin(), _pastFolders.rend());
    }
    for (const auto& folder : folders) {
        const std::string path = PathIn(folder, hash);
        if (GetFileSystem().Exists(path)) return path;
    }
    return "";
}

static bool ReadWholeFile(const std::string& path, std::vector<uint8_t>& out) {
    if (path.empty()) return false;
    std::ifstream f(OsFsPath(path), std::ios::binary | std::ios::ate);
    if (!f) return false;
    const std::streamoff size = f.tellg();
    if (size < 0) return false;
    out.resize(static_cast<size_t>(size));
    f.seekg(0);
    return size == 0 || static_cast<bool>(f.read(reinterpret_cast<char*>(out.data()), size));
}

bool ContentFolder::Read(const std::string& hash, std::vector<uint8_t>& out) {
    return ReadWholeFile(Locate(hash), out);
}

bool ContentFolder::ReadIn(const std::string& folder, const std::string& hash,
                           std::vector<uint8_t>& out) const {
    return ReadWholeFile(PathIn(folder, hash), out);
}

bool ContentFolder::ReadRange(const std::string& hash, uint64_t offset, uint32_t length,
                              std::vector<uint8_t>& out) {
    const std::string path = Locate(hash);
    if (path.empty()) return false;
    std::ifstream f(OsFsPath(path), std::ios::binary);
    if (!f) return false;
    f.seekg(static_cast<std::streamoff>(offset));
    out.resize(length);
    return length == 0 || static_cast<bool>(f.read(reinterpret_cast<char*>(out.data()), length));
}

bool ContentFolder::Has(const std::string& hash) {
    return !Locate(hash).empty();
}

bool ContentFolder::HasInCurrent(const std::string& hash) {
    const std::string path = PathFor(hash);
    return !path.empty() && GetFileSystem().Exists(path);
}

std::vector<std::string> ContentFolder::List() {
    std::vector<std::string> out;
    auto listed = GetFileSystem().ReadDir(Folder(), {});
    const auto* files = std::get_if<std::vector<FileStats>>(&listed);
    if (!files) return out;
    for (const auto& f : *files) {
        if (!f.isFile || f.name.size() != 64 + _extension.size()) continue;
        if (f.name.compare(64, _extension.size(), _extension) != 0) continue;
        const std::string hash = f.name.substr(0, 64);
        if (IsHash(hash)) out.push_back(hash);
    }
    return out;
}

bool ContentFolder::Delete(const std::string& hash) {
    const std::string path = PathFor(hash);
    if (path.empty()) return false;
    if (!GetFileSystem().Exists(path)) return true;
    return std::holds_alternative<FSVoid>(GetFileSystem().Delete(path));
}

} // namespace magerie
