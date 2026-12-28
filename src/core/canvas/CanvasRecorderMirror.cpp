// The timelapse mirror (CanvasRecorder.h, "Masked patches"): the recording's
// last frame as a canvas-size CPU copy, each capture written into it in log
// order, so the next patch masks against it and the save hashes it by tiles.
// The copying runs on the encode workers (MirrorLane, #1141); the main thread
// keeps the bookkeeping. Split out of CanvasRecorder.cpp.

#include "canvas/CanvasRecorder.h"
#include "canvas/CanvasRecorderInternal.h"

#include "storage/Sha256.h"

#include <algorithm>
#include <cstring>
#include <utility>

namespace magerie {

using namespace recorder;

namespace {

// The patch's rows, as packed RGBA8, into `dst` (`dstRowBytes` apart):
// from a synchronous read, or from a Ready view in its own layout.
void CopyPatchRows(const std::vector<uint8_t>& rgba, const IRenderer::ReadbackView& view,
                   int w, int h, uint8_t* dst, size_t dstRowBytes) {
    const size_t row = static_cast<size_t>(w) * 4;
    for (int y = 0; y < h; y++) {
        uint8_t* out = dst + static_cast<size_t>(y) * dstRowBytes;
        if (!view.data) {
            std::memcpy(out, rgba.data() + static_cast<size_t>(y) * row, row);
            continue;
        }
        const uint8_t* in = view.data + static_cast<size_t>(y) * view.rowBytes;
        if (view.format == IRenderer::ReadbackFormat::RGBA8) {
            std::memcpy(out, in, row);
            continue;
        }
        for (size_t i = 0; i < row; i += 4) {
            out[i] = in[i + 2]; out[i + 1] = in[i + 1]; out[i + 2] = in[i]; out[i + 3] = in[i + 3];
        }
    }
}

// Only these sub-canvas kinds are masked; a whole-canvas capture founds the
// mirror and stays whole (a source picture is one).
bool MaskableKind(CanvasRecorder::EventKind kind) {
    using K = CanvasRecorder::EventKind;
    return kind == K::Stroke || kind == K::Undo || kind == K::Redo || kind == K::DabDelta;
}

// The frame hash, the manifest's lastFrame: SHA-256 over the frame's dims
// and the digests of its kHashTile-square tiles in row order, lowercase hex
// (CombineTileDigests). Tiled so the mirror's stays current:
// each capture's encode worker hashes the tiles it wrote (SeedTileDigests),
// and a save (main thread) rehashes only tiles none seeded (MirrorHash).
constexpr uint32_t kHashTile = 256;

uint32_t HashTiles(uint32_t n) { return (n + kHashTile - 1) / kHashTile; }

// `rows` rows of `rowBytes`, `stride` apart.
std::string RowsDigest(const uint8_t* at, size_t rowBytes, uint32_t rows, size_t stride) {
    Sha256 s;
    for (uint32_t y = 0; y < rows; y++) s.Update(at + y * stride, rowBytes);
    s.Finalize();
    return s.HexDigest();
}

// Tile (tx, ty) of a w x h packed RGBA8 frame.
std::string TileDigest(const uint8_t* rgba, uint32_t w, uint32_t h, uint32_t tx, uint32_t ty) {
    const uint32_t x0 = tx * kHashTile, y0 = ty * kHashTile;
    const uint32_t tw = std::min(kHashTile, w - x0), th = std::min(kHashTile, h - y0);
    return RowsDigest(rgba + (static_cast<size_t>(y0) * w + x0) * 4, static_cast<size_t>(tw) * 4, th,
                      static_cast<size_t>(w) * 4);
}

} // namespace

namespace recorder {

std::string CombineTileDigests(uint32_t w, uint32_t h, const std::vector<std::string>& digests) {
    Sha256 s;
    const uint8_t dims[8] = {
        uint8_t(w), uint8_t(w >> 8), uint8_t(w >> 16), uint8_t(w >> 24),
        uint8_t(h), uint8_t(h >> 8), uint8_t(h >> 16), uint8_t(h >> 24),
    };
    s.Update(dims, sizeof(dims));
    for (const std::string& d : digests) s.Update(d.data(), d.size());
    s.Finalize();
    return s.HexDigest();
}

} // namespace recorder

void CanvasRecorder::MirrorLane::RunThrough(uint64_t ticket, bool onMain) {
    std::lock_guard<std::mutex> bytesLock(bytesM);
    for (;;) {
        MirrorWrite wr;
        {
            std::lock_guard<std::mutex> lock(queueM);
            if (writes.empty() || (ticket != 0 && writes.front().ticket > ticket)) return;
            wr = std::move(writes.front());
            writes.pop_front();
        }
        PatchPixels& px = *wr.px;
        if (onMain) {
            g_mainMirrorWrites++;
            g_mainMirrorBytes += PatchBytes(wr.w, wr.h);
        }
        if (wr.whole) {
            // A new size takes a new buffer: resize would keep a larger one's
            // capacity, which MirrorBytes would not show.
            if (bytes.size() != PatchBytes(wr.w, wr.h)) std::vector<uint8_t>(PatchBytes(wr.w, wr.h)).swap(bytes);
            w = static_cast<uint32_t>(wr.w);
        }
        const size_t mirrorRow = static_cast<size_t>(w) * 4;
        // TakeIntoMirror checked the patch against the mirror's dims, and the
        // writes before this one, run first, gave the buffer those dims.
        if (bytes.size() < (static_cast<size_t>(wr.y) + wr.h) * mirrorRow) continue;
        uint8_t* at = bytes.data() + static_cast<size_t>(wr.y) * mirrorRow + static_cast<size_t>(wr.x) * 4;
        if (wr.masked) {
            const size_t row = static_cast<size_t>(wr.w) * 4;
            px.under.resize(PatchBytes(wr.w, wr.h));
            for (int y = 0; y < wr.h; y++) {
                std::memcpy(px.under.data() + static_cast<size_t>(y) * row, at + static_cast<size_t>(y) * mirrorRow, row);
            }
        }
        CopyPatchRows(px.rgba, px.view, wr.w, wr.h, at, mirrorRow);
        for (TileJob& job : px.tiles) {
            if (!(job.ox0 > job.x || job.oy0 > job.y || job.ox1 < job.x + job.w || job.oy1 < job.y + job.h)) continue;
            const size_t tileRow = static_cast<size_t>(job.w) * 4;
            const size_t left = static_cast<size_t>(job.ox0 - job.x) * 4;
            const size_t right = static_cast<size_t>(job.ox1 - job.x) * 4;
            job.copy.reserve(tileRow * job.h - (right - left) * (job.oy1 - job.oy0));
            for (uint32_t y = job.y; y < job.y + job.h; y++) {
                const uint8_t* row = bytes.data() + y * mirrorRow + static_cast<size_t>(job.x) * 4;
                if (y < job.oy0 || y >= job.oy1) {
                    job.copy.insert(job.copy.end(), row, row + tileRow);
                } else {
                    job.copy.insert(job.copy.end(), row, row + left);
                    job.copy.insert(job.copy.end(), row + right, row + tileRow);
                }
            }
            g_tileCopies++;
            g_tileCopyBytes += job.copy.size();
        }
    }
}

bool CanvasRecorder::TakeIntoMirror(const PendingCapture& cap, const std::shared_ptr<PatchPixels>& pxp,
                                    uint64_t& ticket) {
    ticket = 0;
    PatchPixels& px = *pxp;
    // No pixels: the capture is lost, and the log will not have it.
    if (!px.view.data && px.rgba.size() < PatchBytes(cap.w, cap.h)) return false;
    const bool whole = cap.x == 0 && cap.y == 0
        && static_cast<uint32_t>(cap.w) == cap.canvasW && static_cast<uint32_t>(cap.h) == cap.canvasH;
    if (whole) {
        _mirrorW = cap.canvasW;
        _mirrorH = cap.canvasH;
        _mirrorTrusted = !(cap.founding || (cap.kind == EventKind::Base && (IsResuming() || _dropResumeBase)));
    } else if (_mirrorW == 0 || _mirrorW != cap.canvasW || _mirrorH != cap.canvasH
               || cap.x < 0 || cap.y < 0 || cap.w <= 0 || cap.h <= 0
               || static_cast<uint32_t>(cap.x + cap.w) > _mirrorW || static_cast<uint32_t>(cap.y + cap.h) > _mirrorH) {
        ReleaseMirror();
        return false;
    }
    const bool masked = !whole && _mirrorTrusted && g_maskedPatches.load() && MaskableKind(cap.kind);
    // The tiles this capture writes are MirrorHash's to rehash until its
    // worker's digests land (SeedTileDigests). The worker hashes each from the
    // capture's pixels plus, for a tile it does not cover, a copy of the rest
    // (its MirrorWrite takes the copy).
    const size_t tilesX = HashTiles(_mirrorW), tiles = tilesX * HashTiles(_mirrorH);
    if (_tileDirty.size() != tiles || _tileWrite.size() != tiles) {
        _tileDirty.assign(tiles, 1);
        _tileWrite.assign(tiles, 0);
    }
    _mirrorSeq++;
    const uint32_t x0 = static_cast<uint32_t>(cap.x), y0 = static_cast<uint32_t>(cap.y);
    const uint32_t x1 = x0 + static_cast<uint32_t>(cap.w), y1 = y0 + static_cast<uint32_t>(cap.h);
    for (uint32_t ty = y0 / kHashTile; ty <= (y1 - 1) / kHashTile; ty++) {
        for (uint32_t tx = x0 / kHashTile; tx <= (x1 - 1) / kHashTile; tx++) {
            TileJob job;
            job.index = static_cast<uint32_t>(ty * tilesX + tx);
            job.x = tx * kHashTile;
            job.y = ty * kHashTile;
            job.w = std::min(kHashTile, _mirrorW - job.x);
            job.h = std::min(kHashTile, _mirrorH - job.y);
            job.ox0 = std::max(job.x, x0);
            job.oy0 = std::max(job.y, y0);
            job.ox1 = std::min(job.x + job.w, x1);
            job.oy1 = std::min(job.y + job.h, y1);
            _tileDirty[job.index] = 1;
            _tileWrite[job.index] = _mirrorSeq;
            px.tiles.push_back(std::move(job));
        }
    }
    MirrorWrite wr;
    wr.px = pxp;
    wr.x = cap.x; wr.y = cap.y; wr.w = cap.w; wr.h = cap.h;
    wr.whole = whole;
    wr.masked = masked;
    {
        std::lock_guard<std::mutex> lock(_mirrorLane->queueM);
        wr.ticket = ++_mirrorLane->issued;
        ticket = wr.ticket;
        _mirrorLane->writes.push_back(std::move(wr));
    }
    // Off-main (#1141): the capture's encode worker runs it. Here otherwise,
    // as the main thread did before.
    if (!_taskQueue || !g_mirrorOffMain.load()) _mirrorLane->RunThrough(ticket, /*onMain*/ true);
    return masked;
}

void CanvasRecorder::ReleaseMirror() {
    // A new lane: writes on their way finish into the old one, which their
    // encodes hold, and it goes with the last of them.
    _mirrorLane = std::make_shared<MirrorLane>();
    _mirrorW = _mirrorH = 0;
    _mirrorTrusted = false;
    std::vector<std::string>().swap(_tileDigests);
    std::vector<uint8_t>().swap(_tileDirty);
    std::vector<uint64_t>().swap(_tileWrite);
}

std::vector<std::string> CanvasRecorder::DigestTiles(const uint8_t* rgba, int x, int y, int w,
                                                     const std::vector<TileJob>& jobs, size_t gridTiles) {
    std::vector<std::string> digests(gridTiles);
    const size_t row = static_cast<size_t>(w) * 4;
    for (const TileJob& j : jobs) {
        if (j.index >= gridTiles) continue;
        const size_t tileRow = static_cast<size_t>(j.w) * 4;
        if (j.copy.empty()) {
            digests[j.index] = RowsDigest(rgba + (j.y - static_cast<uint32_t>(y)) * row
                                              + (j.x - static_cast<uint32_t>(x)) * 4, tileRow, j.h, row);
            continue;
        }
        // The tile's rows in order: the copy's, with the capture's part of
        // the rows it crosses.
        const size_t left = static_cast<size_t>(j.ox0 - j.x) * 4;
        const size_t mid = static_cast<size_t>(j.ox1 - j.ox0) * 4;
        const uint8_t* rest = j.copy.data();
        Sha256 s;
        for (uint32_t r = j.y; r < j.y + j.h; r++) {
            if (r < j.oy0 || r >= j.oy1) {
                s.Update(rest, tileRow);
                rest += tileRow;
                continue;
            }
            s.Update(rest, left);
            s.Update(rgba + (r - static_cast<uint32_t>(y)) * row + (j.ox0 - static_cast<uint32_t>(x)) * 4, mid);
            s.Update(rest + left, tileRow - left - mid);
            rest += tileRow - mid;
        }
        s.Finalize();
        digests[j.index] = s.HexDigest();
    }
    return digests;
}

void CanvasRecorder::SeedTileDigests(uint64_t mirrorSeq, const std::vector<std::string>& digests) {
    if (mirrorSeq == 0 || digests.size() != _tileWrite.size() || _tileDirty.size() != _tileWrite.size()) return;
    if (_tileDigests.size() != _tileWrite.size()) _tileDigests.assign(_tileWrite.size(), std::string{});
    for (size_t i = 0; i < _tileWrite.size(); i++) {
        if (digests[i].empty()) continue;   // a tile it did not write
        if (_tileWrite[i] != mirrorSeq) {   // a later capture wrote it since
            g_refusedTileSeeds++;
            continue;
        }
        _tileDigests[i] = digests[i];
        _tileDirty[i] = 0;
    }
}

bool CanvasRecorder::NeedsFounding() const {
    if (!_recording || _mirrorW != 0 || _needsBridge || IsResuming() || LogEmpty() || !_held.empty()) return false;
    // A whole-canvas capture on its way founds it as it materializes (the
    // first held one is whole too).
    for (const PendingCapture& cap : _pending) {
        if (cap.x == 0 && cap.y == 0 && static_cast<uint32_t>(cap.w) == cap.canvasW
            && static_cast<uint32_t>(cap.h) == cap.canvasH) return false;
    }
    return true;
}

std::string CanvasRecorder::MirrorHash() const {
    const size_t tilesX = HashTiles(_mirrorW), tiles = tilesX * HashTiles(_mirrorH);
    if (_tileDigests.size() != tiles || _tileDirty.size() != tiles) {
        _tileDigests.assign(tiles, std::string{});
        _tileDirty.assign(tiles, 1);
    }
    // Every write owed lands first: its encode has landed already wherever
    // this is asked (LastFrameHash), so this runs none in practice.
    _mirrorLane->RunThrough(0, /*onMain*/ true);
    std::lock_guard<std::mutex> lock(_mirrorLane->bytesM);
    if (_mirrorLane->bytes.size() != static_cast<size_t>(_mirrorW) * _mirrorH * 4) return {};
    for (size_t i = 0; i < tiles; i++) {
        if (!_tileDirty[i]) continue;
        g_mainTileHashes++;
        _tileDigests[i] = TileDigest(_mirrorLane->bytes.data(), _mirrorW, _mirrorH,
                                     static_cast<uint32_t>(i % tilesX), static_cast<uint32_t>(i / tilesX));
        _tileDirty[i] = 0;
    }
    return CombineTileDigests(_mirrorW, _mirrorH, _tileDigests);
}

std::string CanvasRecorder::LastFrameHash() const {
    // The mirror is the log's last frame once every capture on its way has
    // landed: one in flight is in the mirror and not in the log yet.
    if (_lastFrameHash.empty() && _mirrorTrusted && _mirrorW != 0 && _pending.empty() && _encoding.empty()) {
        _lastFrameHash = MirrorHash();
    }
    return _lastFrameHash;
}

} // namespace magerie
