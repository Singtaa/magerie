#pragma once

// ContentFolder: a folder of immutable files, each named by the SHA-256 of
// its bytes (`<hash><extension>`). Two kinds, both one per CanvasRegistry
// and so per window, since each window's session is its own instance: the
// timelapse segments (#766 P1-4, `TimelapseSegments`, `<instance>/timelapse`)
// and the autosave's layer files (#778, `<instance>/layers`,
// docs/archive/design/layer-references-design.md).
//
// A file is written to a temporary name, flushed and renamed
// (IFileSystem::WriteFileAtomic), so a file under its final name is always
// complete: whatever names a file can only do so after it exists.
//
// The app points each folder into its window's session instance dir
// (SetFolder) so its files live exactly as long as the crash backups
// that name them; until then (tests, headless) it is
// <temp>/<defaultName>/<pid>, pruned for dead pids like the history spill.
// A SetFolder keeps the earlier folders readable: reads look in every folder
// this process has used, newest first.
//
// Thread safety: Write, Read and the queries touch only the filesystem and
// are safe from a TaskQueue worker; the folder itself is guarded by a mutex.

#include <atomic>
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

namespace magerie {

class ContentFolder {
public:
    // `defaultName`: the temp-dir folder used until SetFolder; `extension`
    // includes its dot (".tlseg", ".png").
    ContentFolder(std::string defaultName, std::string extension);

    // "" restores the default folder. New files go to the new folder.
    void SetFolder(const std::string& folder);
    std::string Folder();

    enum class WriteOutcome { Written, Existed, Failed };

    // Hash `bytes` and write them as file <hash>, unless it exists already
    // (same hash, same bytes). Returns the hex hash, "" on failure.
    std::string Write(const std::vector<uint8_t>& bytes);
    // Write bytes whose SHA-256 the caller already has from a trusted
    // source, skipping the hash.
    WriteOutcome WriteNamed(const std::string& hash, const std::vector<uint8_t>& bytes);
    // Read a whole file, or [offset, offset + length) of it. False when the
    // file is missing or short.
    bool Read(const std::string& hash, std::vector<uint8_t>& out);
    bool ReadRange(const std::string& hash, uint64_t offset, uint32_t length,
                   std::vector<uint8_t>& out);
    // Read file `hash` from `folder`, any folder (a crashed instance's).
    // The bytes are not checked against the name: a caller that trusts the
    // name hashes them.
    bool ReadIn(const std::string& folder, const std::string& hash, std::vector<uint8_t>& out) const;
    bool Has(const std::string& hash);
    // In the CURRENT folder only. An import must land there: an earlier
    // folder (a crashed session's, after recovery) may be deleted.
    bool HasInCurrent(const std::string& hash);
    // Where a NEW file named `hash` goes (the current folder).
    std::string PathFor(const std::string& hash);
    // Where file `hash` is: the current folder, else an earlier one; ""
    // when no folder has it.
    std::string Locate(const std::string& hash);
    // `hash`'s file in `folder`, any folder (a crashed instance's): "" for
    // a name that is not a hash.
    std::string PathIn(const std::string& folder, const std::string& hash) const;

    // The hashes of the files in the CURRENT folder.
    std::vector<std::string> List();
    // Delete file `hash` from the CURRENT folder. Idempotent.
    bool Delete(const std::string& hash);

    static bool IsHash(const std::string& h);

    // Counters for tests and the storage readout.
    uint64_t FilesWritten() const { return _filesWritten; }

private:
    std::string FolderLocked();

    const std::string _defaultName;
    const std::string _extension;
    std::mutex _m;
    std::string _folder;        // "" = not resolved yet
    std::string _override;      // SetFolder value; "" = default
    std::vector<std::string> _pastFolders;   // folders used before a SetFolder
    std::atomic<uint64_t> _filesWritten{0};
};

} // namespace magerie
