#pragma once

// The editing-proxy cache (#1086). A proxy is derived from a source the
// document points at, not supplied by the user, so it lives in the OS cache
// folder (each engine resolves it: Caches/Magerie/VideoProxies on the Mac,
// %LOCALAPPDATA%\DragonGround\Magerie\VideoProxies on Windows) and is rebuilt
// when missing. Each file is <key>.mp4, the key stored in the node's params:
//
//     <size>-<modified seconds>-<32 hex>
//
// the hex the first 128 bits of a SHA-256 over the recipe version, the target
// height and four sampled MiB of the source (first, middle, last, and one at
// 0.618 of the size). Size and time ride in the clear so a lookup can tell a
// source changed in place without reading it.

#include <cstdint>
#include <string>
#include <vector>

namespace magerie {
namespace proxycache {

// Bump when the proxy recipe (codec, GOP, audio) changes: every key moves, so
// an old proxy misses and rebuilds instead of playing.
inline constexpr int kRecipeVersion = 1;

// Invalid (non-positive) heights fall back to 540, then clamp to [144, 2160]
// so a bad param never spawns a giant or 1 px transcode.
int ClampHeight(int targetHeight);

// The key of `sourcePath` (UTF-8) at a clamped height, or "" when the source
// cannot be read. Reads up to 4 MiB: never on the main thread.
std::string KeyForSource(const std::string& sourcePath, int targetHeight);

// Whether `key` has the key's shape (size, time, 32 lowercase hex), or is
// an embedded video's key (EmbeddedKey).
bool IsKey(const std::string& key);

// A video the document holds (the Video node) is played from this cache too:
// the engines take only paths. Its key is "e-" and the bytes' SHA-256 (64
// lowercase hex), so the name is the content: never stale, and shared by
// every document holding the same bytes. "" for a hash of another shape.
std::string EmbeddedKey(const std::string& sha256Hex);

// Write asset `assetId` of the .mage at `storePath` into the cache as
// EmbeddedKey(hash): read a chunk row at a time on its own read-only
// connection, hashed as it goes, into a temp file renamed into place only
// when the bytes are `hash`. Answers the cache path, or "" (no such asset,
// other bytes, a failed write). An entry already there is answered (and
// marked used) with no read. Reads the whole asset: never on the main thread.
std::string ExtractEmbedded(const std::string& dir, const std::string& storePath,
                            const std::string& assetId, const std::string& hash);

// <dir>/<key>.mp4.
std::string PathForKey(const std::string& dir, const std::string& key);

// The cached proxy for `key`, or "" when there is none, or when `sourcePath`
// is readable and its size or modified time differ from the key's (stale).
// A source that is gone, or "", is not checked: the cache plays. Two stats.
// A hit marks the file used (its modified time, once per key per process), so
// Trim keeps what is played.
std::string Find(const std::string& dir, const std::string& key, const std::string& sourcePath);

struct TrimResult {
    int removedFiles = 0;
    uint64_t removedBytes = 0;
    uint64_t keptBytes = 0;
};

// Remove the least recently used proxies until the cache holds at most
// `capBytes`, never one whose key is in `keep`. A file that is not a finished
// proxy (a job's temp, an older build's name) goes only once it is an hour
// old, so a job still writing keeps its file.
TrimResult Trim(const std::string& dir, uint64_t capBytes, const std::vector<std::string>& keep);

// Copy `fromPath` into the cache under `key` (temp + rename) and answer the
// cache path, or "" for a bad key or a failed copy. An entry already there is
// kept and answered. Copies the whole file: never on the main thread.
std::string Adopt(const std::string& dir, const std::string& key, const std::string& fromPath);

} // namespace proxycache
} // namespace magerie
