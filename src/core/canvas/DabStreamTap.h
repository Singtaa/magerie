#pragma once

// Test-only tap on the native stroke API (#770 P0, the dab-stream oracle:
// js/tests/dab-oracle.test.tsx, docs/dab-oracle.md).
//
// While it is on, every call that reaches a Canvas's stroke entry points
// (BeginStroke, Dab, BeginDabBatch / EndDabBatch, CommitStroke, CancelStroke,
// ClearStrokeLayer, RenderDabs, Set/ClearSelectionMask) is appended to ONE ordered list, with every
// DabOpts field as the canvas received it (after the binding's one
// double-to-float cast), every numeric StrokeOpts field, and the identity of
// each texture the stroke binds. Today's JS stroke engine and its native port
// (#770) both end at this seam, so the oracle records them at the same point
// and compares like with like. The harness drives the frames; Mark() stamps
// the tick it is about to run, so each batch can be tied to its tick.
//
// Off by default: each entry point pays one predictable branch. Main thread
// only, like the stroke API itself. Canvases (by CanvasId) and layers are
// numbered in the order the tap first sees them since Enable(), so a recording
// does not depend on pointer values, texture ids or layer-id timestamps.

#include <cstdint>
#include <filesystem>
#include <fstream>
#include <string>
#include <unordered_map>
#include <vector>

namespace magerie {

enum class DabTapOp : uint32_t {
    BeginStroke      = 1,   // aux = layer index, aux2 = 1 if the stroke began; StrokeOpts records follow
    StrokeOpts       = 2,   // aux = chunk index (0..); f = eight numeric StrokeOpts fields (Canvas.cpp order)
    Dab              = 3,   // aux = finalFire; f = worldX, worldY, radius, opacity, rotation, wetPull, wetDeposit, wetBlurRadius
    BeginDabBatch    = 4,
    EndDabBatch      = 5,
    CommitStroke     = 6,
    CancelStroke     = 7,
    ClearStrokeLayer = 8,
    RenderDabs       = 9,   // aux = layer index, aux2 = dab count; StrokeOpts records, then one Dab record per dab
    Mark             = 10,  // aux = the harness's tick index (canvas = 0)
    SelectionMask    = 11,  // aux = 1 if a mask is bound, 0 if cleared (mask ids follow allocation order)
    TextureIdentity  = 12,  // after a StrokeOpts set, one per bound texture: aux = slot (DabTapTextureSlot),
                            // aux2 = FNV-1a hash, f = width, height, source (DabTapTextureSource)
};

enum class DabTapTextureSlot : uint32_t { Shape = 1, Grain = 2 };

// What a TextureIdentity's hash covers. A file's bytes are the same on every
// platform, where its decoded pixels may not be (JPEG decoders round
// differently), so a texture loaded from a file is known by its file.
enum class DabTapTextureSource : uint32_t {
    Missing = 0,  // the id is not in the registry (hash 0)
    File    = 1,  // the bytes of the file it was loaded from
    Pixels  = 2,  // its pixels, read back (a texture made at run time)
};

struct DabTapRecord {
    uint32_t op = 0;
    uint32_t canvas = 0;    // first-seen order since Enable(), from 1
    uint32_t aux = 0;
    uint32_t aux2 = 0;
    float    f[8] = {};
};
static_assert(sizeof(DabTapRecord) == 48, "the JS decoder reads 48-byte records");

class DabStreamTap {
public:
    static bool On() { return s_on; }

    // Turn the tap on or off; either way the list and the numbering restart.
    static void Enable(bool on) {
        s_on = on;
        s_records.clear();
        s_canvases.clear();
        s_layers.clear();
        s_fileHashes.clear();
    }

    static void Mark(uint32_t tick) {
        if (!s_on) return;
        DabTapRecord r;
        r.op = static_cast<uint32_t>(DabTapOp::Mark);
        r.aux = tick;
        s_records.push_back(r);
    }

    // Append a record; returns its index (for SetAux2 once the call's
    // outcome is known). `f` holds up to eight values, the rest stay 0.
    static size_t Push(DabTapOp op, const std::string& canvas, uint32_t aux = 0, uint32_t aux2 = 0,
                       const float* f = nullptr, int n = 0) {
        DabTapRecord r;
        r.op = static_cast<uint32_t>(op);
        r.canvas = CanvasIndex(canvas);
        r.aux = aux;
        r.aux2 = aux2;
        for (int i = 0; i < n && i < 8; ++i) r.f[i] = f[i];
        s_records.push_back(r);
        return s_records.size() - 1;
    }

    static void SetAux2(size_t index, uint32_t aux2) {
        if (index < s_records.size()) s_records[index].aux2 = aux2;
    }

    static uint32_t LayerIndex(const std::string& layerId) {
        auto it = s_layers.find(layerId);
        if (it != s_layers.end()) return it->second;
        const uint32_t n = static_cast<uint32_t>(s_layers.size()) + 1;
        s_layers.emplace(layerId, n);
        return n;
    }

    // The records so far, in call order; the list restarts empty.
    static std::vector<DabTapRecord> Take() {
        std::vector<DabTapRecord> out;
        out.swap(s_records);
        return out;
    }

    // FNV-1a, 32 bits: what a TextureIdentity record's hash is.
    static constexpr uint32_t kFnvBasis = 2166136261u;
    static uint32_t Fnv1a(const uint8_t* p, size_t n, uint32_t h = kFnvBasis) {
        for (size_t i = 0; i < n; ++i) {
            h ^= p[i];
            h *= 16777619u;
        }
        return h;
    }

    // The FNV-1a hash of a file's bytes (UTF-8 path), read once per path
    // until the next Enable(); false when the file cannot be read.
    static bool FileHash(const std::string& path, uint32_t& out) {
        auto it = s_fileHashes.find(path);
        if (it == s_fileHashes.end()) {
            std::ifstream file(std::filesystem::path(std::u8string(
                reinterpret_cast<const char8_t*>(path.data()), path.size())), std::ios::binary);
            FileHashEntry e;
            e.ok = static_cast<bool>(file);
            e.hash = kFnvBasis;
            std::vector<char> buf(1 << 16);
            while (e.ok && file) {
                file.read(buf.data(), static_cast<std::streamsize>(buf.size()));
                e.hash = Fnv1a(reinterpret_cast<const uint8_t*>(buf.data()), static_cast<size_t>(file.gcount()), e.hash);
            }
            it = s_fileHashes.emplace(path, e).first;
        }
        out = it->second.hash;
        return it->second.ok;
    }

private:
    // Keyed by CanvasId, not the Canvas's address: a canvas freed and another
    // allocated at the same address within one recording stay two canvases.
    static uint32_t CanvasIndex(const std::string& canvas) {
        auto it = s_canvases.find(canvas);
        if (it != s_canvases.end()) return it->second;
        const uint32_t n = static_cast<uint32_t>(s_canvases.size()) + 1;
        s_canvases.emplace(canvas, n);
        return n;
    }

    struct FileHashEntry {
        bool ok = false;
        uint32_t hash = 0;
    };

    static inline bool s_on = false;
    static inline std::vector<DabTapRecord> s_records;
    static inline std::unordered_map<std::string, uint32_t> s_canvases;
    static inline std::unordered_map<std::string, uint32_t> s_layers;
    static inline std::unordered_map<std::string, FileHashEntry> s_fileHashes;
};

}  // namespace magerie
