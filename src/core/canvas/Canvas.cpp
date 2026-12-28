#include "canvas/Canvas.h"
#include "canvas/CanvasImpl.h"
#include "canvas/CanvasRecorder.h"
#include "canvas/CanvasTextureOps.h"
#include "canvas/DabStreamTap.h"
#include "canvas/HistoryStore.h"
#include "canvas/PixelStepper.h"
#include "canvas/StrokeModes.h"
#include "renderer/TextureRegistry.h"
#include "renderer/IRenderer.h"
#include "storage/BlobStore.h"
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <unordered_map>
#include <vector>

namespace magerie {


// Dab-stream tap (#770 P0, DabStreamTap.h)

namespace {

// One bound texture, by what it IS rather than its id (ids follow allocation
// order, which differs between runs): its size, and the hash of the file it
// was loaded from or, for a texture made at run time, of its pixels. A port
// that binds the wrong shape or grain diverges here.
void TapTextureIdentity(const std::string& canvas, TextureRegistry* reg, DabTapTextureSlot slot,
                        const std::string& id) {
    if (id.empty()) return;
    int w = 0;
    int h = 0;
    uint32_t hash = 0;
    DabTapTextureSource source = DabTapTextureSource::Missing;
    if (reg && reg->GetTextureInfo(id, w, h)) {
        const std::string path = reg->GetSourcePath(id);
        std::vector<uint8_t> pixels;
        if (!path.empty() && DabStreamTap::FileHash(path, hash)) {
            source = DabTapTextureSource::File;
        } else if (reg->ReadTextureData(id, pixels, w, h)) {
            hash = DabStreamTap::Fnv1a(pixels.data(), pixels.size());
            source = DabTapTextureSource::Pixels;
        }
    }
    const float f[3] = { static_cast<float>(w), static_cast<float>(h), static_cast<float>(source) };
    DabStreamTap::Push(DabTapOp::TextureIdentity, canvas, static_cast<uint32_t>(slot), hash, f, 3);
}

// Every numeric StrokeOpts field, eight per record, in this order (the JS
// decoder in js/tests/test-helpers/dabOracle.ts names them), then the
// identity of each bound texture. A texture id goes in the fields only as
// "has one".
void TapStrokeOpts(const std::string& canvas, TextureRegistry* reg, const StrokeOpts& o) {
    const float v[40] = {
        o.size, o.opacity, o.flow, o.spacing,
        o.hardness, static_cast<float>(static_cast<int>(o.blendMode)), static_cast<float>(o.renderingMode), o.cloneOffsetX,
        o.cloneOffsetY, o.healSeamless ? 1.0f : 0.0f, o.roundness, o.flipX ? 1.0f : 0.0f,
        o.flipY ? 1.0f : 0.0f, o.r, o.g, o.b,
        o.a, o.brushShapeTextureId.empty() ? 0.0f : 1.0f, o.grainTextureId.empty() ? 0.0f : 1.0f, static_cast<float>(o.grainMode),
        o.grainDepth, o.grainScale, o.grade, static_cast<float>(o.grainApply),
        o.grainDetail, o.grainDepthMin, o.buildup, o.alphaLock ? 1.0f : 0.0f,
        o.pull, o.wetMixBlur, o.wetBlur, o.wetEdges,
        o.burntEdges, static_cast<float>(o.burntEdgesBlendMode), o.grainMovement, 0.0f,
        0.0f, 0.0f, 0.0f, 0.0f,
    };
    for (uint32_t chunk = 0; chunk < 5; ++chunk) {
        DabStreamTap::Push(DabTapOp::StrokeOpts, canvas, chunk, 0, v + chunk * 8, 8);
    }
    TapTextureIdentity(canvas, reg, DabTapTextureSlot::Shape, o.brushShapeTextureId);
    TapTextureIdentity(canvas, reg, DabTapTextureSlot::Grain, o.grainTextureId);
}

// aux2 carries the tilt squash (1 - roundness) as float bits: 0 for a round
// dab, so goldens from before the tilt oval are unchanged.
void TapDab(const std::string& canvas, const DabOpts& d) {
    const float f[8] = { d.worldX, d.worldY, d.radius, d.opacity, d.rotation,
                         d.wetPull, d.wetDeposit, d.wetBlurRadius };
    const float squash = 1.0f - d.roundness;
    uint32_t squashBits = 0;
    std::memcpy(&squashBits, &squash, sizeof squashBits);
    DabStreamTap::Push(DabTapOp::Dab, canvas, d.finalFire ? 1u : 0u, squashBits, f, 8);
}

}  // namespace

// Canvas

std::unique_ptr<Canvas> Canvas::Create(const CanvasId& id,
                                       uint32_t width, uint32_t height,
                                       IRenderer& renderer,
                                       TextureRegistry& textureRegistry) {
    auto impl = std::make_unique<CanvasImpl>();
    impl->id              = id;
    impl->width           = width;
    impl->height          = height;
    impl->renderer        = &renderer;
    impl->textureRegistry = &textureRegistry;
    return std::unique_ptr<Canvas>(new Canvas(std::move(impl)));
}

Canvas::Canvas(std::unique_ptr<CanvasImpl> impl) : _impl(std::move(impl)) {}

// Wet path helpers

// A 16F copy of `layerTex` for the wet path's in-place stroke buffer: blank
// 16F + blit. Falls back to a same-format CopyTexture when the backend has no
// 16F (8-bit wet painting is degraded, not broken). Returns "" on failure.
static std::string AllocLayerCopyF16(CanvasImpl& impl, const std::string& layerTex) {
    if (!impl.textureRegistry) return "";
    TextureRegistry& tr = *impl.textureRegistry;
    const int W = static_cast<int>(impl.width);
    const int H = static_cast<int>(impl.height);
    std::string copy = tr.CreateBlankTextureF16(W, H, 0.0f, 0.0f, 0.0f, 0.0f);
    if (!copy.empty()) {
        tr.BlitTexture(copy, layerTex, 0, 0, 0, 0, W, H, /* blendMode */ 0, /* opacity */ 1.0f);
        return copy;
    }
    return tr.CopyTexture(layerTex);
}

// One wet dab: thread StrokeOpts + the per-dab wet terms into a WetStampParams
// and dispatch BrushStampWet. Shared by the interactive Dab() and the
// offscreen RenderDabs() so the two cannot drift.
// Pickup buffer side for a wet stroke: room for dabs up to twice the base
// radius (pressure / dynamics), integer, bounded.
static int WetPickupSide(const StrokeOpts& opts) {
    const int side = static_cast<int>(std::ceil(std::max(1.0f, opts.size) * 4.0f)) + 2;
    return std::max(8, std::min(2048, side));
}

// Release every wet buffer and forget its id. Safe on a partial or empty set.
static void ReleaseWetStrokeBuffers(TextureRegistry& tr, WetStrokeBuffers& b) {
    for (std::string* id : { &b.base, &b.pickup, &b.pickupRef,
                             &b.baseSnap, &b.depSnap, &b.pickupSnap }) {
        if (!id->empty()) tr.ReleaseTexture(*id);
        id->clear();
    }
}

// Allocate the whole wet set for a stroke on `layerTex` whose deposit goes to
// `strokeLayer`, or none of it: on any failure the partial set is released
// and false returned. Shared by BeginStroke and RenderDabs so the two cannot
// drift.
static bool AllocWetStrokeBuffers(CanvasImpl& impl, const std::string& layerTex,
                                  const std::string& strokeLayer, const StrokeOpts& opts,
                                  WetStrokeBuffers& out) {
    if (!impl.textureRegistry) return false;
    TextureRegistry& tr = *impl.textureRegistry;
    WetStrokeBuffers b;
    // The dragged canvas: a 16F copy the drag modifies in place (16F because a
    // light drag moves sub-LSB amounts). The deposit goes to strokeLayer.
    b.base = AllocLayerCopyF16(impl, layerTex);
    if (!b.base.empty()) {
        const int side = WetPickupSide(opts);
        b.pickup = tr.CreateBlankTextureF16(side, side, 0.0f, 0.0f, 0.0f, 0.0f);
        if (b.pickup.empty()) b.pickup = tr.CreateBlankTexture(side, side, 0.0f, 0.0f, 0.0f, 0.0f);
        // 8-bit fallback only if the backend has no 16F, as for the pickup
        // buffer itself: the reference then quantizes to 1/255, which costs
        // precision in the divide, never a hole.
        b.pickupRef = tr.CreateBlankTextureF16(side, side, 0.0f, 0.0f, 0.0f, 0.0f);
        if (b.pickupRef.empty()) b.pickupRef = tr.CreateBlankTexture(side, side, 0.0f, 0.0f, 0.0f, 0.0f);
    }
    // Per-dab tap snapshots (see IRenderer::BrushStampWet). CopyTexture so
    // each matches the format of the buffer it mirrors (F16 or the 8-bit
    // fallback); the contents are overwritten by the per-dab region blit
    // before any tap reads them.
    if (!b.base.empty() && !b.pickup.empty()) {
        b.baseSnap = tr.CopyTexture(b.base);
        b.depSnap = tr.CopyTexture(strokeLayer);
        b.pickupSnap = tr.CopyTexture(b.pickup);
    }
    if (b.base.empty() || b.pickup.empty() || b.pickupRef.empty() ||
        b.baseSnap.empty() || b.depSnap.empty() || b.pickupSnap.empty()) {
        ReleaseWetStrokeBuffers(tr, b);
        return false;
    }
    out = b;
    return true;
}

static void StampWetDab(CanvasImpl& impl, const WetStrokeBuffers& wb,
                        const std::string& depositTex,
                        const DabOpts& d, const StrokeOpts& opts,
                        float prevX, float prevY, bool hasPrev,
                        float grainOffsetX, float grainOffsetY) {
    if (!impl.textureRegistry || wb.base.empty() || depositTex.empty()) return;
    if (wb.pickup.empty() || wb.pickupRef.empty()) return;
    if (wb.baseSnap.empty() || wb.depSnap.empty() || wb.pickupSnap.empty()) return;
    WetStampParams p;
    p.x = d.worldX;
    p.y = d.worldY;
    p.prevX = prevX;
    p.prevY = prevY;
    p.hasPrev = hasPrev;
    p.radius = d.radius;
    p.rotation = d.rotation;
    p.hardness = opts.hardness;
    p.r = opts.r; p.g = opts.g; p.b = opts.b; p.a = opts.a;
    p.opacity = d.opacity;
    p.pull = std::max(0.0f, std::min(1.0f, d.wetPull >= 0.0f ? d.wetPull : opts.pull));
    p.deposit = std::max(0.0f, std::min(1.0f, d.wetDeposit));
    p.strokeOpacity = std::max(0.0f, std::min(1.0f, opts.opacity));
    // Distance-normalised brush-buffer rates so the look does not depend on
    // spacing. R = the buffer's turnover per brush width of travel; Pull
    // splits it between picking up the canvas (pull) and loading fresh paint
    // (1 - pull), so carried colour trails off over ~1 / (R (1 - pull)) widths.
    // The stamp strength (how much of the buffer the canvas takes per dab)
    // reaches pull/2 per quarter width. A dry / fully diluted brush loads no
    // fresh paint but keeps pulling; the first dab of a stroke loads fully.
    //
    // #682: the BUFFER's rates (fresh, pickup) come from the STROKE's pull; only
    // the drag (stampStrength, and the kernel's wet-into-wet mix, which reads
    // p.pull) takes the per-dab value. Jitter is how wet a dab is, not a
    // different brush per dab: Wetness Jitter clamps a dab's pull at 0 (11-25%
    // of Watercolor's dabs), and keyed per dab that dab would take fresh = 1,
    // empty the bristle buffer and drag the empty load back as transparency
    // (#668). So a clamped dab drags nothing and the bristles keep their load;
    // the alpha divides by the stroke's opaque reference
    // (WetStrokeBuffers::pickupRef), so the trail stays continuous.
    {
        const float R = 1.5f;
        const float diam = std::max(1.0f, d.radius * 2.0f);
        const float dist = hasPrev
            ? std::sqrt((d.worldX - prevX) * (d.worldX - prevX) + (d.worldY - prevY) * (d.worldY - prevY))
            : 0.0f;
        const float travel = hasPrev ? std::max(dist, 0.25f) / diam : 1.0f;
        const bool dry = p.deposit <= 0.0f;
        const float strokePull = std::max(0.0f, std::min(1.0f, opts.pull));
        if (strokePull <= 0.0f) {
            p.fresh = dry ? 0.0f : 1.0f;
            p.pickup = 0.0f;
            p.stampStrength = 0.0f;
        } else {
            p.fresh = dry ? 0.0f : (hasPrev ? (1.0f - std::exp(-R * (1.0f - strokePull) * travel)) : 1.0f);
            // #668: the first dab loads the bristles FULLY (1 - exp(-R pull)
            // gives only 0.59 at pull 0.6). A buffer short of its steady state
            // drags the shortfall onto the canvas as transparency, which on an
            // opaque layer thins alpha across the stroke's interior. The alpha
            // does not depend on this since #682 (the kernel divides by the
            // reference load the stroke accumulated); the priming stays because
            // the look was tuned against a brush that starts the stroke loaded.
            p.pickup = hasPrev ? (1.0f - std::exp(-R * strokePull * travel)) : 1.0f;
            // The per-dab pull: a jitter-clamped 0 drags nothing (0 here).
            p.stampStrength = hasPrev ? (1.0f - std::pow(1.0f - p.pull * 0.5f, travel * 4.0f)) : 0.0f;
        }
    }
    // Legacy callers (no per-dab blur): the stroke's blur as a fraction of
    // the dab radius, the same mapping StrokeCoordinator uses.
    p.blurRadius = d.wetBlurRadius >= 0.0f
        ? d.wetBlurRadius
        : std::max(0.0f, opts.wetMixBlur) * d.radius * 0.5f;
    p.renderingMode = opts.renderingMode;
    // Buildup deposits only on a dab's FINAL fire (see Dab()).
    p.buildup = d.finalFire ? opts.buildup : 0.0f;
    p.roundness = opts.roundness * d.roundness;
    p.flipX = opts.flipX;
    p.flipY = opts.flipY;
    p.grainDepth = opts.grainDepth;
    p.grainScale = opts.grainScale;
    p.grainMode = opts.grainMode;
    p.grade = opts.grade;
    p.grainApply = opts.grainApply;
    p.grainDetail = opts.grainDetail;
    p.grainDepthMin = opts.grainDepthMin;
    p.grainOffsetX = grainOffsetX;
    p.grainOffsetY = grainOffsetY;
    p.grainMovement = opts.grainMovement;
    impl.textureRegistry->WriteTexture(wb.base,
        {depositTex, wb.pickup, wb.pickupRef, wb.baseSnap, wb.depSnap, wb.pickupSnap,
         TextureRegistry::Optional(opts.brushShapeTextureId), TextureRegistry::Optional(opts.grainTextureId),
         TextureRegistry::Optional(impl.selectionMaskTextureId)},
        [&](IRenderer& gpu, void* dest, auto tex) {
            const auto [grainW, grainH] = tex.Size(7);
            gpu.BrushStampWet(
                dest, tex[0], tex[1], tex[2], tex[3], tex[4], tex[5], tex[6], tex[7], grainW, grainH, tex[8],
                p);
            return true;
        });
}

static void ClearSelectionMaskRef(CanvasImpl& impl) {
    if (!impl.selectionMaskTextureId.empty() && impl.textureRegistry) {
        impl.textureRegistry->ReleaseTexture(impl.selectionMaskTextureId);
    }
    impl.selectionMaskTextureId.clear();
}

Canvas::~Canvas() {
    if (!_impl || !_impl->textureRegistry) return;

    for (const auto& copy : _impl->historyCopies) _impl->textureRegistry->CancelReadback(copy.ticket);

    // Release stroke-in-progress refcounts so a canvas released
    // mid-stroke doesn't leak textures.
    if (!_impl->preStrokeSnapshot.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->preStrokeSnapshot);
    }
    if (!_impl->alphaLockSnapshot.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->alphaLockSnapshot);
    }
    if (!_impl->strokeLayer.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->strokeLayer);
    }
    if (!_impl->wetBlurBase.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->wetBlurBase);
    }
    if (!_impl->transparentBase.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->transparentBase);
    }
    // The wet set and the live edges preview: a canvas released mid wet
    // stroke must free every one of them.
    ReleaseWetStrokeBuffers(*_impl->textureRegistry, _impl->wetBufs);
    if (!_impl->edgesPreview.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->edgesPreview);
    }
    ClearSelectionMaskRef(*_impl);

    // Release every history snapshot so the GPU memory frees with
    // the Canvas. (N4 history.) Routes through ReleaseHistoryEntry so
    // resize entries free their per-layer snapshots too (#333).
    for (auto& e : _impl->undoStack) _impl->ReleaseHistoryEntry(e);
    for (auto& e : _impl->redoStack) _impl->ReleaseHistoryEntry(e);
    _impl->ReleaseHistoryWalk();   // a walk left open (#766 P2-3)

    if (!_impl->compositeTextureId.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->compositeTextureId);
    }
    if (!_impl->outputTextureId.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->outputTextureId);
    }
    if (!_impl->historyFrameTextureId.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->historyFrameTextureId);
    }

    // Release every layer texture; refcounts drop to zero and the GPU
    // texture is freed.
    for (auto& entry : _impl->layers) {
        if (!entry.textureId.empty()) {
            _impl->textureRegistry->ReleaseTexture(entry.textureId);
        }
        if (!entry.filterTextureId.empty()) {
            _impl->textureRegistry->ReleaseTexture(entry.filterTextureId);
        }
    }
}

Canvas::Canvas(Canvas&& other) noexcept = default;
Canvas& Canvas::operator=(Canvas&& other) noexcept = default;

CanvasId Canvas::Id()     const { return _impl ? _impl->id     : ""; }
uint32_t Canvas::Width()  const { return _impl ? _impl->width  : 0; }
uint32_t Canvas::Height() const { return _impl ? _impl->height : 0; }

// Layers

LayerId Canvas::AddLayer(const LayerProps& props) {
    if (!_impl || !_impl->textureRegistry) return "";

    // Allocate a fully transparent layer texture. Layers added after
    // the initial checkpoint MUST start transparent so they composite
    // over what's below — opaque white covers lower layers (cf. commit
    // afd4f75 in the history-scrubber fix).
    std::string texId = _impl->textureRegistry->CreateBlankTexture(
        static_cast<int>(_impl->width),
        static_cast<int>(_impl->height),
        0.0f, 0.0f, 0.0f, 0.0f
    );
    if (texId.empty()) return "";

    CanvasImpl::LayerEntry entry;
    entry.id        = _impl->id + ":layer-" + std::to_string(_impl->nextLayerSeq++);
    entry.textureId = texId;
    entry.props     = props;
    if (entry.props.name.empty()) {
        entry.props.name = "Layer " + std::to_string(_impl->layers.size() + 1);
    }
    _impl->layers.push_back(entry);
    // Layer stack changed — multi-layer composite cache is stale (#217).
    _impl->compositeDirty = true;
    ++_impl->liveRev;

    // First layer becomes active by default.
    if (_impl->activeLayer.empty()) _impl->activeLayer = entry.id;

    // Snapshot before invoking (see App.cpp for the rationale). A JS
    // callback that re-registers itself can otherwise free the running
    // lambda's captures mid-call.
    if (auto cb = _impl->layerChangedCallback) cb(entry.id, entry.props);
    return entry.id;
}

bool Canvas::RemoveLayer(const LayerId& id) {
    if (!_impl) return false;
    auto it = _impl->FindLayer(id);
    if (it == _impl->layers.end()) return false;

    EnsureTimelapseBase();

    if (_impl->textureRegistry && !it->textureId.empty()) {
        _impl->textureRegistry->ReleaseTexture(it->textureId);
    }
    if (_impl->textureRegistry && !it->filterTextureId.empty()) {
        _impl->textureRegistry->ReleaseTexture(it->filterTextureId);
    }
    _impl->layers.erase(it);
    // Layer stack changed — composite cache is stale (#217).
    _impl->compositeDirty = true;
    ++_impl->liveRev;

    // Timelapse (#461): a removed layer can change pixels anywhere.
    RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::LayerOp),
                            0, 0, static_cast<int32_t>(_impl->width),
                            static_cast<int32_t>(_impl->height));

    // Reactive: bump the active layer if it was the one we removed.
    if (_impl->activeLayer == id) {
        _impl->activeLayer = _impl->layers.empty() ? LayerId{} : _impl->layers.back().id;
    }

    if (auto cb = _impl->layerRemovedCallback) cb(id);
    return true;
}

bool Canvas::MoveLayer(const LayerId& id, size_t toIndex) {
    if (!_impl) return false;
    auto it = _impl->FindLayer(id);
    if (it == _impl->layers.end()) return false;
    if (toIndex >= _impl->layers.size()) toIndex = _impl->layers.size() - 1;
    // No-op move: nothing changes visually — keep the composite cache
    // AND the timelapse log free of it (syncNativeLayersForNode replays
    // layer order idempotently).
    const size_t fromIndex = static_cast<size_t>(std::distance(_impl->layers.begin(), it));
    if (fromIndex == toIndex) return true;

    EnsureTimelapseBase();

    auto entry = *it;
    _impl->layers.erase(it);
    _impl->layers.insert(_impl->layers.begin() + toIndex, entry);
    // Bottom-up blend order changed; composite cache is stale (#217).
    _impl->compositeDirty = true;
    ++_impl->liveRev;
    RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::LayerOp),
                            0, 0, static_cast<int32_t>(_impl->width),
                            static_cast<int32_t>(_impl->height));
    return true;
}

std::vector<LayerId> Canvas::ListLayers() const {
    std::vector<LayerId> out;
    if (!_impl) return out;
    out.reserve(_impl->layers.size());
    for (const auto& entry : _impl->layers) out.push_back(entry.id);
    return out;
}

std::optional<LayerProps> Canvas::GetLayerProps(const LayerId& id) const {
    if (!_impl) return std::nullopt;
    auto it = _impl->FindLayer(id);
    if (it == _impl->layers.end()) return std::nullopt;
    return it->props;
}

bool Canvas::SetLayerProps(const LayerId& id, const LayerProps& props) {
    if (!_impl) return false;
    auto it = _impl->FindLayer(id);
    if (it == _impl->layers.end()) return false;
    // Timelapse (#461): syncNativeLayersForNode re-sets props
    // idempotently on every reconcile, so the recorder must diff the
    // COMPOSITE-relevant fields or every sync would append a
    // full-canvas patch. (The composite cache below still invalidates
    // unconditionally — that one is cheap; a patch is not.)
    const bool visualChange = it->props.visible != props.visible
        || it->props.opacity != props.opacity
        || it->props.blendMode != props.blendMode
        || it->props.clippingMask != props.clippingMask;
    // materializePending=false: an interim prop tick must not flush the
    // previous tick's coalesced pending patch (drag = one event total).
    if (visualChange) EnsureTimelapseBase(/*materializePending*/ false);
    it->props = props;
    // Visibility / opacity / blendMode all feed the composite — mark
    // the cache stale unconditionally rather than diffing prop fields.
    // The cost of one extra rebuild on a no-op prop change is trivial
    // vs. the risk of missing a field (#217).
    _impl->compositeDirty = true;
    ++_impl->liveRev;
    if (visualChange) {
        RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::LayerOp),
                                0, 0, static_cast<int32_t>(_impl->width),
                                static_cast<int32_t>(_impl->height));
    }
    if (auto cb = _impl->layerChangedCallback) cb(it->id, it->props);
    return true;
}

LayerId Canvas::ActiveLayer() const { return _impl ? _impl->activeLayer : LayerId{}; }

void Canvas::SetActiveLayer(const LayerId& id) {
    if (!_impl) return;
    auto it = _impl->FindLayer(id);
    if (it == _impl->layers.end()) return;
    _impl->activeLayer = id;
}

std::string Canvas::LayerTextureId(const LayerId& id) const {
    if (!_impl) return "";
    auto it = _impl->FindLayer(id);
    if (it == _impl->layers.end()) return "";
    return it->textureId;
}

int64_t Canvas::LayerContentRevision(const LayerId& id) const {
    if (!_impl) return -1;
    auto it = _impl->FindLayer(id);
    if (it == _impl->layers.end()) return -1;
    return static_cast<int64_t>(it->contentRev);
}

int64_t Canvas::ContentRevisionForTexture(const std::string& textureId) const {
    if (!_impl || textureId.empty()) return -1;
    for (const auto& layer : _impl->layers) {
        if (layer.textureId == textureId) return static_cast<int64_t>(layer.contentRev);
    }
    return -1;
}

static std::vector<TextureRegistry::LayerInput> BuildCompositeInputs(const CanvasImpl& impl) {
    return BuildCompositeInputsWith(impl,
        [](const CanvasImpl::LayerEntry& l) -> const std::string& { return l.DisplayTexture(); });
}

std::string Canvas::CompositeTextureId() const {
    if (!_impl || _impl->layers.empty() || !_impl->textureRegistry) return "";

    // Collect visible layers in bottom-up order. Locked / clipping-mask
    // / filter layers still participate in the composite — only `visible
    // = false` strips a layer.
    std::vector<const CanvasImpl::LayerEntry*> visible;
    visible.reserve(_impl->layers.size());
    for (const auto& layer : _impl->layers) {
        if (layer.props.visible) visible.push_back(&layer);
    }
    if (visible.empty()) {
        // All layers hidden — fall back to the top layer's id so callers
        // don't dereference an empty string. The pixels there represent
        // the hidden state, which is fine: ImageNode's overlay sits on
        // top of the JS pipeline (which itself shows the right "nothing
        // visible" state) so the visual ends up correct.
        return _impl->layers.back().DisplayTexture();
    }
    // Trivial single-visible-layer at full opacity + Normal blend: skip
    // allocating a composite texture. Mirrors JS `composeLayers`'s
    // optimization where one visible layer at (opacity=1, blend=normal)
    // is returned directly from the engine canvas.
    //
    // A display-override (#388) DISQUALIFIES the fast path: the override id
    // changes every live-filter frame, so returning it directly would churn
    // the displayed id (the Option-A problem). Building a stable composite
    // texture and blending the override into it keeps the displayed id fixed
    // and lets the override update in place. A layer filter's output (#766)
    // disqualifies it too: returning the raw layer would show it unfiltered.
    if (visible.size() == 1
        && !visible[0]->displayTextureId.has_value()
        && visible[0]->filterTextureId.empty()
        && visible[0]->props.opacity >= 1.0f
        && visible[0]->props.blendMode == BlendMode::Normal) {
        return visible[0]->textureId;
    }

    // Multi-visible-layer or non-trivial single-layer (reduced opacity /
    // non-normal blend / display-override) — build a composite. Lazily
    // allocate the composite texture; reuse across calls. Short-circuit when
    // the cache is clean (#217): the only cost is the visibility sweep
    // above plus this branch.
    if (!_impl->compositeDirty && !_impl->compositeTextureId.empty()) {
        return _impl->compositeTextureId;
    }
    if (_impl->compositeTextureId.empty()) {
        _impl->compositeTextureId = _impl->textureRegistry->CreateBlankTexture(
            static_cast<int>(_impl->width),
            static_cast<int>(_impl->height),
            0.0f, 0.0f, 0.0f, 0.0f
        );
        if (_impl->compositeTextureId.empty()) return "";
    }

    // Composite the stack through the shared clip-mask + display-override-aware
    // path. The CompositeLayers primitive overwrites the destination, handles
    // the transparent base + clip-mask groups, and matches `composeLayerRange`
    // JS-side. On the rare primitive failure (chunking-unsafe clip group across
    // a batch boundary, unimplemented platform) degrade to a no-clip per-layer
    // blend — the same edge the JS path's fallback covers, minus clip masks.
    const int w = static_cast<int>(_impl->width);
    const int h = static_cast<int>(_impl->height);
    const std::vector<TextureRegistry::LayerInput> inputs = BuildCompositeInputs(*_impl);
    if (inputs.empty()) {
        _impl->textureRegistry->ClearTexture(_impl->compositeTextureId, 0.0f, 0.0f, 0.0f, 0.0f);
    } else if (_impl->textureRegistry->CompositeLayers(
                   inputs, w, h, _impl->compositeTextureId, /*region*/ nullptr).empty()) {
        _impl->textureRegistry->ClearTexture(_impl->compositeTextureId, 0.0f, 0.0f, 0.0f, 0.0f);
        for (size_t i = 0; i < inputs.size(); i++) {
            const int blendMode = (i == 0) ? 0 : inputs[i].blendMode;
            _impl->textureRegistry->WriteTexture(_impl->compositeTextureId,
                {_impl->compositeTextureId, inputs[i].textureId},
                [&](IRenderer& gpu, void* dest, auto tex) {
                    gpu.BlendTexturesRegion(dest, tex[0], tex[1], blendMode, inputs[i].opacity, 0, 0, w, h);
                    return true;
                });
        }
    }
    _impl->compositeDirty = false;
    return _impl->compositeTextureId;
}

void Canvas::MarkCompositeDirty() {
    if (!_impl) return;
    _impl->compositeDirty = true;
    ++_impl->liveRev;
}

Canvas::CommitStats Canvas::CommitStatsForTests() const {
    return _impl ? _impl->lastCommitStats : CommitStats{};
}

void Canvas::SetFullCommitForTests(bool on) {
    if (_impl) _impl->fullCommitForTests = on;
}

static void AfterHistoryPush(CanvasImpl& impl);  // defined beside the history code

// Process-wide use stamp for the history tiers' LRU order (#766).
static uint64_t NextHistoryStamp() {
    static std::atomic<uint64_t> next{1};
    return next.fetch_add(1, std::memory_order_relaxed);
}

bool Canvas::ResizeCanvas(uint32_t newWidth, uint32_t newHeight,
                          const std::vector<std::pair<LayerId, std::string>>& replacements) {
    if (!_impl || !_impl->textureRegistry) return false;
    if (_impl->strokeInProgress)           return false;
    if (newWidth == 0 || newHeight == 0)   return false;
    if (_impl->layers.empty())             return false;

    EnsureTimelapseBase();

    auto& reg = *_impl->textureRegistry;

    // Build the undo entry: capture the OLD dimensions + every layer's
    // OLD texture (ownership moves from the layer into the entry), then
    // install each caller-provided new-size texture.
    CanvasImpl::HistoryEntry entry;
    entry.isResize = true;
    entry.resizeW  = _impl->width;
    entry.resizeH  = _impl->height;
    entry.layerSnaps.reserve(_impl->layers.size());

    for (auto& layer : _impl->layers) {
        // Transfer the current (old-size) texture into the undo entry.
        entry.layerSnaps.push_back({layer.id, layer.textureId});

        // Find the caller-provided replacement for this layer.
        std::string newTex;
        for (const auto& r : replacements) {
            if (r.first == layer.id && !r.second.empty()) { newTex = r.second; break; }
        }
        layer.contentRev++;   // #493: dims changed, so the pixels did too
        if (!newTex.empty()) {
            reg.RetainTexture(newTex);     // canvas takes its own ref
            layer.textureId = newTex;
        } else {
            // Layer not in replacements — fresh transparent texture at
            // the new size (shouldn't happen on the resize path, which
            // always supplies every layer).
            layer.textureId = reg.CreateBlankTexture(
                static_cast<int>(newWidth), static_cast<int>(newHeight),
                0.0f, 0.0f, 0.0f, 0.0f);
        }
    }

    // Apply the new dimensions and drop the now-wrong-size composite
    // cache so the next CompositeTextureId() reallocates at new dims.
    _impl->width  = newWidth;
    _impl->height = newHeight;
    if (!_impl->compositeTextureId.empty()) {
        reg.ReleaseTexture(_impl->compositeTextureId);
        _impl->compositeTextureId.clear();
    }
    _impl->compositeDirty = true;
    ++_impl->liveRev;

    // New action — clear the redo stack (standard undo invariant).
    for (auto& redo : _impl->redoStack) _impl->ReleaseHistoryEntry(redo);
    _impl->redoStack.clear();

    // Byte budget: the snapshots are old-size, one per layer.
    entry.byteSize = static_cast<size_t>(entry.resizeW) *
                     static_cast<size_t>(entry.resizeH) * 4 *
                     entry.layerSnaps.size();
    entry.serial = _impl->nextHistorySerial++;
    entry.useStamp = NextHistoryStamp();
    _impl->undoStack.push_back(std::move(entry));
    AfterHistoryPush(*_impl);

    // Timelapse (#461): resize is a full-canvas event at the NEW dims —
    // the replay reallocates its scratch from the event's dims.
    RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Resize),
                            0, 0, static_cast<int32_t>(newWidth),
                            static_cast<int32_t>(newHeight));
    return true;
}

// Painting (N2a: round brush, no wet-mix / grain / jitter)
//
// N2 splits into sub-phases. N2a (this commit) implements the minimum
// viable stroke pipeline:
//   - BeginStroke snapshots the layer for undo / cancel
//   - Dab emits a single round BrushStamp
//   - CommitStroke returns the StrokeResult and fires the callback
//   - CancelStroke restores the pre-stroke pixels in place
//
// Brush-shape textures (N2b), wet-mix / edge effects / grain / jitter
// (N2c), and the production swap-over from JS BrushEngine (N2d) land
// in subsequent commits. JS BrushEngine and `usePainting` are
// untouched in N2a; this is the parallel native path that the
// migration will route through later.

bool Canvas::BeginStroke(const LayerId& layer, const StrokeOpts& opts) {
    // The tap records the call as it arrives; aux2 turns 1 if it began.
    size_t tapIndex = SIZE_MAX;
    if (DabStreamTap::On()) {
        const CanvasId tapCanvas = Id();
        tapIndex = DabStreamTap::Push(DabTapOp::BeginStroke, tapCanvas, DabStreamTap::LayerIndex(layer));
        TapStrokeOpts(tapCanvas, _impl ? _impl->textureRegistry : nullptr, opts);
    }
    if (!_impl || !_impl->textureRegistry) return false;
    if (_impl->strokeInProgress)           return false;

    auto it = _impl->FindLayer(layer);
    if (it == _impl->layers.end())  return false;
    if (it->props.locked)           return false;

    // Timelapse Base (#461): the pre-stroke composite is the last moment
    // this canvas is guaranteed clean of the incoming stroke's preview
    // dabs (CommitStroke's composite already shows them).
    EnsureTimelapseBase();

    // Pre-stroke snapshot — feeds StrokeResult.preStrokeTextureId for
    // the JS-side ActionLog. Owned by the texture registry's refcount;
    // released in CommitStroke or CancelStroke. N4 will retain this
    // across commits inside a per-canvas history stack.
    std::string snap = _impl->textureRegistry->CopyTexture(it->textureId);
    if (snap.empty()) return false;

    // Alpha-lock snapshot — at CommitStroke we re-apply this snapshot's
    // alpha mask to the composited layer so the stroke can't expand
    // beyond originally-opaque pixels. Kept separate from
    // preStrokeSnapshot so the two lifecycles stay independent.
    std::string alphaSnap;
    if (opts.alphaLock) {
        alphaSnap = _impl->textureRegistry->CopyTexture(it->textureId);
        if (alphaSnap.empty()) {
            _impl->textureRegistry->ReleaseTexture(snap);
            return false;
        }
    }

    // Stroke layer — dabs paint here. For Smudge mode it starts as a
    // copy of the layer (smudge paints in place); every other mode
    // starts transparent and gets composited at CommitStroke.
    std::string strokeLayer;
    WetStrokeBuffers wetBufs;
    if (opts.blendMode == BlendMode::Smudge || opts.blendMode == BlendMode::Clone ||
        opts.blendMode == BlendMode::Heal) {
        strokeLayer = _impl->textureRegistry->CopyTexture(it->textureId);
    } else {
        // #574 Phase B: the in-flight stroke buffer is RGBA16F.
        //
        // Dabs accumulate here across the whole stroke and composite onto the
        // 8-bit layer ONCE at CommitStroke. At 8 bits a sub-LSB increment
        // rounds to zero every time, so a light-pressure stroke deposited
        // NOTHING: measured, thirty scrubs at flow 0.004 left the layer at 0,
        // and the shipped Ink brush reaches an effective dab alpha of 0.0065
        // with both macro sliders at minimum. 16F holds the partial sums.
        //
        // Storage is untouched: the LAYER, undo snapshots and .mage tiles stay
        // 8-bit, so this costs one transient buffer per in-progress stroke and
        // nothing on disk. Widening storage is #328, deliberately parked.
        //
        // Smudge / Clone / Heal take the branch above instead - they start as a
        // COPY of the layer because they paint in place, so their buffer must
        // match the layer's format.
        strokeLayer = _impl->textureRegistry->CreateBlankTextureF16(
            static_cast<int>(_impl->width),
            static_cast<int>(_impl->height),
            0.0f, 0.0f, 0.0f, 0.0f
        );
        if (strokeLayer.empty()) {
            // Backend could not provide 16F. Fall back rather than fail the
            // stroke: 8-bit painting is the pre-#574 behaviour, not a bug.
            strokeLayer = _impl->textureRegistry->CreateBlankTexture(
                static_cast<int>(_impl->width),
                static_cast<int>(_impl->height),
                0.0f, 0.0f, 0.0f, 0.0f
            );
        }
    }
    if (strokeLayer.empty()) {
        _impl->textureRegistry->ReleaseTexture(snap);
        if (!alphaSnap.empty()) _impl->textureRegistry->ReleaseTexture(alphaSnap);
        return false;
    }

    // Wet path: the dragged canvas, the pickup buffer and its reference, and
    // the per-dab tap snapshots (WetStrokeBuffers). The deposit goes to the
    // transparent strokeLayer above.
    if (IsWetStroke(opts)) {
        if (!AllocWetStrokeBuffers(*_impl, it->textureId, strokeLayer, opts, wetBufs)) {
            _impl->textureRegistry->ReleaseTexture(strokeLayer);
            _impl->textureRegistry->ReleaseTexture(snap);
            if (!alphaSnap.empty()) _impl->textureRegistry->ReleaseTexture(alphaSnap);
            return false;
        }
    }

    // #554 Phase C: with dab capture armed, the FIRST recorded event of a
    // stroke can be a mid-stroke DabDelta — which cannot found a log.
    // Found the Base now, while the composite is still pre-stroke (the
    // entry-hook convention, one hook earlier than the commit's).
    if (_impl->recorder && _impl->recorder->IsRecording()
        && _impl->recorder->DabCaptureEnabled()) {
        EnsureTimelapseBase();
    }
    _impl->timelapseDabDirty = StrokeBounds{};
    _impl->timelapseDabCapturedThisStroke = false;

    _impl->strokeInProgress    = true;
    _impl->currentStrokeLayer  = layer;
    _impl->currentStrokeOpts   = opts;
    _impl->preStrokeSnapshot   = snap;
    _impl->alphaLockSnapshot   = alphaSnap;
    _impl->strokeLayer         = strokeLayer;
    _impl->wetBufs             = wetBufs;
    _impl->smudgePrevX         = 0.0f;
    _impl->smudgePrevY         = 0.0f;
    _impl->smudgeHasPrev       = false;
    _impl->pixelStepper.Reset();
    // Per-stroke grain offset (Moving grain). Two LCG draws give a fresh
    // (x, y) grain sampling offset for this stroke so overlapping strokes
    // fill each other's grain holes instead of stacking to opaque.
    uint32_t& grainRng = opts.hasGrainSeed ? (_impl->grainSeedState = opts.grainSeed) : _impl->grainRngState;
    grainRng = grainRng * 1664525u + 1013904223u;
    _impl->grainOffsetX = static_cast<float>(grainRng % 65536u);
    grainRng = grainRng * 1664525u + 1013904223u;
    _impl->grainOffsetY = static_cast<float>(grainRng % 65536u);
    _impl->currentStrokeBounds = StrokeBounds{};
    // Track the history tiles the stroke touches (#766). The modes that read
    // a neighbourhood get the wider pad CommitStroke's bbox crop uses.
    {
        const bool reachesFurther = opts.wetBlur > 0.0f || opts.wetEdges > 0.0f ||
                                    opts.burntEdges > 0.0f || PathDependent(opts);
        _impl->currentStrokeBounds.trackTiles(static_cast<int>(_impl->width),
                                              static_cast<int>(_impl->height),
                                              reachesFurther ? 16 : 4);
    }
    // #248: clear any stale dab-batch state so a leaked batch (an unpaired
    // EndDabBatch from a thrown catch-up tick) cannot poison this fresh stroke.
    _impl->dabBatchActive      = false;
    _impl->pendingDabs.clear();
    _impl->dabBatchBounds      = StrokeBounds{};
    _impl->activeLayer         = layer;

    // Wash-blur base — pre-blur the snapshot ONCE so per-dab live
    // preview uses it as the composite base without re-blurring per
    // frame. Sigma matches BrushEngine: 5 + wetBlur*40. In-place strokes
    // commit by replace and never read it. The wet path uses this for its
    // LIVE preview and re-blurs its dragged base at commit.
    if (opts.wetBlur > 0.0f && !PaintsInPlace(opts)) {
        const float sigma = 5.0f + opts.wetBlur * 40.0f;
        _impl->wetBlurBase = _impl->textureRegistry->MakeTexture({_impl->preStrokeSnapshot},
            [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.BlurTexture(tex[0], sigma); });
    }

    // Healing: low-pass the pre-stroke snapshot once; brushHeal reads it to
    // swap the cloned patch's low-frequency tone for the destination's.
    // Reuses the wetBlurBase slot (heal takes the smudge/clone commit path,
    // so the wetBlur composite never reads it).
    if (opts.blendMode == BlendMode::Heal) {
        const float healSigma = std::max(2.0f, opts.size * 0.5f);
        _impl->wetBlurBase = _impl->textureRegistry->MakeTexture({_impl->preStrokeSnapshot},
            [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.BlurTexture(tex[0], healSigma); });
    }

    // Live Wet Edges preview buffer: optional; if it cannot be allocated the
    // outline simply appears at lift, as before.
    if (opts.wetEdges > 0.0f && !PaintsInPlace(opts)) {
        _impl->edgesPreview = _impl->textureRegistry->CreateBlankTextureF16(
            static_cast<int>(_impl->width), static_cast<int>(_impl->height),
            0.0f, 0.0f, 0.0f, 0.0f);
    }

    // Transparent base for the in-place live preview (see field docs).
    if (PaintsInPlace(opts)) {
        _impl->transparentBase = _impl->textureRegistry->CreateBlankTexture(
            static_cast<int>(_impl->width),
            static_cast<int>(_impl->height),
            0.0f, 0.0f, 0.0f, 0.0f
        );
    }
    if (tapIndex != SIZE_MAX) DabStreamTap::SetAux2(tapIndex, 1);
    return true;
}

// Recompose the cached multi-layer composite texture in place. No-op
// when no composite texture is allocated (single-layer case returns
// the layer texture directly and never allocates a composite). Called
// from `Dab()` after `LivePreviewComposite` so the cached composite
// stays live during multi-layer strokes — without this refresh the
// composite would only update on the next `CompositeTextureId()` call,
// and playback ticks (which drive ImageNode's native overlay binding)
// are suspended during painting.
//
// `region` (nullable) — #215. When non-null, only the pixels
// inside the region are refreshed; the rest of the cached composite
// stays whatever it was. Used by `Dab()` to skip the full-canvas
// composite cost when only a small dab footprint changed. nullptr →
// full-canvas refresh (byte-identical to pre-#215; the path used by
// `CommitStroke` and any future caller that needs the whole composite).
static void RefreshMultiLayerComposite(CanvasImpl& impl,
                                       const IRenderer::CompositeRegion* region) {
    if (!impl.textureRegistry) return;
    if (impl.compositeTextureId.empty()) return;

    // #199 step 5: route the live-preview composite through the same
    // CompositeLayers primitive as the JS pipeline path. The primitive
    // writes directly into impl.compositeTextureId — no separate clear
    // or per-layer BlendTexturesRegion calls. The shared builder carries
    // clip-mask + display-override (#388) info, so the live composite now
    // honours clip masks like `composeLayerRange` JS-side (step 1, #388).
    std::vector<TextureRegistry::LayerInput> inputs = BuildCompositeInputs(impl);

    const int width  = static_cast<int>(impl.width);
    const int height = static_cast<int>(impl.height);

    if (inputs.empty()) {
        // No visible content. In full-canvas mode, clear the cached
        // composite to transparent so callers reading it see the empty
        // state. In region mode, clearing would clobber pixels outside
        // the region — skip, the composite cache stays as-is and the
        // next `CompositeTextureId()` rebuilds from scratch.
        if (!region) {
            impl.textureRegistry->ClearTexture(impl.compositeTextureId, 0.0f, 0.0f, 0.0f, 0.0f);
        }
        return;
    }

    // One CompositeLayers dispatch into the existing texture, optionally
    // region-clipped (#215). The primitive's 16-layer cap is hidden
    // internally via chunked dispatch (#199 step 7), so layer count
    // isn't gated here. Returns empty only on actual failure
    // (allocation, unimplemented platform, clip-mask group across batch
    // boundary).
    const std::string out = impl.textureRegistry->CompositeLayers(
        inputs, width, height, impl.compositeTextureId, region
    );
    if (!out.empty()) {
        // Full-canvas dispatch fully refreshes the cache; mark clean.
        // Region-clipped dispatch leaves outside-region pixels alone, so
        // the cache is only clean if it was clean before this call. The
        // region-refresh path at the call site guarantees that
        // precondition; we do not touch the flag here for region mode.
        if (!region) impl.compositeDirty = false;
        return;
    }

    // Fallback path. Region clipping would require clearing only the
    // region (no ClearTextureRegion primitive exists yet) — instead, on
    // fallback we degrade gracefully to a full-canvas refresh.
    // Correctness wins over the region perf optimization in the rare
    // clip-mask-across-batch edge case.
    impl.textureRegistry->ClearTexture(impl.compositeTextureId, 0.0f, 0.0f, 0.0f, 0.0f);
    for (size_t i = 0; i < inputs.size(); ++i) {
        const int blendMode = (i == 0) ? 0 : inputs[i].blendMode;
        impl.textureRegistry->WriteTexture(impl.compositeTextureId, {impl.compositeTextureId, inputs[i].textureId},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.BlendTexturesRegion(
                    dest, tex[0], tex[1], blendMode, inputs[i].opacity, 0, 0, width, height);
                return true;
            });
    }
    // Fallback always touches the whole canvas, so the cache is fully
    // refreshed regardless of whether the caller asked for region mode.
    impl.compositeDirty = false;
}

// Convenience for the full-canvas refresh callers. Kept as a separate
// symbol so existing call sites (`CommitStroke`, etc.) read unchanged.
static void RefreshMultiLayerComposite(CanvasImpl& impl) {
    RefreshMultiLayerComposite(impl, /*region*/ nullptr);
}

// Region-clipped refresh keyed off a single dab's footprint. Mirrors
// `LivePreviewComposite`'s bbox math so the composite refresh covers
// the same pixels the live-preview blend just touched. #215.
//
// Dirty-cache interaction (#217): if the cached composite is currently
// dirty, the pixels outside the dab footprint are stale and a region
// refresh would leave them stale. Escalate to a full-canvas refresh in
// that case so the cache is fully consistent before the next read.
// Extra px the live Wet Edges preview rewrites beyond the dab footprint (the
// outline's ~9 px reach + AA). The composite refresh and the timelapse union
// must cover the same, or the SCREEN shows a stale fringe while the layer is
// right. 0 when the live outline is off.
static int LiveEdgesMargin(const CanvasImpl& impl) {
    const StrokeOpts& o = impl.currentStrokeOpts;
    if (PaintsInPlace(o) || o.wetEdges <= 0.0f || impl.edgesPreview.empty()) return 0;
    return 12;
}

// The region forms take the rect a batch touched (StrokeBounds coordinates);
// the footprint forms take one dab's centre + radius. A batch passes its rect,
// not a square on the rect's long side: the composite is recomputed from its
// sources (layer below + stroke buffer), so pixels outside what the batch
// touched would only be rewritten to the values they already hold, and a long
// catch-up tail made that square ~1.6x the rect (#767, 1.07 -> 0.68 ms a frame
// at size 200 on the M4 Pro).
void RefreshMultiLayerCompositeRect(CanvasImpl& impl,
                                    float minX, float minY, float maxX, float maxY) {
    if (!impl.textureRegistry) return;
    if (impl.compositeTextureId.empty()) return;

    if (impl.compositeDirty) {
        RefreshMultiLayerComposite(impl, /*region*/ nullptr);
        return;
    }

    const int W = static_cast<int>(impl.width);
    const int H = static_cast<int>(impl.height);
    int x0 = std::max(0, static_cast<int>(std::floor(minX)) - 1);
    int y0 = std::max(0, static_cast<int>(std::floor(minY)) - 1);
    int x1 = std::min(W, static_cast<int>(std::ceil (maxX)) + 1);
    int y1 = std::min(H, static_cast<int>(std::ceil (maxY)) + 1);
    const int m = LiveEdgesMargin(impl);
    if (m > 0) { x0 = std::max(0, x0 - m); y0 = std::max(0, y0 - m); x1 = std::min(W, x1 + m); y1 = std::min(H, y1 + m); }
    int w  = x1 - x0;
    int h  = y1 - y0;
    if (w <= 0 || h <= 0) return;

    IRenderer::CompositeRegion region{ x0, y0, w, h };
    RefreshMultiLayerComposite(impl, &region);
}

static void RefreshMultiLayerCompositeRegion(CanvasImpl& impl,
                                             float dabX, float dabY, float dabRadius) {
    RefreshMultiLayerCompositeRect(impl, dabX - dabRadius, dabY - dabRadius,
                                   dabX + dabRadius, dabY + dabRadius);
}

// #554 Phase C: accumulate the dab-dirty union for the frame-paced
// DabDelta tick. Only pixels that reached the COMPOSITE count — batched
// dabs join when EndDabBatch flushes them, never at accumulate time (a
// tick between accumulate and flush would otherwise reset a union that
// still owes those footprints).
void IncludeTimelapseDabDirty(CanvasImpl& impl, float x, float y, float r) {
    if (!impl.recorder || !impl.recorder->IsRecording()
        || !impl.recorder->DabCaptureEnabled()) return;
    impl.timelapseDabDirty.include(x, y, r);
}

// Per-dab live-preview composite. Recomputes the layer texture in
// the dab's footprint as `(base composited with strokeLayer using
// brush blendMode + per-stroke opacity)`. Skips destructive effects
// (wetEdges / burntEdges) — those land in CommitStroke against a
// strokeLayer that's been edge-processed.
void LivePreviewCompositeRect(CanvasImpl& impl, const std::string& layerTextureId,
                              float minX, float minY, float maxX, float maxY) {
    if (!impl.textureRegistry) return;
    if (impl.strokeLayer.empty()) return;

    const StrokeOpts& opts = impl.currentStrokeOpts;
    // Clamp the footprint to canvas; add a 1-pixel margin for AA.
    const int W = static_cast<int>(impl.width);
    const int H = static_cast<int>(impl.height);
    int x0 = std::max(0, static_cast<int>(std::floor(minX)) - 1);
    int y0 = std::max(0, static_cast<int>(std::floor(minY)) - 1);
    int x1 = std::min(W, static_cast<int>(std::ceil (maxX)) + 1);
    int y1 = std::min(H, static_cast<int>(std::ceil (maxY)) + 1);
    int w  = x1 - x0;
    int h  = y1 - y0;
    if (w <= 0 || h <= 0) return;
    ++impl.liveRev;   // the dab shows from here: the layer texture is written in place

    if (PaintsInPlace(opts)) {
        // Smudge / Clone / Heal / wet: replace layer pixels with strokeLayer
        // pixels in the dab region. BlendTexturesRegion(layer, transparent, strokeLayer,
        // Normal, 1.0) is exact replace — Porter-Duff over a transparent
        // base preserves the top's premultiplied values verbatim. Falls
        // back to the strokeLayer-as-both-inputs trick if the transparent
        // base failed to allocate (degraded but works for opaque pixels).
        const std::string& smudgeBase = !impl.transparentBase.empty()
            ? impl.transparentBase
            : impl.strokeLayer;
        impl.textureRegistry->WriteTexture(layerTextureId, {smudgeBase, impl.strokeLayer},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.BlendTexturesRegion(dest, tex[0], tex[1], /* blendMode */ 0, /* opacity */ 1.0f,
                                        x0, y0, w, h);
                return true;
            });
        return;
    }

    // Non-smudge: composite strokeLayer onto the snapshot in the dab
    // footprint. Live preview uses snapshot (not wetBlurBase) so the
    // un-blurred canvas stays visible during the stroke; the actual
    // wet-blur composite lands at CommitStroke via blendTexturesMasked
    // restricted to the strokeLayer's alpha mask.
    // The wet path composites over its DRAGGED base instead of the snapshot.
    // Stroke effects (Wet Edges / Burnt Edges / Wash Blur) are NOT applied in
    // the live preview: they are non-local (the outline needs the true wash
    // boundary, the burn every overlap) and a moving stroke leaves visible
    // artifacts when they are recomputed per frame. They land once at commit
    // over the whole canvas (ApplyStrokeEffects), which is exact. The live
    // preview shows the raw stroke, so the outline/burn appear on pen lift.
    const int   compositeBlend   = BlendModeToCompositeInt(opts.blendMode);
    const float compositeOpacity = std::max(0.0f, std::min(1.0f, opts.opacity));
    const std::string& base = (IsWetStroke(opts) && !impl.wetBufs.base.empty())
        ? impl.wetBufs.base : impl.preStrokeSnapshot;
    // Live Wet Edges: re-run the dried-wash outline over the dab region plus
    // its ~9 px reach into edgesPreview, and composite the outlined copy. The
    // outline is local enough that a dab-region window is stable in the body;
    // the moving tip's rim resolves at commit (the slight lift change).
    const std::string* top = &impl.strokeLayer;
    const int m = LiveEdgesMargin(impl);
    if (m > 0) {
        x0 = std::max(0, x0 - m); y0 = std::max(0, y0 - m);
        x1 = std::min(W, x1 + m); y1 = std::min(H, y1 + m);
        w = x1 - x0; h = y1 - y0;
        impl.textureRegistry->WriteTexture(impl.edgesPreview, {impl.strokeLayer},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.ApplyWetEdgesRegion(tex[0], dest, x0, y0, w, h, opts.wetEdges);
                return true;
            });
        top = &impl.edgesPreview;
    }
    impl.textureRegistry->WriteTexture(layerTextureId, {base, *top},
        [&](IRenderer& gpu, void* dest, auto tex) {
            gpu.BlendTexturesRegion(dest, tex[0], tex[1], compositeBlend, compositeOpacity, x0, y0, w, h);
            return true;
        });
}

static void LivePreviewComposite(CanvasImpl& impl, const std::string& layerTextureId,
                                 float dabX, float dabY, float dabRadius) {
    LivePreviewCompositeRect(impl, layerTextureId, dabX - dabRadius, dabY - dabRadius,
                             dabX + dabRadius, dabY + dabRadius);
}

void Canvas::Dab(const DabOpts& dab) {
    const bool stepped = _impl && _impl->pixelStepping;
    if (DabStreamTap::On() && !stepped) TapDab(Id(), dab);
    if (!_impl || !_impl->strokeInProgress) return;
    if (!_impl->textureRegistry)            return;
    if (_impl->strokeLayer.empty())         return;

    // The Pixel brush: the stroke's dabs become whole-pixel dabs, one per
    // pixel stepped through (PixelStepper), each stamped below.
    if (!stepped && PixelTip(_impl->currentStrokeOpts) != 0) {
        _impl->pixelStepping = true;
        _impl->pixelStepper.Step(dab, [this](const DabOpts& d) { Dab(d); });
        _impl->pixelStepping = false;
        return;
    }
    if (dab.radius < 0.5f)                  return;  // sub-pixel dabs do nothing

    auto it = _impl->FindLayer(_impl->currentStrokeLayer);
    if (it == _impl->layers.end()) return;

    const StrokeOpts& opts = _impl->currentStrokeOpts;

    // Dab batch mode (#248): accumulate common-path dabs; EndDabBatch flushes
    // them in one BrushStampBatch + one composite. In-place strokes are
    // path-dependent (each dab reads what the previous one wrote), so those
    // still stamp immediately below even inside a batch.
    if (_impl->dabBatchActive && !PathDependent(opts)) {
        _impl->pendingDabs.push_back(dab);
        _impl->dabBatchBounds.include(dab.worldX, dab.worldY, dab.radius);
        _impl->currentStrokeBounds.include(dab.worldX, dab.worldY, dab.radius);
        return;
    }

    // Smudge: route to BrushSmudge — it reads pixels around the
    // previous dab's position and blends them into the current dab's
    // footprint, writing back to the strokeLayer-which-is-a-canvas-
    // copy. First dab uses (x, y) itself as the previous sample
    // point so the kernel degenerates to a no-op; subsequent dabs
    // pick up the carried position.
    if (opts.blendMode == BlendMode::Smudge) {
        float prevX = _impl->smudgeHasPrev ? _impl->smudgePrevX : dab.worldX;
        float prevY = _impl->smudgeHasPrev ? _impl->smudgePrevY : dab.worldY;
        // `opts.opacity` is the Strength slider in Smudge mode
        // (mirroring BrushEngine.stampSmudgeDab). Hardness is pinned
        // to 1 — softer edges blend twice and feel mushy.
        const float strength = std::max(0.0f, std::min(1.0f, opts.opacity));
        _impl->textureRegistry->WriteTexture(_impl->strokeLayer,
            {TextureRegistry::Optional(_impl->selectionMaskTextureId)},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.BrushSmudge(
                    dest, dab.worldX, dab.worldY, prevX, prevY, dab.radius, /* hardness */ 1.0f, strength,
                    dab.opacity, tex[0]);
                return true;
            });
        _impl->smudgePrevX    = dab.worldX;
        _impl->smudgePrevY    = dab.worldY;
        _impl->smudgeHasPrev  = true;
        _impl->currentStrokeBounds.include(dab.worldX, dab.worldY, dab.radius);
        // #503: inside a dab batch the two composites are hoisted to
        // EndDabBatch — one submission over the union bbox per frame, the
        // same cadence normal batched dabs already have. The STAMP above
        // stays per-dab: smudge reads the previous dab's neighbourhood, so
        // stamps must stay serialized; the composites are display-only and
        // need not be. Outside a batch (direct callers, replay) the per-dab
        // composites are preserved.
        if (_impl->dabBatchActive) {
            _impl->dabBatchBounds.include(dab.worldX, dab.worldY, dab.radius);
            return;
        }
        LivePreviewComposite(*_impl, it->textureId,
                             dab.worldX, dab.worldY, dab.radius);
        // #215: refresh only the dab footprint of the cached multi-
        // layer composite. Pixels outside this footprint are still
        // valid from the previous refresh (or the lazy CompositeTexture
        // Id() build).
        RefreshMultiLayerCompositeRegion(*_impl,
                                         dab.worldX, dab.worldY, dab.radius);
        IncludeTimelapseDabDirty(*_impl, dab.worldX, dab.worldY, dab.radius + LiveEdgesMargin(*_impl));
        return;
    }

    // Clone: stamp pixels sampled from the pre-stroke snapshot at a fixed
    // offset onto the strokeLayer-which-is-a-canvas-copy. Reading the frozen
    // snapshot (not the live strokeLayer) means overlapping dabs never feed
    // back. Hardness comes from the brush; opacity is the per-dab flow. The
    // commit mirrors Smudge (replace in the dab region via LivePreviewComposite).
    if (opts.blendMode == BlendMode::Clone) {
        _impl->textureRegistry->WriteTexture(_impl->strokeLayer,
            {_impl->preStrokeSnapshot, TextureRegistry::Optional(_impl->selectionMaskTextureId)},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.BrushClone(
                    dest, tex[0], dab.worldX, dab.worldY, opts.cloneOffsetX, opts.cloneOffsetY, dab.radius,
                    opts.hardness, dab.opacity, tex[1]);
                return true;
            });
        _impl->currentStrokeBounds.include(dab.worldX, dab.worldY, dab.radius);
        // #503: composites hoisted to EndDabBatch inside a batch (see the
        // Smudge branch); the stamp stays per-dab.
        if (_impl->dabBatchActive) {
            _impl->dabBatchBounds.include(dab.worldX, dab.worldY, dab.radius);
            return;
        }
        LivePreviewComposite(*_impl, it->textureId,
                             dab.worldX, dab.worldY, dab.radius);
        RefreshMultiLayerCompositeRegion(*_impl,
                                         dab.worldX, dab.worldY, dab.radius);
        IncludeTimelapseDabDirty(*_impl, dab.worldX, dab.worldY, dab.radius + LiveEdgesMargin(*_impl));
        return;
    }

    // Heal: tone-matched clone. Same lifecycle as Clone, but BrushHeal reads
    // the pre-blurred snapshot (wetBlurBase slot) to match the destination's
    // low-frequency tone. No-op if the blur wasn't allocated.
    if (opts.blendMode == BlendMode::Heal) {
        _impl->textureRegistry->WriteTexture(_impl->strokeLayer,
            {_impl->preStrokeSnapshot, _impl->wetBlurBase,
             TextureRegistry::Optional(_impl->selectionMaskTextureId)},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.BrushHeal(
                    dest, tex[0], tex[1], dab.worldX, dab.worldY, opts.cloneOffsetX, opts.cloneOffsetY,
                    dab.radius, opts.hardness, dab.opacity, tex[2]);
                return true;
            });
        _impl->currentStrokeBounds.include(dab.worldX, dab.worldY, dab.radius);
        // #503: composites hoisted to EndDabBatch inside a batch (see the
        // Smudge branch); the stamp stays per-dab.
        if (_impl->dabBatchActive) {
            _impl->dabBatchBounds.include(dab.worldX, dab.worldY, dab.radius);
            return;
        }
        LivePreviewComposite(*_impl, it->textureId,
                             dab.worldX, dab.worldY, dab.radius);
        RefreshMultiLayerCompositeRegion(*_impl,
                                         dab.worldX, dab.worldY, dab.radius);
        IncludeTimelapseDabDirty(*_impl, dab.worldX, dab.worldY, dab.radius + LiveEdgesMargin(*_impl));
        return;
    }

    // Non-smudge: dabs paint to the strokeLayer with renderer mode
    // 2 ("stroke-layer"), so renderingMode drives intra-stroke
    // accumulation (Glaze keeps first-down color, Blending does
    // Porter-Duff over). The brush's actual BlendMode is applied
    // at CommitStroke via the strokeLayer→layer composite.

    // Wet path: one BrushStampWet per dab (drag into wetBase, deposit into
    // strokeLayer, pickup buffer carried along). Path-dependent like Smudge:
    // the stamp is per-dab, the display composites hoist to EndDabBatch (#503).
    if (IsWetStroke(opts)) {
        const bool hasPrev = _impl->smudgeHasPrev;
        StampWetDab(*_impl, _impl->wetBufs, _impl->strokeLayer, dab, opts,
                    hasPrev ? _impl->smudgePrevX : dab.worldX,
                    hasPrev ? _impl->smudgePrevY : dab.worldY, hasPrev,
                    _impl->grainOffsetX, _impl->grainOffsetY);
        _impl->smudgePrevX   = dab.worldX;
        _impl->smudgePrevY   = dab.worldY;
        _impl->smudgeHasPrev = true;
        _impl->currentStrokeBounds.include(dab.worldX, dab.worldY, dab.radius);
        if (_impl->dabBatchActive) {
            _impl->dabBatchBounds.include(dab.worldX, dab.worldY, dab.radius);
            return;
        }
        LivePreviewComposite(*_impl, it->textureId,
                             dab.worldX, dab.worldY, dab.radius);
        RefreshMultiLayerCompositeRegion(*_impl,
                                         dab.worldX, dab.worldY, dab.radius);
        IncludeTimelapseDabDirty(*_impl, dab.worldX, dab.worldY, dab.radius + LiveEdgesMargin(*_impl));
        return;
    }

    const float dabR = opts.r, dabG = opts.g, dabB = opts.b;

    // Buildup deposits only on a dab's FINAL fire — catch-up growth
    // re-stamps pass 0 so re-stamping the same dab stays idempotent.
    const float dabBuildup = dab.finalFire ? opts.buildup : 0.0f;

    if (!opts.brushShapeTextureId.empty() && PixelTip(opts) == 0) {
        _impl->textureRegistry->WriteTexture(_impl->strokeLayer,
            {opts.brushShapeTextureId, TextureRegistry::Optional(opts.grainTextureId),
             TextureRegistry::Optional(_impl->selectionMaskTextureId)},
            [&](IRenderer& gpu, void* dest, auto tex) {
                const auto [grainW, grainH] = tex.Size(1);
                gpu.BrushStampTextured(
                    dest, tex[0], dab.worldX, dab.worldY, dab.radius, opts.hardness, dabR, dabG, dabB,
                    opts.a, dab.opacity, kDabBlendModeStrokeLayer, dab.rotation, opts.renderingMode, tex[1],
                    grainW, grainH, opts.grainDepth, opts.grainScale, opts.grainMode, opts.grade, tex[2],
                    opts.roundness * dab.roundness, opts.flipX, opts.flipY, _impl->grainOffsetX,
                    _impl->grainOffsetY, dabBuildup, opts.grainApply, opts.grainDetail, opts.grainDepthMin,
                    opts.grainMovement);
                return true;
            });
    } else {
        _impl->textureRegistry->WriteTexture(_impl->strokeLayer,
            {TextureRegistry::Optional(opts.grainTextureId),
             TextureRegistry::Optional(_impl->selectionMaskTextureId)},
            [&](IRenderer& gpu, void* dest, auto tex) {
                const auto [grainW, grainH] = tex.Size(0);
                gpu.BrushStamp(
                    dest, dab.worldX, dab.worldY, dab.radius, opts.hardness, dabR, dabG, dabB, opts.a,
                    dab.opacity, kDabBlendModeStrokeLayer, opts.renderingMode, tex[0], grainW, grainH,
                    opts.grainDepth, opts.grainScale, opts.grainMode, opts.grade, tex[1],
                    _impl->grainOffsetX, _impl->grainOffsetY, dabBuildup, opts.grainApply, opts.grainDetail,
                    opts.grainDepthMin, PixelTip(opts), opts.grainMovement);
                return true;
            });
    }

    _impl->currentStrokeBounds.include(dab.worldX, dab.worldY, dab.radius);
    LivePreviewComposite(*_impl, it->textureId,
                         dab.worldX, dab.worldY, dab.radius);
    // #215: refresh only the dab footprint of the cached multi-layer
    // composite. Pixels outside this footprint are still valid from
    // the previous refresh (or the lazy CompositeTextureId() build).
    RefreshMultiLayerCompositeRegion(*_impl,
                                     dab.worldX, dab.worldY, dab.radius);
    IncludeTimelapseDabDirty(*_impl, dab.worldX, dab.worldY, dab.radius + LiveEdgesMargin(*_impl));
}

// dst := src inside the rect, exactly (partial and zero alpha included): the
// whole canvas clears and blits; a sub-rect is zeroed by an Erase blit of an
// opaque rect, then blitted (RestoreIntoTexture's pattern), so both write the
// same Normal-blit-over-zero values.
static void ReplaceRect(TextureRegistry& tr, const std::string& dst, const std::string& src,
                        int W, int H, int x, int y, int w, int h) {
    if (x == 0 && y == 0 && w == W && h == H) {
        tr.ClearTexture(dst, 0, 0, 0, 0);
        tr.BlitTexture(dst, src, 0, 0, 0, 0, W, H, /* Normal */ 0, 1.0f);
        return;
    }
    std::string eraser = tr.CreateBlankTexture(w, h, 0.0f, 0.0f, 0.0f, 1.0f);
    if (eraser.empty()) {
        // No eraser: the whole canvas instead, which is the same replace.
        ReplaceRect(tr, dst, src, W, H, 0, 0, W, H);
        return;
    }
    tr.BlitTexture(dst, eraser, x, y, 0, 0, w, h, /* Erase */ 6, 1.0f);
    tr.ReleaseTexture(eraser);
    tr.BlitTexture(dst, src, x, y, x, y, w, h, /* Normal */ 0, 1.0f);
}

// Shared post-dab orchestration: burnt edges, wet edges, the final composite
// (with the wet-blur base mix), the alphaLock restore. CommitStroke
// (interactive) and RenderDabs (offscreen batch) both run it, so a wet-mix
// change lands once.
//
// Inputs are all caller-owned; the helper never takes ownership.
// `strokeLayer` is mutated in place when `opts.burntEdges > 0`. Any
// intermediate textures allocated for wet-edges or wet-blur masking
// are released before return.
//
// `region` (nullable) bounds what lands on the LAYER: CommitStroke passes the
// stroke's padded bounds, RenderDabs nullptr (the whole canvas). Outside the
// bounds the stroke layer is transparent and the layer still holds the
// composite base (the snapshot, or the wet path's dragged copy of the layer),
// so a whole-canvas write would only rewrite the values already there: every
// mode writes inside its dab footprints (the #766 undo crop rests on the same
// fact, with the same pad). The effects themselves (burnt edges, the wet-edges
// copy, the wet-blur and alpha-lock masks) still run over the whole canvas.
static void ApplyStrokeEffects(CanvasImpl& impl,
                               const std::string& layerTextureId,
                               const std::string& strokeLayer,
                               const std::string& baseTextureId,
                               const std::string& wetBlurBase,
                               const std::string& alphaLockSnapshot,
                               const StrokeOpts& opts,
                               const IRenderer::CompositeRegion* region) {
    if (!impl.textureRegistry)  return;
    if (strokeLayer.empty())    return;
    if (layerTextureId.empty()) return;
    TextureRegistry& tr = *impl.textureRegistry;
    const int W = static_cast<int>(impl.width);
    const int H = static_cast<int>(impl.height);
    const int   compositeBlend   = BlendModeToCompositeInt(opts.blendMode);
    const float compositeOpacity = std::max(0.0f, std::min(1.0f, opts.opacity));
    const int rx = region ? region->x : 0;
    const int ry = region ? region->y : 0;
    const int rw = region ? region->w : W;
    const int rh = region ? region->h : H;

    // Burnt-edges is truly destructive (modifies stroke color), so it
    // bakes into strokeLayer; wet-blur's mask then sees the darkened
    // alpha. Wet-edges runs on a TEMP copy — matches JS BrushEngine's
    // `getCompositeSource` — so the wet-blur mask stays at the
    // unmodified strokeLayer alpha. Without this split, the wet-blur
    // mask carried wetEdges modulation and diverged from JS.
    if (opts.burntEdges > 0.0f) {
        tr.WriteTexture(strokeLayer, {},
            [&](IRenderer& gpu, void* dest, auto) {
                gpu.ApplyBurntEdges(dest, opts.burntEdges, opts.burntEdgesBlendMode);
                return true;
            });
    }
    std::string compositeTop = strokeLayer;
    std::string wetEdgesTemp;
    if (opts.wetEdges > 0.0f) {
        wetEdgesTemp = tr.CopyTexture(strokeLayer);
        if (!wetEdgesTemp.empty()) {
            tr.WriteTexture(wetEdgesTemp, {},
                [&](IRenderer& gpu, void* dest, auto) {
                    gpu.ApplyWetEdges(dest, opts.wetEdges);
                    return true;
                });
            compositeTop = wetEdgesTemp;
        }
    }

    // Final composite over the region (the WHOLE canvas for RenderDabs). For interactive strokes,
    // live preview already ran per-dab so the layer is at "(base +
    // strokeLayer-without-edges)" inside the touched footprint; the
    // per-frame composite wasn't applied to pixels outside any dab.
    // For offscreen batch, no live preview ran and this is the first
    // and only composite. Either way, recomposing here:
    //   1. Captures the wetEdges/burntEdges contribution to strokeLayer.
    //   2. Restricts wet-blur to the under-stroke region (live preview
    //      uses snapshot as base, so it doesn't show blur live).
    //   3. Cleans up any rounding/AA at the dab footprint margins.
    if (PaintsInPlace(opts)) {
        // In-place retouch strokes commit by REPLACE.
        ReplaceRect(tr, layerTextureId, strokeLayer, W, H, rx, ry, rw, rh);
        // Tier B (#340): for seamless heal, replace the tone-matched result
        // inside the stroke bbox with a true Poisson (gradient-domain) blend
        // against the pre-stroke snapshot. Commit-only (too heavy per-dab); the
        // live preview shows the Tier-A approximation.
        if (opts.blendMode == BlendMode::Heal && opts.healSeamless &&
            impl.currentStrokeBounds.any && !baseTextureId.empty()) {
            const StrokeBounds& b = impl.currentStrokeBounds;
            const int x0 = static_cast<int>(std::floor(b.minX)) - 2;
            const int y0 = static_cast<int>(std::floor(b.minY)) - 2;
            const int x1 = static_cast<int>(std::ceil(b.maxX)) + 2;
            const int y1 = static_cast<int>(std::ceil(b.maxY)) + 2;
            const int maxDim = std::max(x1 - x0, y1 - y0);
            // Jacobi converges slowly; scale iterations with region size.
            const int iters = std::max(80, std::min(600, maxDim * 6));
            tr.WriteTexture(layerTextureId, {baseTextureId},
                [&](IRenderer& gpu, void* dest, auto tex) {
                    gpu.PoissonHeal(
                        dest, tex[0], opts.cloneOffsetX, opts.cloneOffsetY, x0, y0, x1, y1, iters);
                    return true;
                });
        }
    } else {
        // Build the composite base. With wetBlur active, mix snapshot
        // (sharp) and wetBlurBase (blurred) using the ORIGINAL
        // strokeLayer as the clip mask (not the wetEdges temp — JS
        // uses the unmodified strokeLayer here). Mirrors JS
        // BrushEngine.compositePreview's wetBlur path.
        std::string maskedBase;
        const std::string* base = &baseTextureId;
        if (!wetBlurBase.empty()) {
            maskedBase = tr.MakeTexture({baseTextureId, wetBlurBase, strokeLayer},
                [](IRenderer& gpu, auto tex, int&, int&) {
                    return gpu.BlendTexturesMasked(
                        tex[0], tex[1], tex[2],
                        /* blendMode */ 0,      // Normal
                        /* opacity */   1.0f,
                        /* maskMode */  0       // Clip: out = mix(base, blendResult, mask.a)
                    );
                });
            if (!maskedBase.empty()) base = &maskedBase;
        }
        tr.WriteTexture(layerTextureId, {*base, compositeTop},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.BlendTexturesRegion(
                    dest, tex[0], tex[1], compositeBlend, compositeOpacity, rx, ry, rw, rh);
                return true;
            });
        if (!maskedBase.empty()) tr.ReleaseTexture(maskedBase);
    }
    if (!wetEdgesTemp.empty()) tr.ReleaseTexture(wetEdgesTemp);

    // alphaLock restore — replace the layer's alpha with the
    // pre-stroke snapshot's alpha. BlendTexturesMasked with
    // maskMode=1 (alphaLock) does exactly that: it produces
    // `(layer.rgb unpremul, snapshot.a) premultiplied`. The top
    // parameter is unused (opacity=0 makes it transparent so the
    // Normal-blend result is just `base = layer`); we pass the
    // snapshot for the top slot to avoid allocating a throwaway.
    //
    // The previous implementation used ApplyMask, which masks by
    // LUMINANCE (0.299·R + 0.587·G + 0.114·B). For a non-grayscale
    // mask like a red blob, that scaled the entire layer's alpha
    // by ~0.3 every commit — repeated alphaLock strokes faded the
    // layer toward zero.
    if (!alphaLockSnapshot.empty()) {
        std::string masked = tr.MakeTexture({
                layerTextureId,       // base: colors come from here
                alphaLockSnapshot,    // top: ignored (opacity=0)
                alphaLockSnapshot,    // mask: alpha source
            },
            [](IRenderer& gpu, auto tex, int&, int&) {
                return gpu.BlendTexturesMasked(
                    tex[0], tex[1], tex[2],
                    /* blendMode */ 0,        // Normal
                    /* opacity   */ 0.0f,     // top contributes nothing
                    /* maskMode  */ 1         // alphaLock: out.a = mask.a
                );
            });
        if (!masked.empty()) {
            ReplaceRect(tr, layerTextureId, masked, W, H, rx, ry, rw, rh);
            tr.ReleaseTexture(masked);
        }
    }
}

// Undo snapshot bbox-cropping (brush audit P1a, `undo-full-canvas-snapshot`)
//
// A plain stamp stroke only changes pixels inside its dab bbox, so its undo
// snapshot need only store that region rather than a full-canvas CopyTexture
// (W*H*4 per entry, which collapses undo depth to ~8 levels at 4096^2 under the
// 512MB byte cap). CaptureLayerRegion crops; RestoreLayerFromEntry detects a
// cropped snapshot by its dimensions and does an exact region replace. Every
// stroke crops, the modes that read a neighbourhood included (#766: their
// writes stay inside the dab footprints; see CommitStroke). Layer-op and
// persisted full-canvas entries restore via the original whole-layer path.
// No schema change: "cropped" is inferred from snapshot dims vs canvas dims.

// Region capture is shared with the timelapse recorder — see
// CanvasTextureOps.h (CaptureTextureRegion). Local alias keeps the many
// call sites readable.
static inline std::string CaptureLayerRegion(TextureRegistry& reg, const std::string& srcTexId,
                                             int x, int y, int w, int h) {
    return CaptureTextureRegion(reg, srcTexId, x, y, w, h);
}

// True when an entry's snapshot is bbox-cropped (smaller than the canvas)
// or tiled: anything but a whole-layer snapshot.
static bool EntryIsCropped(CanvasImpl& impl, const CanvasImpl::HistoryEntry& e) {
    if (!e.tiles.empty()) return true;
    if (e.textureSnapshot.empty() || !impl.textureRegistry) return false;
    int w = 0, h = 0;
    if (!impl.textureRegistry->GetTextureInfo(e.textureSnapshot, w, h)) return false;
    return w != static_cast<int>(impl.width) || h != static_cast<int>(impl.height);
}

// Tiled snapshots (#766)
//
// A canvas-wide sweep's bbox is most of the canvas, but its dabs touch a thin
// band of it. A tiled entry keeps only the kHistoryTileSize tiles the stroke
// touched, packed into one atlas. Restore is the same exact replace as a
// cropped entry (Erase the rect, Normal-blit the pixels back), per tile.

static std::string CaptureTiles(TextureRegistry& reg, const std::string& srcTexId,
                                const std::vector<Canvas::HistoryTileRect>& tiles,
                                int atlasCols) {
    const int n = static_cast<int>(tiles.size());
    if (n == 0 || atlasCols <= 0) return "";
    const int t = Canvas::kHistoryTileSize;
    const int rows = (n + atlasCols - 1) / atlasCols;
    std::string atlas = reg.CreateBlankTexture(atlasCols * t, rows * t, 0.0f, 0.0f, 0.0f, 0.0f);
    if (atlas.empty()) return "";
    std::vector<IRenderer::BlitRect> rects(static_cast<size_t>(n));
    for (int i = 0; i < n; i++) {
        const auto& r = tiles[static_cast<size_t>(i)];
        rects[static_cast<size_t>(i)] = { (i % atlasCols) * t, (i / atlasCols) * t, r.x, r.y, r.w, r.h };
    }
    reg.BlitTextureRects(atlas, srcTexId, rects, /* Normal */ 0, 1.0f);
    return atlas;
}

static void RestoreTiles(TextureRegistry& reg, const std::string& dstTexId,
                         const std::string& atlas,
                         const std::vector<Canvas::HistoryTileRect>& tiles, int atlasCols) {
    const int t = Canvas::kHistoryTileSize;
    // Two submissions for the whole set: Erase every rect (an opaque eraser:
    // dst = dst * (1 - 1) = 0), then Normal-blit the atlas back over the
    // cleared rects. Tiles never overlap, so the order within each is free.
    std::vector<IRenderer::BlitRect> erase(tiles.size()), put(tiles.size());
    for (size_t i = 0; i < tiles.size(); i++) {
        const auto& r = tiles[i];
        erase[i] = { r.x, r.y, 0, 0, r.w, r.h };
        put[i]   = { r.x, r.y,
                     static_cast<int>(i % static_cast<size_t>(atlasCols)) * t,
                     static_cast<int>(i / static_cast<size_t>(atlasCols)) * t,
                     r.w, r.h };
    }
    std::string eraser = reg.CreateBlankTexture(t, t, 0.0f, 0.0f, 0.0f, 1.0f);
    if (!eraser.empty()) {
        reg.BlitTextureRects(dstTexId, eraser, erase, /* Erase */ 6, 1.0f);
        reg.ReleaseTexture(eraser);
    }
    reg.BlitTextureRects(dstTexId, atlas, put, /* Normal */ 0, 1.0f);
}

// The pixels of `srcTexId` (dstW x dstH) in the SHAPE of resident entry `e`
// (its tiles, its crop rect, or the whole texture), i.e. what restoring `e`
// into it overwrites. "Cropped" is the restore's own rule (RestoreIntoTexture:
// snapshot dims differ from the destination's). Undo / Redo capture the
// opposite entry with it (CaptureEntryShape); the history walk captures its
// patches with it at the reconstruction's dims, which differ from the
// canvas's past a crossed resize (#766 P2-3).
static std::string CaptureEntryShapeAt(TextureRegistry& reg, const CanvasImpl::HistoryEntry& e,
                                       const std::string& srcTexId, int dstW, int dstH) {
    if (!e.tiles.empty()) return CaptureTiles(reg, srcTexId, e.tiles, e.atlasCols);
    int sw = 0, sh = 0;
    if (!e.textureSnapshot.empty() && reg.GetTextureInfo(e.textureSnapshot, sw, sh) &&
        (sw != dstW || sh != dstH)) {
        return CaptureLayerRegion(reg, srcTexId, e.boundsX, e.boundsY, e.boundsW, e.boundsH);
    }
    return reg.CopyTexture(srcTexId);
}

// What Undo / Redo capture as the opposite entry, at the canvas dims.
static std::string CaptureEntryShape(CanvasImpl& impl, const CanvasImpl::HistoryEntry& e,
                                     const std::string& srcTexId) {
    return CaptureEntryShapeAt(*impl.textureRegistry, e, srcTexId,
                               static_cast<int>(impl.width), static_cast<int>(impl.height));
}

// Exact-replace restore of entry `e`'s snapshot into `dstTexId` (dstW x dstH).
static void RestoreEntryInto(TextureRegistry& reg, const std::string& dstTexId,
                             int dstW, int dstH, const CanvasImpl::HistoryEntry& e) {
    if (!e.tiles.empty()) {
        RestoreTiles(reg, dstTexId, e.textureSnapshot, e.tiles, e.atlasCols);
        return;
    }
    RestoreIntoTexture(reg, dstTexId, dstW, dstH, e.textureSnapshot, e.boundsX, e.boundsY);
}

// The tiles a stroke touched, clipped to the canvas, or empty when tiling
// would not save much over the padded bbox [x0,x1) x [y0,y1).
static std::vector<Canvas::HistoryTileRect> TouchedTiles(const StrokeBounds& b,
                                                        int cw, int ch,
                                                        int x0, int y0, int x1, int y1) {
    std::vector<Canvas::HistoryTileRect> out;
    if (b.tiles.empty()) return out;
    const int t = Canvas::kHistoryTileSize;
    int64_t area = 0;
    for (int ty = 0; ty < b.tileRows; ty++) {
        for (int tx = 0; tx < b.tileCols; tx++) {
            if (!b.tiles[static_cast<size_t>(ty) * b.tileCols + tx]) continue;
            Canvas::HistoryTileRect r;
            r.x = tx * t; r.y = ty * t;
            r.w = std::min(t, cw - r.x); r.h = std::min(t, ch - r.y);
            area += static_cast<int64_t>(r.w) * r.h;
            out.push_back(r);
        }
    }
    // Worth it only when the tiles cover clearly less than the bbox crop.
    const int64_t bboxArea = static_cast<int64_t>(x1 - x0) * (y1 - y0);
    if (out.empty() || area * 4 > bboxArea * 3) out.clear();
    return out;
}

void Canvas::FlushHeldPixel() {
    if (!_impl || !_impl->strokeInProgress) return;
    // The Pixel brush's held-back pixel lands now, outside any dab batch.
    if (PixelTip(_impl->currentStrokeOpts) != 0) {
        const bool batch = _impl->dabBatchActive;
        _impl->dabBatchActive = false;
        _impl->pixelStepping = true;
        _impl->pixelStepper.Flush([this](const DabOpts& d) { Dab(d); });
        _impl->pixelStepping = false;
        _impl->dabBatchActive = batch;
    }
}

StrokeResult Canvas::CommitStroke() {
    if (DabStreamTap::On()) DabStreamTap::Push(DabTapOp::CommitStroke, Id());
    StrokeResult result;
    if (!_impl || !_impl->strokeInProgress) return result;

    FlushHeldPixel();

    auto releaseStrokeRefs = [&]() {
        if (!_impl->textureRegistry) return;
        if (!_impl->preStrokeSnapshot.empty()) {
            _impl->textureRegistry->ReleaseTexture(_impl->preStrokeSnapshot);
        }
        if (!_impl->alphaLockSnapshot.empty()) {
            _impl->textureRegistry->ReleaseTexture(_impl->alphaLockSnapshot);
        }
        if (!_impl->strokeLayer.empty()) {
            _impl->textureRegistry->ReleaseTexture(_impl->strokeLayer);
        }
        if (!_impl->wetBlurBase.empty()) {
            _impl->textureRegistry->ReleaseTexture(_impl->wetBlurBase);
        }
        if (!_impl->transparentBase.empty()) {
            _impl->textureRegistry->ReleaseTexture(_impl->transparentBase);
        }
        // Releases AND forgets the ids (the only set that does), so the
        // clears after each releaseStrokeRefs() below do not list it.
        ReleaseWetStrokeBuffers(*_impl->textureRegistry, _impl->wetBufs);
        if (!_impl->edgesPreview.empty()) {
            _impl->textureRegistry->ReleaseTexture(_impl->edgesPreview);
        }
    };

    auto it = _impl->FindLayer(_impl->currentStrokeLayer);
    if (it == _impl->layers.end()) {
        // Layer was removed mid-stroke. Drop the snapshots + strokeLayer.
        releaseStrokeRefs();
        _impl->preStrokeSnapshot.clear();
        _impl->alphaLockSnapshot.clear();
        _impl->strokeLayer.clear();
        _impl->wetBlurBase.clear();
        _impl->transparentBase.clear();
        _impl->edgesPreview.clear();
        _impl->strokeInProgress = false;
        _impl->currentStrokeLayer.clear();
        _impl->currentStrokeBounds = StrokeBounds{};
        return result;
    }

    const StrokeOpts& opts = _impl->currentStrokeOpts;

    // Wet path: the composite base is the DRAGGED canvas, and the wash blur
    // (if any) is taken from it now, since it changed during the stroke.
    const bool wet = IsWetStroke(opts) && !_impl->wetBufs.base.empty();
    if (wet && opts.wetBlur > 0.0f) {
        if (!_impl->wetBlurBase.empty()) _impl->textureRegistry->ReleaseTexture(_impl->wetBlurBase);
        const float sigma = 5.0f + opts.wetBlur * 40.0f;
        _impl->wetBlurBase = _impl->textureRegistry->MakeTexture({_impl->wetBufs.base},
            [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.BlurTexture(tex[0], sigma); });
    }
    result.layerId             = _impl->currentStrokeLayer;
    result.preStrokeTextureId  = _impl->preStrokeSnapshot;
    result.postStrokeTextureId = it->textureId;
    if (_impl->currentStrokeBounds.any) {
        const auto& b = _impl->currentStrokeBounds;
        result.boundsX = static_cast<int32_t>(std::floor(b.minX));
        result.boundsY = static_cast<int32_t>(std::floor(b.minY));
        result.boundsW = static_cast<int32_t>(std::ceil (b.maxX - b.minX));
        result.boundsH = static_cast<int32_t>(std::ceil (b.maxY - b.minY));
    }
    // The modes that read a neighbourhood or carry edge effects reach a few px
    // past the dab bbox (AA, the edge outline, heal's Poisson pass at +-2): a
    // wider pad. The undo crop below uses the same rect, which is what holds
    // it: paint-history-crop.test.tsx restores the WHOLE layer from it.
    const bool reachesFurther = opts.wetBlur > 0.0f || opts.wetEdges > 0.0f ||
                                opts.burntEdges > 0.0f || PathDependent(opts);
    const int cw = static_cast<int>(_impl->width);
    const int ch = static_cast<int>(_impl->height);
    IRenderer::CompositeRegion commitRect{ 0, 0, cw, ch };
    bool bounded = false;
    if (_impl->currentStrokeBounds.any && !_impl->fullCommitForTests) {
        const int pad = reachesFurther ? 16 : 4;
        const int x0 = std::max(0, result.boundsX - pad);
        const int y0 = std::max(0, result.boundsY - pad);
        const int x1 = std::min(cw, result.boundsX + result.boundsW + pad);
        const int y1 = std::min(ch, result.boundsY + result.boundsH + pad);
        if (x1 > x0 && y1 > y0) { commitRect = { x0, y0, x1 - x0, y1 - y0 }; bounded = true; }
    }

    // Commit over the stroke's padded bounds only (the whole canvas when the
    // stroke has none): outside them the write would restore what is there.
    ApplyStrokeEffects(*_impl, it->textureId, _impl->strokeLayer,
                       wet ? _impl->wetBufs.base : _impl->preStrokeSnapshot, _impl->wetBlurBase,
                       _impl->alphaLockSnapshot, opts, bounded ? &commitRect : nullptr);
    // ApplyStrokeEffects writes the final stroke composite (with wet/burnt
    // edges, wet-blur, alphaLock) onto the layer, which differs from the
    // per-dab live preview the cached composite followed (#217). Only the
    // commit rect changed, so a clean cache refreshes just that rect, the
    // #215 region refresh the dabs use; a dirty one stays dirty for the next
    // CompositeTextureId() to rebuild in full.
    _impl->lastCommitStats = Canvas::CommitStats{ commitRect.x, commitRect.y, commitRect.w, commitRect.h,
                                                  Canvas::CommitStats::Composite::Lazy };
    if (bounded && !_impl->compositeDirty && !_impl->compositeTextureId.empty()) {
        RefreshMultiLayerComposite(*_impl, &commitRect);
        _impl->lastCommitStats.composite = Canvas::CommitStats::Composite::Region;
    } else {
        _impl->compositeDirty = true;
        ++_impl->liveRev;
    }

    if (auto cb = _impl->strokeCommittedCallback) cb(result);

    // N4 history: transfer ownership of the pre-stroke snapshot to the undo
    // stack via the public helper (which also clears redo and caps depth).
    // P1a: crop the snapshot to the painted bbox, for EVERY stroke (#766).
    // The modes that read a neighbourhood still write only inside the dab
    // footprints, which the bbox already includes: wet blur's blurred base is
    // masked by the stroke layer's alpha, the wet / burnt edge kernels return
    // early where the stroke alpha is zero, and smudge / clone / heal / the
    // wet-mix pull stamp within each dab's radius (heal's Poisson pass writes
    // within the bbox +-2). A FULL-canvas snapshot costs 64 MB a stroke at
    // 4096^2 and collapses undo depth on big canvases. These modes get a
    // wider pad as margin over AA and the edge outline's reach.
    // paint-history-crop.test.tsx holds undo AND redo byte-exact per mode.
    if (!_impl->preStrokeSnapshot.empty()) {
        std::string snapToPush = std::move(_impl->preStrokeSnapshot);
        _impl->preStrokeSnapshot.clear();
        int pushX = 0, pushY = 0;
        int pushW = static_cast<int>(_impl->width);
        int pushH = static_cast<int>(_impl->height);
        if (_impl->currentStrokeBounds.any) {
            // Pad the bbox to cover stamp AA fringe + sub-pixel rounding,
            // clamp to canvas. The crop reads from the pre-stroke snapshot we
            // are about to push, so the captured pixels are the pre-stroke
            // layer state inside the bbox.
            const int pad = reachesFurther ? 16 : 4;
            int x0 = std::max(0, result.boundsX - pad);
            int y0 = std::max(0, result.boundsY - pad);
            int x1 = std::min(cw, result.boundsX + result.boundsW + pad);
            int y1 = std::min(ch, result.boundsY + result.boundsH + pad);
            int w = x1 - x0, h = y1 - y0;
            // Tiles first (#766): a long sweep touches a band of its bbox.
            // Not for seamless heal, whose Poisson pass rewrites the whole
            // bbox, not just the dab footprints.
            const bool poissonWholeBox = opts.blendMode == BlendMode::Heal && opts.healSeamless;
            std::vector<HistoryTileRect> tiles = poissonWholeBox
                ? std::vector<HistoryTileRect>{}
                : TouchedTiles(_impl->currentStrokeBounds, cw, ch, x0, y0, x1, y1);
            if (!tiles.empty()) {
                // Rows of at most 64 tiles (8192 px), as even as the count
                // allows, so the atlas wastes at most one row-end slot per row.
                const int n = static_cast<int>(tiles.size());
                const int rows = (n + 63) / 64;
                const int cols = (n + rows - 1) / rows;
                std::string atlas = CaptureTiles(*_impl->textureRegistry, snapToPush, tiles, cols);
                if (!atlas.empty()) {
                    _impl->textureRegistry->ReleaseTexture(snapToPush);
                    PushPaintHistoryEntry(_impl->currentStrokeLayer, std::move(atlas),
                                          x0, y0, w, h, std::move(tiles), cols);
                    snapToPush.clear();
                }
            }
            // Only crop when it actually saves memory (skip near-full bboxes).
            if (!snapToPush.empty() && w > 0 && h > 0 &&
                static_cast<int64_t>(w) * h < static_cast<int64_t>(cw) * ch) {
                std::string cropped = CaptureLayerRegion(*_impl->textureRegistry,
                                                         snapToPush, x0, y0, w, h);
                if (!cropped.empty()) {
                    _impl->textureRegistry->ReleaseTexture(snapToPush);
                    snapToPush = std::move(cropped);
                    pushX = x0; pushY = y0; pushW = w; pushH = h;
                }
            }
        }
        if (!snapToPush.empty()) {
            PushPaintHistoryEntry(_impl->currentStrokeLayer, std::move(snapToPush),
                                  pushX, pushY, pushW, pushH);
        }
    }

    // Release the remaining stroke-only refcounts. preStrokeSnapshot
    // is already empty (transferred above) so releaseStrokeRefs
    // skips it.
    releaseStrokeRefs();
    _impl->preStrokeSnapshot.clear();
    _impl->alphaLockSnapshot.clear();
    _impl->strokeLayer.clear();
    _impl->wetBlurBase.clear();
    _impl->transparentBase.clear();
    _impl->edgesPreview.clear();
    _impl->currentStrokeLayer.clear();
    _impl->currentStrokeBounds = StrokeBounds{};
    _impl->strokeInProgress    = false;

    return result;
}

void Canvas::CancelStroke() {
    if (DabStreamTap::On()) DabStreamTap::Push(DabTapOp::CancelStroke, Id());
    if (!_impl || !_impl->strokeInProgress) return;
    if (!_impl->textureRegistry) {
        _impl->strokeInProgress = false;
        return;
    }

    // Live preview modified the layer in place — restore it from
    // the pre-stroke snapshot via clear + blit.
    auto it = _impl->FindLayer(_impl->currentStrokeLayer);
    if (it != _impl->layers.end() && !_impl->preStrokeSnapshot.empty()) {
        _impl->textureRegistry->ClearTexture(it->textureId, 0, 0, 0, 0);
        _impl->textureRegistry->BlitTexture(
            it->textureId, _impl->preStrokeSnapshot,
            /* dstX */ 0, /* dstY */ 0,
            /* srcX */ 0, /* srcY */ 0,
            static_cast<int>(_impl->width),
            static_cast<int>(_impl->height),
            /* blendMode */ 0,  // Normal
            /* opacity   */ 1.0f
        );
        // The cached composite was kept in sync with the mid-stroke
        // layer texture by `Dab()`'s region refresh; now the layer
        // texture has been reverted, so the cache is stale (#217).
        _impl->compositeDirty = true;
        ++_impl->liveRev;
    }

    // #554 Phase C: mid-stroke DabDeltas already show partial-stroke
    // pixels the cancel just reverted, and a cancel pushes NO history
    // entry — no OnMutation patch will ever cover this region. Capture an
    // unpaced DabDelta of the RESTORED composite over the stroke's bounds
    // (plus any uncaptured dirt, which can exceed them after a
    // ClearStrokeLayer wipe) so replay un-draws too.
    if (_impl->recorder && _impl->timelapseDabCapturedThisStroke
        && _impl->recorder->IsRecording() && _impl->recorder->DabCaptureEnabled()) {
        StrokeBounds b = _impl->currentStrokeBounds;
        if (_impl->timelapseDabDirty.any) {
            b.include(_impl->timelapseDabDirty.minX, _impl->timelapseDabDirty.minY, 0.0f);
            b.include(_impl->timelapseDabDirty.maxX, _impl->timelapseDabDirty.maxY, 0.0f);
        }
        if (b.any) {
            const int32_t x0 = static_cast<int32_t>(std::floor(b.minX)) - 1;
            const int32_t y0 = static_cast<int32_t>(std::floor(b.minY)) - 1;
            const int32_t x1 = static_cast<int32_t>(std::ceil(b.maxX)) + 1;
            const int32_t y1 = static_cast<int32_t>(std::ceil(b.maxY)) + 1;
            const std::string comp = CompositeTextureId();   // rebuilds (dirty)
            if (!comp.empty()) {
                _impl->recorder->CaptureDabDelta(comp, _impl->width, _impl->height,
                                                 x0, y0, x1 - x0, y1 - y0);
            }
        }
    }
    _impl->timelapseDabDirty = StrokeBounds{};
    _impl->timelapseDabCapturedThisStroke = false;

    if (!_impl->preStrokeSnapshot.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->preStrokeSnapshot);
    }
    if (!_impl->alphaLockSnapshot.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->alphaLockSnapshot);
    }
    if (!_impl->strokeLayer.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->strokeLayer);
    }
    if (!_impl->wetBlurBase.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->wetBlurBase);
    }
    if (!_impl->transparentBase.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->transparentBase);
    }
    // The whole wet set, snapshots included: a cancelled wet stroke must free
    // its three snapshots as well as the pickup buffer.
    ReleaseWetStrokeBuffers(*_impl->textureRegistry, _impl->wetBufs);
    if (!_impl->edgesPreview.empty()) {
        _impl->textureRegistry->ReleaseTexture(_impl->edgesPreview);
    }
    _impl->preStrokeSnapshot.clear();
    _impl->alphaLockSnapshot.clear();
    _impl->strokeLayer.clear();
    _impl->wetBlurBase.clear();
    _impl->transparentBase.clear();
    _impl->edgesPreview.clear();
    _impl->currentStrokeLayer.clear();
    _impl->currentStrokeBounds = StrokeBounds{};
    _impl->strokeInProgress    = false;
    _impl->pixelStepper.Reset();
}

void Canvas::ClearStrokeLayer() {
    if (DabStreamTap::On()) DabStreamTap::Push(DabTapOp::ClearStrokeLayer, Id());
    if (!_impl || !_impl->textureRegistry || !_impl->strokeInProgress) return;

    if (IsWetStroke(_impl->currentStrokeOpts)) {
        // Wet path: clear the deposit buffer, reset the dragged base to the
        // pre-stroke pixels (keeping its 16F allocation), empty the brush.
        if (!_impl->strokeLayer.empty()) {
            _impl->textureRegistry->ClearTexture(_impl->strokeLayer, 0.0f, 0.0f, 0.0f, 0.0f);
        }
        if (!_impl->preStrokeSnapshot.empty() && !_impl->wetBufs.base.empty()) {
            _impl->textureRegistry->ClearTexture(_impl->wetBufs.base, 0.0f, 0.0f, 0.0f, 0.0f);
            _impl->textureRegistry->BlitTexture(
                _impl->wetBufs.base, _impl->preStrokeSnapshot,
                0, 0, 0, 0,
                static_cast<int>(_impl->width), static_cast<int>(_impl->height),
                /* blendMode */ 0, /* opacity */ 1.0f);
        }
        // A clean brush: the load AND its opaque reference (#682) go together,
        // or the next drag divides a fresh load by a stale reference.
        if (!_impl->wetBufs.pickup.empty()) {
            _impl->textureRegistry->ClearTexture(_impl->wetBufs.pickup, 0.0f, 0.0f, 0.0f, 0.0f);
        }
        if (!_impl->wetBufs.pickupRef.empty()) {
            _impl->textureRegistry->ClearTexture(_impl->wetBufs.pickupRef, 0.0f, 0.0f, 0.0f, 0.0f);
        }
    } else if (_impl->currentStrokeOpts.blendMode == BlendMode::Smudge ||
               _impl->currentStrokeOpts.blendMode == BlendMode::Clone ||
               _impl->currentStrokeOpts.blendMode == BlendMode::Heal) {
        // Smudge / Clone paint in place on a copy of the layer; reset that copy
        // to the PRE-stroke pixels (the live layer is already mid-stroke).
        if (!_impl->preStrokeSnapshot.empty()) {
            if (!_impl->strokeLayer.empty())
                _impl->textureRegistry->ReleaseTexture(_impl->strokeLayer);
            _impl->strokeLayer = _impl->textureRegistry->CopyTexture(_impl->preStrokeSnapshot);
        }
    } else if (!_impl->strokeLayer.empty()) {
        _impl->textureRegistry->ClearTexture(_impl->strokeLayer, 0.0f, 0.0f, 0.0f, 0.0f);
    }

    // Dabs already batched belong to the layer we just wiped - flushing
    // them would re-stamp ink the caller asked to remove. (Callers
    // re-fire their whole buffer after a clear, so they come back.)
    // The Pixel brush's held pixel too: the re-fire starts a fresh walk.
    _impl->pendingDabs.clear();
    _impl->dabBatchBounds = StrokeBounds{};
    _impl->pixelStepper.Reset();

    // Wipe the LIVE PREVIEW over the region the removed ink occupied.
    // Dab() only refreshes its own footprint, so without this the layer
    // texture (and the composite built from it) keeps showing the old
    // stamp anywhere the re-stamp doesn't land. Callers that re-stamp in
    // place (the width catch-up's tip-zone re-fire) never noticed;
    // QuickShape's live edit moves the shape, so every frame left its
    // shape behind as a trail - worst on a fast drag, where consecutive
    // shapes stop overlapping. CommitStroke writes only the post-clear
    // bounds, so this wipe is also what leaves the removed ink's region at
    // the pre-stroke pixels in the committed layer.
    if (_impl->currentStrokeBounds.any) {
        auto it = _impl->FindLayer(_impl->currentStrokeLayer);
        if (it != _impl->layers.end()) {
            const StrokeBounds& b = _impl->currentStrokeBounds;
            LivePreviewCompositeRect(*_impl, it->textureId, b.minX, b.minY, b.maxX, b.maxY);
            RefreshMultiLayerCompositeRect(*_impl, b.minX, b.minY, b.maxX, b.maxY);
            // #554 Phase C: the wipe reverted composite pixels that a
            // captured DabDelta may already show — and the re-stamp can
            // land ELSEWHERE (QuickShape's live edit moves the shape),
            // so the commit patch (post-clear bounds) may never cover
            // this region. Mark it dirty; the next tick or the commit's
            // leftover fold re-captures it. Only needed once a delta
            // landed — before that, replay never saw these pixels.
            if (_impl->timelapseDabCapturedThisStroke) {
                IncludeTimelapseDabDirty(*_impl, b.minX, b.minY, 0.0f);
                IncludeTimelapseDabDirty(*_impl, b.maxX, b.maxY, 0.0f);
            }
        }
    }

    // Reset per-dab carry state so the re-stamp starts fresh. Stroke-start
    // state (snapshots, pull buffer, wet-blur base, opts) is intentionally
    // preserved.
    _impl->smudgePrevX   = 0.0f;
    _impl->smudgePrevY   = 0.0f;
    _impl->smudgeHasPrev = false;
    _impl->currentStrokeBounds = _impl->currentStrokeBounds.clearedKeepingGrid();
}

bool Canvas::IsStrokeInProgress() const { return _impl && _impl->strokeInProgress; }

bool Canvas::ReadStrokeBufferForTests(std::vector<float>& out, int& width, int& height) const {
    if (!_impl || !_impl->strokeInProgress || !_impl->textureRegistry || _impl->strokeLayer.empty()) return false;
    return _impl->textureRegistry->ReadTextureDataFloat(_impl->strokeLayer, out, width, height);
}

// Shared batch-stamp dispatch (#248): build the SoA arrays from `dabs` (skipping
// sub-pixel radii) and issue ONE BrushStamp[Textured]Batch into `targetTex`,
// threading every StrokeOpts field. Single source of truth for the batched dab
// dispatch - used by both EndDabBatch (live tip-zone) and RenderDabs (offscreen
// preview) so the two can't drift on a future kernel/param change. Returns the
// number of dabs actually stamped (after the sub-pixel filter).
static int StampDabBatch(CanvasImpl& impl, const std::string& targetTex,
                         const std::vector<DabOpts>& dabs, const StrokeOpts& opts,
                         float grainOffsetX, float grainOffsetY) {
    if (!impl.textureRegistry || targetTex.empty()) return 0;
    std::vector<float> xs, ys, sizes, opacities, rotations, buildups, roundnesses;
    xs.reserve(dabs.size());
    ys.reserve(dabs.size());
    sizes.reserve(dabs.size());
    opacities.reserve(dabs.size());
    const bool textured = !opts.brushShapeTextureId.empty() && PixelTip(opts) == 0;
    if (textured) rotations.reserve(dabs.size());
    // Per-dab buildup: a batch mixes final fires (deposit) with catch-up
    // growth re-stamps (0), so the rate can't be a batch-level scalar.
    const bool anyBuildup = opts.buildup > 0.0f;
    if (anyBuildup) buildups.reserve(dabs.size());
    // Per-dab roundness (the tilt oval): only when a dab is not round.
    bool anyOval = false;
    if (textured) {
        for (const DabOpts& d : dabs) {
            if (d.roundness != 1.0f) { anyOval = true; break; }
        }
    }
    if (anyOval) roundnesses.reserve(dabs.size());
    for (const DabOpts& d : dabs) {
        if (d.radius < 0.5f) continue;
        xs.push_back(d.worldX);
        ys.push_back(d.worldY);
        sizes.push_back(d.radius);
        opacities.push_back(d.opacity);
        if (textured) rotations.push_back(d.rotation);
        if (anyBuildup) buildups.push_back(d.finalFire ? opts.buildup : 0.0f);
        if (anyOval) roundnesses.push_back(d.roundness);
    }
    const int count = static_cast<int>(xs.size());
    if (count == 0) return 0;
    const float* buildupPtr = anyBuildup ? buildups.data() : nullptr;
    if (textured) {
        if (count > 0) impl.textureRegistry->WriteTexture(targetTex,
            {opts.brushShapeTextureId, TextureRegistry::Optional(opts.grainTextureId),
             TextureRegistry::Optional(impl.selectionMaskTextureId)},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.BrushStampTexturedBatch(
                    dest, tex[0], count, xs.data(), ys.data(), sizes.data(), opacities.data(),
                    rotations.data(), opts.hardness, opts.r, opts.g, opts.b, opts.a,
                    kDabBlendModeStrokeLayer, opts.renderingMode, tex[1], opts.grainDepth, opts.grainScale,
                    opts.grainMode, opts.grade, tex[2], opts.roundness, opts.flipX, opts.flipY, grainOffsetX,
                    grainOffsetY, buildupPtr, opts.grainApply, opts.grainDetail, opts.grainDepthMin,
                    anyOval ? roundnesses.data() : nullptr, opts.grainMovement);
                return true;
            });
    } else {
        if (count > 0) impl.textureRegistry->WriteTexture(targetTex,
            {TextureRegistry::Optional(opts.grainTextureId),
             TextureRegistry::Optional(impl.selectionMaskTextureId)},
            [&](IRenderer& gpu, void* dest, auto tex) {
                gpu.BrushStampBatch(
                    dest, count, xs.data(), ys.data(), sizes.data(), opacities.data(), opts.hardness, opts.r,
                    opts.g, opts.b, opts.a, kDabBlendModeStrokeLayer, opts.renderingMode, tex[0],
                    opts.grainDepth, opts.grainScale, opts.grainMode, opts.grade, tex[1], grainOffsetX,
                    grainOffsetY, buildupPtr, opts.grainApply, opts.grainDetail, opts.grainDepthMin,
                    PixelTip(opts), opts.grainMovement);
                return true;
            });
    }
    return count;
}

void Canvas::BeginDabBatch() {
    if (DabStreamTap::On()) DabStreamTap::Push(DabTapOp::BeginDabBatch, Id());
    if (!_impl) return;
    _impl->dabBatchActive = true;
    _impl->pendingDabs.clear();
    _impl->dabBatchBounds = StrokeBounds{};
}

// Flush the accumulated batch (#248): stamp all pending dabs into the live
// strokeLayer in ONE BrushStamp[Textured]Batch dispatch, then refresh the
// live preview ONCE over the batch's bbox. Collapses the catch-up tick's
// per-dab GPU fan-out into one stamp + one composite. No-op when nothing was
// batched. Always exits batch mode. The JS side bounds the batch to a compact
// tip-zone, so the bbox stays small/dense — unlike a spread tail arc, where a
// single big-bbox composite loses to many small footprint composites.
void Canvas::EndDabBatch() {
    if (DabStreamTap::On()) DabStreamTap::Push(DabTapOp::EndDabBatch, Id());
    if (!_impl) return;
    _impl->dabBatchActive = false;
    // Retouch dabs (smudge/clone/heal) stamp immediately but defer their
    // composites here (#503); their bounds land in dabBatchBounds with no
    // pending dab, so flush whenever EITHER carries content.
    if (_impl->pendingDabs.empty() && !_impl->dabBatchBounds.any) return;

    if (_impl->strokeInProgress && _impl->textureRegistry && !_impl->strokeLayer.empty()) {
        auto it = _impl->FindLayer(_impl->currentStrokeLayer);
        if (it != _impl->layers.end()) {
            if (!_impl->pendingDabs.empty()) {
                StampDabBatch(*_impl, _impl->strokeLayer,
                              _impl->pendingDabs, _impl->currentStrokeOpts,
                              _impl->grainOffsetX, _impl->grainOffsetY);
            }
            // One live-preview composite over the batch's rect, grown by a
            // pixel — batched stamps and per-dab retouch stamps alike. Since
            // the rAF restructure ALL per-frame dabs flow through the batch
            // (not just the catch-up tip-zone), and the bbox covers every dab
            // this batch touched.
            const StrokeBounds& b = _impl->dabBatchBounds;
            if (b.any) {
                const float x0 = b.minX - 1.0f, y0 = b.minY - 1.0f;
                const float x1 = b.maxX + 1.0f, y1 = b.maxY + 1.0f;
                LivePreviewCompositeRect(*_impl, it->textureId, x0, y0, x1, y1);
                RefreshMultiLayerCompositeRect(*_impl, x0, y0, x1, y1);
                // #554 Phase C: batched dabs join the dab-dirty union
                // HERE — the flush is when their pixels reach the
                // composite (two corner includes = the exact bbox).
                IncludeTimelapseDabDirty(*_impl, b.minX, b.minY, 0.0f);
                IncludeTimelapseDabDirty(*_impl, b.maxX, b.maxY, 0.0f);
            }
        }
    }
    _impl->pendingDabs.clear();
    _impl->dabBatchBounds = StrokeBounds{};
}

// Offscreen batch render
//
// One-shot equivalent of BeginStroke + N × Dab + CommitStroke for an
// offscreen target (brush preview, thumbnail). See header comment for
// invariants. Routes through `BrushStampBatch` /
// `BrushStampTexturedBatch` for one command-buffer submission instead
// of one per dab (#147 R6).

bool Canvas::RenderDabs(const LayerId& layer,
                        const std::vector<DabOpts>& dabs,
                        const StrokeOpts& opts) {
    if (DabStreamTap::On()) {
        const CanvasId tapCanvas = Id();
        DabStreamTap::Push(DabTapOp::RenderDabs, tapCanvas, DabStreamTap::LayerIndex(layer),
                           static_cast<uint32_t>(dabs.size()));
        TapStrokeOpts(tapCanvas, _impl ? _impl->textureRegistry : nullptr, opts);
        for (const DabOpts& d : dabs) TapDab(tapCanvas, d);
    }
    if (!_impl || !_impl->textureRegistry) return false;
    if (_impl->strokeInProgress)           return false;
    auto it = _impl->FindLayer(layer);
    if (it == _impl->layers.end())  return false;
    if (it->props.locked)           return false;

    TextureRegistry& tr = *_impl->textureRegistry;
    const int W = static_cast<int>(_impl->width);
    const int H = static_cast<int>(_impl->height);

    // Snapshot the current layer pixels — feeds the final composite's
    // base. Released at end of this call; never enters the undo stack.
    std::string snapshot = tr.CopyTexture(it->textureId);
    if (snapshot.empty()) return false;

    // Strokelayer: transparent for non-Smudge, layer copy for Smudge
    // (matches BeginStroke semantics). The wet path's deposit needs 16F
    // (multi-colour, sub-LSB drags); its dragged base + pickup follow.
    std::string strokeLayer;
    WetStrokeBuffers wb;
    if (opts.blendMode == BlendMode::Smudge || opts.blendMode == BlendMode::Clone ||
        opts.blendMode == BlendMode::Heal) {
        strokeLayer = tr.CopyTexture(it->textureId);
    } else if (IsWetStroke(opts)) {
        strokeLayer = tr.CreateBlankTextureF16(W, H, 0.0f, 0.0f, 0.0f, 0.0f);
        if (strokeLayer.empty()) strokeLayer = tr.CreateBlankTexture(W, H, 0.0f, 0.0f, 0.0f, 0.0f);
    } else {
        strokeLayer = tr.CreateBlankTexture(W, H, 0.0f, 0.0f, 0.0f, 0.0f);
    }
    if (strokeLayer.empty()) {
        tr.ReleaseTexture(snapshot);
        return false;
    }
    if (IsWetStroke(opts)) {
        if (!AllocWetStrokeBuffers(*_impl, it->textureId, strokeLayer, opts, wb)) {
            tr.ReleaseTexture(strokeLayer);
            tr.ReleaseTexture(snapshot);
            return false;
        }
    }

    // alphaLock snapshot — only allocated when the caller requested it.
    std::string alphaLockSnapshot;
    if (opts.alphaLock) {
        alphaLockSnapshot = tr.CopyTexture(it->textureId);
        if (alphaLockSnapshot.empty()) {
            tr.ReleaseTexture(snapshot);
            tr.ReleaseTexture(strokeLayer);
            return false;
        }
    }

    // Wash-blur base — same formula as BeginStroke (the wet path takes it
    // from the dragged base after stamping, below).
    std::string wetBlurBase;
    if (opts.wetBlur > 0.0f && !PathDependent(opts)) {
        const float sigma = 5.0f + opts.wetBlur * 40.0f;
        wetBlurBase = tr.MakeTexture({snapshot},
            [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.BlurTexture(tex[0], sigma); });
    } else if (opts.blendMode == BlendMode::Heal) {
        const float healSigma = std::max(2.0f, opts.size * 0.5f);
        wetBlurBase = tr.MakeTexture({snapshot},
            [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.BlurTexture(tex[0], healSigma); });
    }

    // Stamp the dabs.
    if (opts.blendMode == BlendMode::Smudge) {
        // Smudge is path-dependent (each dab samples around the previous
        // dab's position) — can't batch. Loop one-at-a-time, but with
        // none of the per-dab LivePreviewComposite waste.
        float prevX = 0.0f, prevY = 0.0f;
        bool  hasPrev = false;
        const float strength = std::max(0.0f, std::min(1.0f, opts.opacity));
        for (const DabOpts& d : dabs) {
            if (d.radius < 0.5f) continue;
            const float px = hasPrev ? prevX : d.worldX;
            const float py = hasPrev ? prevY : d.worldY;
            tr.WriteTexture(strokeLayer, {TextureRegistry::Optional(_impl->selectionMaskTextureId)},
                [&](IRenderer& gpu, void* dest, auto tex) {
                    gpu.BrushSmudge(
                        dest, d.worldX, d.worldY, px, py, d.radius, /* hardness */ 1.0f, strength, d.opacity,
                        tex[0]);
                    return true;
                });
            prevX   = d.worldX;
            prevY   = d.worldY;
            hasPrev = true;
        }
    } else if (opts.blendMode == BlendMode::Clone) {
        // Clone samples the frozen snapshot at a fixed offset, so it is
        // order-independent, but it reads/writes the strokeLayer per dab —
        // loop one at a time like Smudge.
        for (const DabOpts& d : dabs) {
            if (d.radius < 0.5f) continue;
            tr.WriteTexture(strokeLayer, {snapshot, TextureRegistry::Optional(_impl->selectionMaskTextureId)},
                [&](IRenderer& gpu, void* dest, auto tex) {
                    gpu.BrushClone(
                        dest, tex[0], d.worldX, d.worldY, opts.cloneOffsetX, opts.cloneOffsetY, d.radius,
                        opts.hardness, d.opacity, tex[1]);
                    return true;
                });
        }
    } else if (opts.blendMode == BlendMode::Heal) {
        for (const DabOpts& d : dabs) {
            if (d.radius < 0.5f) continue;
            tr.WriteTexture(strokeLayer,
                {snapshot, wetBlurBase, TextureRegistry::Optional(_impl->selectionMaskTextureId)},
                [&](IRenderer& gpu, void* dest, auto tex) {
                    gpu.BrushHeal(
                        dest, tex[0], tex[1], d.worldX, d.worldY, opts.cloneOffsetX, opts.cloneOffsetY,
                        d.radius, opts.hardness, d.opacity, tex[2]);
                    return true;
                });
        }
    } else if (IsWetStroke(opts)) {
        // Wet path is path-dependent (each dab drags from the previous one's
        // footprint) — loop one at a time, same as the interactive Dab().
        // Zero grain offset keeps previews deterministic (see the batch path).
        float prevX = 0.0f, prevY = 0.0f;
        bool  hasPrev = false;
        for (const DabOpts& d : dabs) {
            if (d.radius < 0.5f) continue;
            StampWetDab(*_impl, wb, strokeLayer, d, opts,
                        hasPrev ? prevX : d.worldX, hasPrev ? prevY : d.worldY, hasPrev,
                        0.0f, 0.0f);
            prevX = d.worldX;
            prevY = d.worldY;
            hasPrev = true;
        }
        if (opts.wetBlur > 0.0f) {
            const float sigma = 5.0f + opts.wetBlur * 40.0f;
            wetBlurBase = tr.MakeTexture({wb.base},
                [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.BlurTexture(tex[0], sigma); });
        }
    } else if (PixelTip(opts) != 0) {
        // The Pixel brush: the same grid walk as the live stroke, then one batch.
        StampDabBatch(*_impl, strokeLayer, PixelStepper::StepStroke(dabs), opts, 0.0f, 0.0f);
    } else {
        // Common path — batch the dabs into one BrushStamp[Textured]Batch
        // dispatch (shared with EndDabBatch via StampDabBatch). Single
        // command-buffer submission, regardless of N. Offscreen previews must
        // stay deterministic, so pass a zero grain offset (no per-stroke
        // variation) rather than the live stroke's randomised offset.
        StampDabBatch(*_impl, strokeLayer, dabs, opts, 0.0f, 0.0f);
    }

    // Final composite + edges + alphaLock — same orchestration as
    // CommitStroke via the shared helper.
    ApplyStrokeEffects(*_impl, it->textureId, strokeLayer,
                       wb.base.empty() ? snapshot : wb.base, wetBlurBase, alphaLockSnapshot, opts,
                       /* region */ nullptr);

    // Refresh cached multi-layer composite if one's allocated; the
    // single-layer fast path returns the layer texture directly and
    // doesn't need refreshing.
    if (!_impl->compositeTextureId.empty()) {
        RefreshMultiLayerComposite(*_impl);
    }

    tr.ReleaseTexture(snapshot);
    tr.ReleaseTexture(strokeLayer);
    if (!alphaLockSnapshot.empty()) tr.ReleaseTexture(alphaLockSnapshot);
    if (!wetBlurBase.empty())       tr.ReleaseTexture(wetBlurBase);
    ReleaseWetStrokeBuffers(tr, wb);
    return true;
}

// History (N4 stubs)

// History (N4)
//
// Per-canvas undo/redo. Stacks live in CanvasImpl::undoStack /
// redoStack; each entry holds a refcounted texture snapshot owned
// by that entry. Push happens at CommitStroke; pop happens at
// Undo/Redo. Mid-stroke Undo is a no-op (would corrupt the in-flight
// strokeLayer composite); we silently refuse.

// Restore the layer texture to a snapshot's content. Used by Undo
// and Redo. Returns true on success. The snapshot is not consumed
// here — the caller manages its lifecycle.
// Apply a resize history entry: swap the canvas to the dimensions +
// per-layer textures held in `target`, capturing the canvas's CURRENT
// dimensions + layer textures into `captured` (a fresh resize entry for
// the opposite stack). Ownership: `target`'s snapshots move into the
// layers; the layers' old textures move into `captured`. Any of
// `target`'s snapshots without a matching live layer are released; any
// live layer without a matching snapshot is reallocated transparent at
// the new size. `target.layerSnaps` is left empty. Shared by Undo and
// Redo (#333).
static void ApplyResizeEntry(CanvasImpl& impl, TextureRegistry& reg,
                             CanvasImpl::HistoryEntry& target,
                             CanvasImpl::HistoryEntry& captured) {
    captured.isResize = true;
    captured.resizeW  = impl.width;
    captured.resizeH  = impl.height;
    captured.layerSnaps.clear();
    captured.layerSnaps.reserve(impl.layers.size());

    for (auto& layer : impl.layers) {
        // Move the current texture into `captured` (for the inverse op).
        captured.layerSnaps.push_back({layer.id, layer.textureId});
        // Adopt this layer's snapshot from `target` (ownership moves).
        std::string replacement;
        for (auto& snap : target.layerSnaps) {
            if (snap.first == layer.id && !snap.second.empty()) {
                replacement = std::move(snap.second);
                snap.second.clear();
                break;
            }
        }
        if (replacement.empty()) {
            replacement = reg.CreateBlankTexture(
                static_cast<int>(target.resizeW),
                static_cast<int>(target.resizeH),
                0.0f, 0.0f, 0.0f, 0.0f);
        }
        layer.textureId = replacement;
    }

    // Release any leftover target snapshots (layer removed since capture).
    for (auto& snap : target.layerSnaps) {
        if (!snap.second.empty()) reg.ReleaseTexture(snap.second);
    }
    target.layerSnaps.clear();

    impl.width  = target.resizeW;
    impl.height = target.resizeH;
    if (!impl.compositeTextureId.empty()) {
        reg.ReleaseTexture(impl.compositeTextureId);
        impl.compositeTextureId.clear();
    }
    impl.compositeDirty = true;
    ++impl.liveRev;

    captured.byteSize = static_cast<size_t>(captured.resizeW) *
                        static_cast<size_t>(captured.resizeH) * 4 *
                        captured.layerSnaps.size();
}

// The restore core is shared with the timelapse recorder — see
// CanvasTextureOps.h (RestoreIntoTexture): the exact-replace semantics and
// the blend ints must stay identical between undo and timelapse replay.

// Bump a layer's pixel-content revision (#493). Call AFTER the pixels change.
//
// Why these three funnels are the complete set:
//   1. PushPaintHistoryEntry - the canvas's own documented contract, "every
//      pixel-mutating op funnels through here (CommitStroke + the
//      CanvasRegistry cross-canvas ops)". Strokes, flood fill, clone/transfer,
//      lasso commits, merge-down.
//   2. RestoreLayerFromEntry - undo / redo / history seek. These blit INTO
//      the existing layer texture (RestoreIntoTexture), so they change pixels
//      without changing the id and would otherwise be invisible here.
//   3. ResizeCanvas - reassigns every layer's texture, so the id already
//      changes; bumped anyway so the revision alone is a sufficient signal and
//      callers never have to reason about which of the two moved.
// Layer-PROP changes (visibility / opacity / blend / order) deliberately do
// NOT bump: they alter the composite, not the layer's own pixels, and the
// bakes persist per-layer textures.
static void BumpLayerContentRev(CanvasImpl& impl, const LayerId& layerId) {
    auto it = std::find_if(impl.layers.begin(), impl.layers.end(),
        [&](const CanvasImpl::LayerEntry& e) { return e.id == layerId; });
    if (it != impl.layers.end()) it->contentRev++;
    ++impl.liveRev;
}

void Canvas::BumpLayerContentRevision(const LayerId& layerId) {
    BumpLayerContentRev(*_impl, layerId);
}

// After a history push: the shared tiers settle inline only when a burst of
// pushes with no frames between them left the GPU tier far over budget
// (HistoryStore::AfterPush); otherwise the per-frame drain does the work.
static void AfterHistoryPush(CanvasImpl& impl) {
    impl.ReleaseHistoryWalk();   // the history it was built on moved (#766 P2-3)
    if (impl.historyStore) impl.historyStore->AfterPush();
}

// Bring an entry's pixels back to the GPU if the tiers moved them off
// (#766). False when they cannot be read back (the entry is then useless).
static bool EnsureResident(CanvasImpl& impl, CanvasImpl::HistoryEntry& e) {
    if (!e.textureSnapshot.empty() || !e.stored || !impl.textureRegistry) return true;
    std::vector<uint8_t> rgba;
    if (!e.stored->Pixels(rgba)) return false;
    std::string tex = impl.textureRegistry->CreateTextureFromRGBABytes(rgba.data(), e.stored->w, e.stored->h);
    if (tex.empty()) return false;
    e.textureSnapshot = std::move(tex);
    e.stored.reset();
    e.useStamp = NextHistoryStamp();
    return true;
}

static void DropHistoryStack(CanvasImpl& impl, std::vector<CanvasImpl::HistoryEntry>& stack) {
    for (auto& e : stack) impl.ReleaseHistoryEntry(e);
    impl.historyDroppedForMemory += stack.size() + 1;
    stack.clear();
}

static bool RestoreLayerFromEntry(CanvasImpl& impl, const CanvasImpl::HistoryEntry& entry) {
    auto it = std::find_if(impl.layers.begin(), impl.layers.end(),
        [&](const CanvasImpl::LayerEntry& e) { return e.id == entry.layerId; });
    if (it == impl.layers.end()) return false;
    if (!impl.textureRegistry)   return false;
    RestoreEntryInto(*impl.textureRegistry, it->textureId,
                     static_cast<int>(impl.width), static_cast<int>(impl.height), entry);
    it->contentRev++;   // #493: blits in place, so the id alone shows nothing
    return true;
}

bool Canvas::Undo() {
    if (!_impl || !_impl->textureRegistry) return false;
    if (_impl->strokeInProgress)           return false;
    if (_impl->undoStack.empty())          return false;

    EnsureTimelapseBase();
    _impl->ReleaseHistoryWalk();

    CanvasImpl::HistoryEntry entry = std::move(_impl->undoStack.back());
    _impl->undoStack.pop_back();
    if (!EnsureResident(*_impl, entry)) {
        // The pixels could not be read back: this step and every older one
        // (which would restore onto the wrong state) are gone.
        _impl->ReleaseHistoryEntry(entry);
        DropHistoryStack(*_impl, _impl->undoStack);
        return false;
    }
    entry.useStamp = NextHistoryStamp();

    // Resize entries restore the whole canvas (dims + every layer).
    if (entry.isResize) {
        CanvasImpl::HistoryEntry redoEntry;
        ApplyResizeEntry(*_impl, *_impl->textureRegistry, entry, redoEntry);
        redoEntry.serial = entry.serial;
        _impl->redoStack.push_back(std::move(redoEntry));
        RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Resize),
                                0, 0, static_cast<int32_t>(_impl->width),
                                static_cast<int32_t>(_impl->height));
        return true;
    }

    // Capture the current layer state as a redo snapshot so the user can return
    // to where they were before this Undo, in the entry's own shape (tiles,
    // crop rect or whole layer), so the redo entry stays small too.
    std::string redoSnapshot;
    auto it = std::find_if(_impl->layers.begin(), _impl->layers.end(),
        [&](const CanvasImpl::LayerEntry& e) { return e.id == entry.layerId; });
    if (it != _impl->layers.end()) {
        redoSnapshot = CaptureEntryShape(*_impl, entry, it->textureId);
    }

    if (!RestoreLayerFromEntry(*_impl, entry)) {
        // Layer was removed since the snapshot was captured. Drop the
        // entry and clean up; nothing to restore.
        _impl->textureRegistry->ReleaseTexture(entry.textureSnapshot);
        if (!redoSnapshot.empty()) _impl->textureRegistry->ReleaseTexture(redoSnapshot);
        return false;
    }

    // The snapshot we just restored from is consumed.
    _impl->textureRegistry->ReleaseTexture(entry.textureSnapshot);

    // Layer pixels changed — composite cache is stale (#217).
    _impl->compositeDirty = true;
    ++_impl->liveRev;

    // Timelapse (#461): the undo's visual effect is confined to the
    // restored entry's bbox. Recorded before the entry moves into the
    // redo stack (bounds stay valid either way; keep the order obvious).
    RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Undo),
                            entry.boundsX, entry.boundsY, entry.boundsW, entry.boundsH);

    // Push redo entry — overwrite entry.textureSnapshot with redoSnapshot.
    if (!redoSnapshot.empty()) {
        entry.textureSnapshot = redoSnapshot;
        _impl->redoStack.push_back(std::move(entry));
    }
    return true;
}

bool Canvas::Redo() {
    if (!_impl || !_impl->textureRegistry) return false;
    if (_impl->strokeInProgress)           return false;
    if (_impl->redoStack.empty())          return false;

    EnsureTimelapseBase();
    _impl->ReleaseHistoryWalk();

    CanvasImpl::HistoryEntry entry = std::move(_impl->redoStack.back());
    _impl->redoStack.pop_back();
    if (!EnsureResident(*_impl, entry)) {
        _impl->ReleaseHistoryEntry(entry);
        DropHistoryStack(*_impl, _impl->redoStack);
        return false;
    }
    entry.useStamp = NextHistoryStamp();

    // Resize entries restore the whole canvas (dims + every layer).
    if (entry.isResize) {
        CanvasImpl::HistoryEntry undoEntry;
        ApplyResizeEntry(*_impl, *_impl->textureRegistry, entry, undoEntry);
        undoEntry.serial = entry.serial;
        _impl->undoStack.push_back(std::move(undoEntry));
        RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Resize),
                                0, 0, static_cast<int32_t>(_impl->width),
                                static_cast<int32_t>(_impl->height));
        return true;
    }

    // Capture current layer state as undo snapshot — symmetric to Undo.
    std::string undoSnapshot;
    auto it = std::find_if(_impl->layers.begin(), _impl->layers.end(),
        [&](const CanvasImpl::LayerEntry& e) { return e.id == entry.layerId; });
    if (it != _impl->layers.end()) {
        undoSnapshot = CaptureEntryShape(*_impl, entry, it->textureId);
    }

    if (!RestoreLayerFromEntry(*_impl, entry)) {
        _impl->textureRegistry->ReleaseTexture(entry.textureSnapshot);
        if (!undoSnapshot.empty()) _impl->textureRegistry->ReleaseTexture(undoSnapshot);
        return false;
    }

    _impl->textureRegistry->ReleaseTexture(entry.textureSnapshot);

    // Layer pixels changed — composite cache is stale (#217).
    _impl->compositeDirty = true;
    ++_impl->liveRev;

    RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Redo),
                            entry.boundsX, entry.boundsY, entry.boundsW, entry.boundsH);

    if (!undoSnapshot.empty()) {
        entry.textureSnapshot = undoSnapshot;
        _impl->undoStack.push_back(std::move(entry));
    }
    return true;
}

// HistoryCursor + HistorySize describe the position in a linear
// timeline:  oldest <— undoStack —> CURRENT <— redoStack —> newest.
// cursor = undoStack.size() (entries we can undo). size includes
// both directions plus the current state (so size = total snapshots
// in flight + the live layer state).
size_t Canvas::HistoryCursor() const {
    return _impl ? _impl->undoStack.size() : 0;
}
size_t Canvas::HistorySize() const {
    if (!_impl) return 0;
    return _impl->undoStack.size() + _impl->redoStack.size();
}

size_t Canvas::HistoryByteSize() const {
    if (!_impl) return 0;
    size_t total = 0;
    for (const auto& e : _impl->undoStack) total += e.byteSize;
    for (const auto& e : _impl->redoStack) total += e.byteSize;
    return total;
}

uint64_t Canvas::HistoryTopSerial() const {
    if (!_impl || _impl->undoStack.empty()) return 0;
    return _impl->undoStack.back().serial;
}

size_t Canvas::DiscardHistoryThrough(uint64_t serial) {
    if (!_impl || serial == 0) return 0;
    // Undo-stack serials grow bottom-to-top, so everything at or below
    // `serial` is a prefix. An entry the byte budget already trimmed is
    // simply absent, so a repeat or late call drops nothing extra.
    size_t n = 0;
    while (n < _impl->undoStack.size() && _impl->undoStack[n].serial <= serial) n++;
    if (n > 0) _impl->ReleaseHistoryWalk();
    for (size_t i = 0; i < n; i++) _impl->ReleaseHistoryEntry(_impl->undoStack[i]);
    _impl->undoStack.erase(_impl->undoStack.begin(), _impl->undoStack.begin() + static_cast<std::ptrdiff_t>(n));
    return n;
}

size_t Canvas::HistoryDroppedForMemory() const {
    return _impl ? _impl->historyDroppedForMemory : 0;
}

// History tiers (#766)

void Canvas::SetHistoryStore(HistoryStore* store) {
    if (_impl) _impl->historyStore = store;
}

// A copy of the entry's texture is on its way off the GPU (#920).
static bool IsHistoryCopying(const CanvasImpl& impl, const CanvasImpl::HistoryEntry& e) {
    for (const auto& c : impl.historyCopies) if (c.texId == e.textureSnapshot) return true;
    return false;
}

Canvas::HistoryTierUsage Canvas::HistoryTiers() const {
    HistoryTierUsage u;
    if (!_impl) return u;
    auto visit = [&](const CanvasImpl::HistoryEntry& e) {
        if (e.isResize || !e.textureSnapshot.empty()) {
            u.gpuBytes += e.byteSize;
            // Resize entries hold one texture per layer and stay on the GPU.
            if (e.isResize) u.resizeBytes += e.byteSize;
            else if (IsHistoryCopying(*_impl, e)) u.copyingBytes += e.byteSize;
            else if (e.useStamp < u.oldestGpuStamp) u.oldestGpuStamp = e.useStamp;
        }
        if (e.stored) {
            if (e.stored->raw.data && e.stored->encoding) {
                u.pendingEncodeBytes += e.stored->RawBytes();
            }
            u.memoryBytes += e.stored->MemoryBytes();
            u.diskBytes += e.stored->DiskBytes();
            if (e.stored->encoded && !e.stored->spilling && !e.stored->onDisk &&
                e.useStamp < u.oldestMemoryStamp) {
                u.oldestMemoryStamp = e.useStamp;
            }
        }
    };
    for (const auto& e : _impl->undoStack) visit(e);
    for (const auto& e : _impl->redoStack) visit(e);
    // Keep one undo step whatever the budget (as the byte trim always did).
    if (_impl->undoStack.size() > 1) u.oldestUndoStamp = _impl->undoStack.front().useStamp;
    return u;
}

// The entry with the smallest use stamp among those `pick` accepts, in
// either stack. nullptr when none.
template <typename Pick>
static CanvasImpl::HistoryEntry* OldestHistoryEntry(CanvasImpl& impl, Pick pick) {
    CanvasImpl::HistoryEntry* best = nullptr;
    for (auto* stack : { &impl.undoStack, &impl.redoStack }) {
        for (auto& e : *stack) {
            if (pick(e) && (!best || e.useStamp < best->useStamp)) best = &e;
        }
    }
    return best;
}

bool Canvas::HasHistoryCopies() const {
    return _impl && !_impl->historyCopies.empty();
}

bool Canvas::QueueOldestHistoryCopy() {
    if (!_impl || !_impl->textureRegistry) return false;
    TextureRegistry& reg = *_impl->textureRegistry;
    CanvasImpl::HistoryEntry* e = OldestHistoryEntry(*_impl, [&](const CanvasImpl::HistoryEntry& x) {
        return !x.isResize && !x.textureSnapshot.empty() && !x.noAsyncCopy && !IsHistoryCopying(*_impl, x);
    });
    if (!e) return false;
    int w = 0, h = 0;
    const uint64_t ticket = reg.GetTextureInfo(e->textureSnapshot, w, h) && w > 0 && h > 0
        ? reg.BeginReadback(e->textureSnapshot) : 0;
    if (!ticket) {
        e->noAsyncCopy = true;
        return false;
    }
    _impl->historyCopies.push_back({ ticket, e->textureSnapshot, w, h });
    HistoryStore::CountCopy();
    return true;
}

bool Canvas::LandHistoryCopies(HistoryStore& store, bool wait, bool inlineEncode) {
    if (!_impl || !_impl->textureRegistry || _impl->historyCopies.empty()) return false;
    TextureRegistry& reg = *_impl->textureRegistry;
    auto& copies = _impl->historyCopies;
    bool landed = false;
    for (size_t i = 0; i < copies.size();) {
        IRenderer::ReadbackView view;
        const IRenderer::ReadbackState st = wait ? reg.WaitReadback(copies[i].ticket, view)
                                                 : reg.PollReadback(copies[i].ticket, view);
        if (st == IRenderer::ReadbackState::Pending) { i++; continue; }
        const CanvasImpl::HistoryCopy copy = std::move(copies[i]);
        copies.erase(copies.begin() + static_cast<std::ptrdiff_t>(i));
        CanvasImpl::HistoryEntry* e = OldestHistoryEntry(*_impl, [&](const CanvasImpl::HistoryEntry& x) {
            return !x.isResize && x.textureSnapshot == copy.texId;
        });
        if (!e) continue;   // undone, redone or dropped meanwhile
        if (st != IRenderer::ReadbackState::Ready || !view.data || view.width != copy.w || view.height != copy.h) {
            e->noAsyncCopy = true;   // the drain reads it back instead
            continue;
        }
        auto stored = std::make_shared<StoredHistoryPixels>();
        stored->w = copy.w;
        stored->h = copy.h;
        stored->raw = std::move(view);
        reg.ReleaseTexture(e->textureSnapshot);
        e->textureSnapshot.clear();
        e->stored = stored;
        store.Encode(stored, inlineEncode);
        landed = true;
    }
    return landed;
}

bool Canvas::DemoteOldestHistoryEntry(HistoryStore& store, bool inlineEncode) {
    // No stroke gate here: entries are immutable until an undo (which a
    // stroke blocks). The per-frame drain is what waits for no stroke in
    // flight (CanvasRegistry::DrainHistoryTiers), so a readback never stalls one.
    if (!_impl || !_impl->textureRegistry) return false;
    TextureRegistry& reg = *_impl->textureRegistry;
    CanvasImpl::HistoryEntry* e = OldestHistoryEntry(*_impl, [&](const CanvasImpl::HistoryEntry& x) {
        return !x.isResize && !x.textureSnapshot.empty() && !IsHistoryCopying(*_impl, x);
    });
    if (!e) return false;
    std::vector<uint8_t> rgba;
    int w = 0, h = 0;
    HistoryStore::CountSyncReadback();
    if (!reg.ReadTextureData(e->textureSnapshot, rgba, w, h) || w <= 0 || h <= 0) return false;
    auto stored = std::make_shared<StoredHistoryPixels>();
    stored->w = w;
    stored->h = h;
    stored->raw = HistoryPixelsView(std::move(rgba), w, h);
    reg.ReleaseTexture(e->textureSnapshot);
    e->textureSnapshot.clear();
    e->stored = stored;
    store.Encode(stored, inlineEncode);
    return true;
}

bool Canvas::SpillOldestHistoryEntry(HistoryStore& store, bool inlineWrite) {
    if (!_impl) return false;
    CanvasImpl::HistoryEntry* e = OldestHistoryEntry(*_impl, [](const CanvasImpl::HistoryEntry& x) {
        return x.stored && x.stored->encoded && !x.stored->spilling && !x.stored->onDisk;
    });
    if (!e) return false;
    std::shared_ptr<HistorySpill> spill = store.Spill();
    std::shared_ptr<StoredHistoryPixels> s = e->stored;
    std::shared_ptr<const std::vector<uint8_t>> bytes = s->encoded;
    HistorySpill::Range range;
    if (!spill || !spill->Reserve(static_cast<uint32_t>(bytes->size()), range)) return false;
    if (inlineWrite || !store.Tasks()) {
        if (!spill->Write(range, bytes->data(), bytes->size())) { spill->Free(range); return false; }
        s->spill = spill;
        s->range = range;
        s->onDisk = true;
        s->encoded.reset();
        return true;
    }
    // Write on a worker; the encoded bytes stay in memory until it lands.
    s->spilling = true;
    spill->BeginWrite(range);
    std::weak_ptr<StoredHistoryPixels> weak = s;
    store.Tasks()->Submit<bool>(
        [spill, range, bytes]() { return spill->Write(range, bytes->data(), bytes->size()); },
        [weak, spill, range, landed = store.LandedNotifier()](bool ok) {
            landed();
            spill->EndWrite(range);
            auto live = weak.lock();
            if (live) live->spilling = false;
            if (ok && live) {
                live->spill = spill;
                live->range = range;
                live->onDisk = true;
                live->encoded.reset();
            } else {
                spill->Free(range);   // failed, or the entry went meanwhile
            }
        },
        nullptr, "history-spill");
    return true;
}

void Canvas::FinishPendingHistoryEncodes() {
    if (!_impl) return;
    for (auto* stack : { &_impl->undoStack, &_impl->redoStack }) {
        for (auto& e : *stack) {
            if (!e.stored || !e.stored->raw.data) continue;
            auto encoded = std::make_shared<std::vector<uint8_t>>();
            if (!EncodeHistoryPixels(e.stored->raw, *encoded)) continue;
            e.stored->encoded = std::move(encoded);
            e.stored->raw = IRenderer::ReadbackView{};
            e.stored->encoding = false;
        }
    }
}

bool Canvas::DropOldestHistoryEntry() {
    if (!_impl || _impl->undoStack.size() <= 1) return false;
    _impl->ReleaseHistoryWalk();
    _impl->ReleaseHistoryEntry(_impl->undoStack.front());
    _impl->undoStack.erase(_impl->undoStack.begin());
    _impl->historyDroppedForMemory++;
    return true;
}

void Canvas::ClearHistory() {
    if (!_impl || !_impl->textureRegistry) return;
    _impl->ReleaseHistoryWalk();
    for (auto& e : _impl->undoStack) _impl->ReleaseHistoryEntry(e);
    for (auto& e : _impl->redoStack) _impl->ReleaseHistoryEntry(e);
    _impl->undoStack.clear();
    _impl->redoStack.clear();
}

// Direct-jump scrub. Same end state as looping Undo()/Redo() until
// HistoryCursor() == target, but does 2 GPU ops per UNIQUE layer
// touched by entries in (target..cursor]  (vs. 2 ops per ENTRY for
// the loop). Snapshots are pointer-shifted between stacks; only the
// boundary restore + the "current layer" capture do actual blits.
//
// The captured-current-pixels per redo entry in the slow path equals
// the snap of the next-younger entry of the SAME layer in the popped
// range (or, for the youngest L-entry, the layer's pre-seek pixels).
// So we capture one CopyTexture per unique layer (= snapCur_L), and
// for older same-L entries we move the next-younger's snap into the
// slot. The oldest L-entry's snap is consumed for L's restore.
static bool SeekHistoryBackward(CanvasImpl& impl, TextureRegistry& reg,
                                size_t cursor, size_t target) {
    const size_t lo = target;
    const size_t hi = cursor;  // [lo, hi) is the range being popped.

    // Collect unique layerIds + their oldest/youngest indices in [lo, hi).
    // Order-preserving so the layer-restore order matches what slow Undo
    // would have ended at (last-restore-wins; we only restore once each).
    struct LayerSlot {
        LayerId id;
        size_t  oldest  = SIZE_MAX;
        size_t  youngest = 0;
    };
    std::vector<LayerSlot> slots;
    auto findSlot = [&](const LayerId& id) -> LayerSlot* {
        for (auto& s : slots) if (s.id == id) return &s;
        return nullptr;
    };
    for (size_t i = lo; i < hi; i++) {
        const auto& entry = impl.undoStack[i];
        auto* slot = findSlot(entry.layerId);
        if (!slot) {
            slots.push_back({entry.layerId, i, i});
        } else {
            slot->youngest = i;
            if (i < slot->oldest) slot->oldest = i;
        }
    }

    // Capture each unique layer's seek-start pixels BEFORE any restore.
    std::unordered_map<std::string, std::string> snapCurByLayer;
    for (const auto& s : slots) {
        auto it = std::find_if(impl.layers.begin(), impl.layers.end(),
            [&](const CanvasImpl::LayerEntry& e) { return e.id == s.id; });
        if (it != impl.layers.end()) {
            snapCurByLayer[s.id] = reg.CopyTexture(it->textureId);
        }
    }

    // Restore each unique layer to its OLDEST entry's snapshot, then
    // release that snapshot. (One blit per unique layer, vs. one per
    // entry in the loop path.)
    for (const auto& s : slots) {
        auto& oldest = impl.undoStack[s.oldest];
        if (!RestoreLayerFromEntry(impl, oldest)) {
            // Layer gone — silently drop the restore. The associated
            // snap is still released below.
        }
        if (!oldest.textureSnapshot.empty()) {
            reg.ReleaseTexture(oldest.textureSnapshot);
            oldest.textureSnapshot.clear();
        }
    }

    // Build new redo entries in iteration order (oldest → youngest).
    // For each entry u[i] with layerId L:
    //   snap = (next-younger L-entry in (i..hi))?.snap (moved)
    //          OR snapCurByLayer[L] (moved) if no younger same-L entry
    // The "snap" carried into a slot represents the layer state that
    // a single subsequent Redo() against that slot would restore to —
    // which, by the slow-path invariant, is whichever pixels L had at
    // the moment slow-Undo would have popped u[i] in its loop.
    std::vector<CanvasImpl::HistoryEntry> collected;
    collected.reserve(hi - lo);
    for (size_t i = lo; i < hi; i++) {
        auto& entry = impl.undoStack[i];
        // Locate next-younger entry of same lid in (i, hi).
        size_t nextYounger = SIZE_MAX;
        for (size_t j = i + 1; j < hi; j++) {
            if (impl.undoStack[j].layerId == entry.layerId) {
                nextYounger = j;
                break;
            }
        }
        CanvasImpl::HistoryEntry out;
        out.layerId = entry.layerId;
        out.boundsX = entry.boundsX;
        out.boundsY = entry.boundsY;
        out.boundsW = entry.boundsW;
        out.boundsH = entry.boundsH;
        out.serial  = entry.serial;
        out.useStamp = NextHistoryStamp();   // just used: newest for the tiers
        if (nextYounger == SIZE_MAX) {
            auto it = snapCurByLayer.find(entry.layerId);
            if (it != snapCurByLayer.end()) {
                out.textureSnapshot = std::move(it->second);
                it->second.clear();
            }
        } else {
            out.textureSnapshot = std::move(impl.undoStack[nextYounger].textureSnapshot);
            impl.undoStack[nextYounger].textureSnapshot.clear();
        }
        // Rebuilt entries must carry byteSize or the byte-budget trim in
        // PushPaintHistoryEntry undercounts after a seek (#458 Phase 0,
        // the #390 H3 defect). Fast-path snapshots are full-canvas.
        if (!out.textureSnapshot.empty()) {
            int sw = 0, sh = 0;
            if (reg.GetTextureInfo(out.textureSnapshot, sw, sh)) {
                out.byteSize = static_cast<size_t>(sw) * static_cast<size_t>(sh) * 4;
            }
        }
        collected.push_back(std::move(out));
    }

    // Drop dangling snapCur entries whose layer disappeared between
    // capture and use (no entry in `collected` claimed them). In
    // practice this only happens for layers that were removed mid-
    // iteration, which can't happen with our locking; included for
    // safety.
    for (auto& kv : snapCurByLayer) {
        if (!kv.second.empty()) reg.ReleaseTexture(kv.second);
    }

    // Resize undoStack (drops entries; their snaps are already empty).
    impl.undoStack.resize(target);

    // Push to redoStack in REVERSE iteration order so the entry that
    // was originally at top-of-undoStack lands at top-of-redoStack —
    // matching slow Undo's push order. (slow Undo pops C-1 first and
    // pushes it as redoStack's first entry; iterating lo→hi-1 and
    // pushing in reverse gives the same bottom-to-top order.)
    for (auto rit = collected.rbegin(); rit != collected.rend(); ++rit) {
        impl.redoStack.push_back(std::move(*rit));
    }
    return true;
}

// Symmetric forward seek. The mathematical mirror of SeekHistoryBackward.
static bool SeekHistoryForward(CanvasImpl& impl, TextureRegistry& reg,
                               size_t cursor, size_t target) {
    const size_t redoSize = impl.redoStack.size();
    // redoStack is stored bottom-to-top: redoStack[0] is the bottom
    // (would be popped LAST by serial Redo); redoStack[redoSize-1] is
    // the top (popped FIRST). For target = cursor + k, we pop k entries
    // from the top; the boundary is redoStack[redoSize - k] (popped
    // LAST in the slow loop — i.e. whose snapshot becomes the new
    // layer state).
    const size_t k = target - cursor;
    const size_t hi = redoSize;           // exclusive
    const size_t lo = redoSize - k;       // boundary index

    struct LayerSlot {
        LayerId id;
        size_t  oldestPop  = SIZE_MAX;  // pop-time-earliest = highest index
        size_t  youngestPop = 0;        // pop-time-latest   = lowest index
    };
    std::vector<LayerSlot> slots;
    auto findSlot = [&](const LayerId& id) -> LayerSlot* {
        for (auto& s : slots) if (s.id == id) return &s;
        return nullptr;
    };
    // Iterate from top (popped first) DOWN to boundary (popped last)
    // so "oldestPop" reflects the first-popped (highest index) and
    // "youngestPop" the last-popped (lowest index = boundary side).
    for (size_t i = hi; i-- > lo; ) {
        const auto& entry = impl.redoStack[i];
        auto* slot = findSlot(entry.layerId);
        if (!slot) {
            slots.push_back({entry.layerId, i, i});
        } else {
            // i is now lower than before; lower index = popped later.
            slot->youngestPop = i;
        }
    }

    // Capture each unique layer's seek-start pixels.
    std::unordered_map<std::string, std::string> snapCurByLayer;
    for (const auto& s : slots) {
        auto it = std::find_if(impl.layers.begin(), impl.layers.end(),
            [&](const CanvasImpl::LayerEntry& e) { return e.id == s.id; });
        if (it != impl.layers.end()) {
            snapCurByLayer[s.id] = reg.CopyTexture(it->textureId);
        }
    }

    // Restore each layer to its "youngestPop" entry's snap (= the snap
    // that the LAST Redo for that layer in the slow loop would have
    // restored to). Release that snap.
    for (const auto& s : slots) {
        auto& y = impl.redoStack[s.youngestPop];
        if (!RestoreLayerFromEntry(impl, y)) {
            // Layer gone — drop.
        }
        if (!y.textureSnapshot.empty()) {
            reg.ReleaseTexture(y.textureSnapshot);
            y.textureSnapshot.clear();
        }
    }

    // Build new undo entries. Pop order in slow Redo: hi-1, hi-2, ..., lo.
    // The new undoStack entry pushed at slow-Redo-iter m (popping i = hi-m)
    // has snap = (next-popped-earlier same-L entry's snap if any) else
    // snapCurByLayer[L]. "Earlier pop" = higher index than i.
    std::vector<CanvasImpl::HistoryEntry> collected;
    collected.reserve(k);
    // Walk in slow-Redo pop order: from hi-1 down to lo.
    for (size_t i = hi; i-- > lo; ) {
        auto& entry = impl.redoStack[i];
        // Locate next-earlier-pop of same lid = next index > i in [lo, hi).
        // Since iteration is descending, "next-earlier-pop" means a HIGHER
        // index. (Higher index = was atop redoStack earlier = popped first.)
        size_t prevPop = SIZE_MAX;
        for (size_t j = i + 1; j < hi; j++) {
            if (impl.redoStack[j].layerId == entry.layerId) {
                prevPop = j;
                break;
            }
        }
        CanvasImpl::HistoryEntry out;
        out.layerId = entry.layerId;
        out.boundsX = entry.boundsX;
        out.boundsY = entry.boundsY;
        out.boundsW = entry.boundsW;
        out.boundsH = entry.boundsH;
        out.serial  = entry.serial;
        out.useStamp = NextHistoryStamp();   // just used: newest for the tiers
        if (prevPop == SIZE_MAX) {
            auto it = snapCurByLayer.find(entry.layerId);
            if (it != snapCurByLayer.end()) {
                out.textureSnapshot = std::move(it->second);
                it->second.clear();
            }
        } else {
            out.textureSnapshot = std::move(impl.redoStack[prevPop].textureSnapshot);
            impl.redoStack[prevPop].textureSnapshot.clear();
        }
        // byteSize on rebuilt entries — see the mirror comment in
        // SeekHistoryBackward (#458 Phase 0 / #390 H3).
        if (!out.textureSnapshot.empty()) {
            int sw = 0, sh = 0;
            if (reg.GetTextureInfo(out.textureSnapshot, sw, sh)) {
                out.byteSize = static_cast<size_t>(sw) * static_cast<size_t>(sh) * 4;
            }
        }
        collected.push_back(std::move(out));
    }
    // collected order = slow-Redo iter order = top-of-redo down to boundary.
    // Push to undoStack in iteration order so the last-popped (boundary)
    // lands at the top — matching what slow Redo would have left.
    for (auto& e : collected) {
        impl.undoStack.push_back(std::move(e));
    }

    for (auto& kv : snapCurByLayer) {
        if (!kv.second.empty()) reg.ReleaseTexture(kv.second);
    }

    impl.redoStack.resize(lo);
    return true;
}

bool Canvas::SeekHistory(size_t target) {
    if (!_impl || !_impl->textureRegistry) return false;
    if (_impl->strokeInProgress)           return false;

    const size_t cursor = _impl->undoStack.size();
    const size_t total  = cursor + _impl->redoStack.size();
    if (target > total) return false;
    if (target == cursor) return true;
    _impl->ReleaseHistoryWalk();

    // Timelapse (#461 review): the fast pointer-shift path below mutates
    // layer pixels OUTSIDE the Undo()/Redo() hooks, so it must record its
    // own event or the log silently diverges from the canvas forever.
    // (The serial fallback records per step via Undo()/Redo().)
    EnsureTimelapseBase();

    // The fast pointer-shift seek collapses a multi-entry jump into one
    // whole-layer blit per layer, which is only correct for FULL-canvas
    // snapshots: a resize entry changes the canvas dimensions + every layer
    // (#333), and a bbox-CROPPED snapshot (P1a) only covers its own stroke's
    // region, so restoring one boundary entry would leave the other strokes'
    // regions stale. When the seek range crosses either, fall back to stepping
    // Undo()/Redo() serially — each is correct for resize and cropped entries.
    bool rangeNeedsSerial = false;
    if (target < cursor) {
        for (size_t i = target; i < cursor; i++) {
            const auto& e = _impl->undoStack[i];
            if (e.isResize || e.stored || EntryIsCropped(*_impl, e)) { rangeNeedsSerial = true; break; }
        }
    } else {
        const size_t k = target - cursor;
        const size_t redoSize = _impl->redoStack.size();
        for (size_t i = redoSize - k; i < redoSize; i++) {
            const auto& e = _impl->redoStack[i];
            if (e.isResize || e.stored || EntryIsCropped(*_impl, e)) { rangeNeedsSerial = true; break; }
        }
    }
    if (rangeNeedsSerial) {
        if (target < cursor) {
            while (_impl->undoStack.size() > target && Undo()) {}
        } else {
            while (_impl->undoStack.size() < target && Redo()) {}
        }
        return _impl->undoStack.size() == target;
    }

    const bool ok = (target < cursor)
        ? SeekHistoryBackward(*_impl, *_impl->textureRegistry, cursor, target)
        : SeekHistoryForward(*_impl, *_impl->textureRegistry, cursor, target);
    // Either direction restores one or more layer textures from
    // snapshots; the composite cache is stale afterward (#217).
    if (ok) {
        _impl->compositeDirty = true;
        ++_impl->liveRev;
        // A multi-entry jump is one visual event: record it as a
        // full-canvas Bridge (a per-entry replay is what the serial
        // fallback produces; the fast path collapses it by design).
        RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Bridge),
                                0, 0, static_cast<int32_t>(_impl->width),
                                static_cast<int32_t>(_impl->height));
    }
    return ok;
}

// History frames (#458 Phase 0) and the history walk (#766 P2-3)
//
// Both rebuild past states into per-layer COPIES with the exact serial
// Undo()/Redo() restore semantics (RestoreEntryInto is the shared core), so
// the stacks, cursor, and live layer textures are never touched; and both
// composite through CompositeHistoryScratch, so a walk frame and a
// RenderHistoryFrame of the same state are the same pixels. See Canvas.h for
// both contracts.

// Scratch texture for `layerId` in `s`, lazily copying the live layer texture
// on first touch. nullptr = skip the entry (layer deleted, nonexistent at the
// reconstruction's current point, or allocation failure).
static std::string* HistoryScratchFor(CanvasImpl& impl, CanvasImpl::HistoryScratch& s,
                                      const LayerId& layerId) {
    auto found = s.layers.find(layerId);
    if (found != s.layers.end()) {
        return found->second.empty() ? nullptr : &found->second;
    }
    // After a crossed resize entry the scratch map IS the layer universe
    // (the resize snapshot covered every layer alive at that point); a
    // miss means the layer did not exist at these dims.
    if (s.resizeCrossed) return nullptr;
    auto it = impl.FindLayer(layerId);
    if (it == impl.layers.end()) return nullptr;
    std::string copy = impl.textureRegistry->CopyTexture(it->textureId);
    if (copy.empty()) return nullptr;
    auto ins = s.layers.emplace(layerId, std::move(copy));
    return &ins.first->second;
}

// The walk's patch for resident entry `e` about to restore into `scratchTex`
// (w x h): the pixels that restore overwrites, in `e`'s shape, so applying
// the patch later is the step back up. When the source entry was off the GPU
// (`offGpu`) the patch goes off it too, read back and encoded like a demoted
// entry, so walking a history the tiers moved off the GPU does not bring it
// all back as patches; so does every patch past the walk's GPU cap
// (kHistoryWalkGpuPatchBytes). False on allocation failure.
static bool CaptureHistoryWalkPatch(CanvasImpl& impl, const CanvasImpl::HistoryEntry& e,
                                    const std::string& scratchTex, uint32_t w, uint32_t h,
                                    bool offGpu, CanvasImpl::HistoryEntry& patch) {
    TextureRegistry& reg = *impl.textureRegistry;
    std::string tex = CaptureEntryShapeAt(reg, e, scratchTex, static_cast<int>(w), static_cast<int>(h));
    if (tex.empty()) return false;
    patch.layerId   = e.layerId;
    patch.boundsX   = e.boundsX;
    patch.boundsY   = e.boundsY;
    patch.boundsW   = e.boundsW;
    patch.boundsH   = e.boundsH;
    patch.tiles     = e.tiles;
    patch.atlasCols = e.atlasCols;
    if (offGpu) {
        std::vector<uint8_t> rgba;
        int rw = 0, rh = 0;
        HistoryStore::CountSyncReadback();
        if (reg.ReadTextureData(tex, rgba, rw, rh) && rw > 0 && rh > 0) {
            auto stored = std::make_shared<StoredHistoryPixels>();
            stored->w = rw;
            stored->h = rh;
            auto encoded = std::make_shared<std::vector<uint8_t>>();
            if (EncodeHistoryPixels(rgba.data(), rw, rh, *encoded)) {
                stored->encoded = std::move(encoded);
            } else {
                stored->raw = HistoryPixelsView(std::move(rgba), rw, rh);
            }
            patch.stored = std::move(stored);
            reg.ReleaseTexture(tex);
            return true;
        }
        // The readback failed: the patch stays on the GPU.
    }
    patch.textureSnapshot = std::move(tex);
    return true;
}

// One step of a reconstruction: apply history entry `e` to `s`, in either
// direction (an undo entry steps down, a redo entry or a walk patch steps
// up). With `patch` (the walk's backward pass), first keep what the step
// overwrites. False only when that capture failed.
static bool ApplyHistoryEntryToScratch(CanvasImpl& impl, CanvasImpl::HistoryScratch& s,
                                       const CanvasImpl::HistoryEntry& e,
                                       CanvasImpl::HistoryWalkPatch* patch) {
    TextureRegistry& reg = *impl.textureRegistry;
    if (e.isResize) {
        // Crossing a resize entry swaps the whole reconstruction to the
        // entry's per-layer snapshots at the entry's dims (COPIES — entries
        // deeper in the walk restore into them). Layers deleted from the
        // current stack are not copied: unique layer ids mean they can never
        // composite, and deeper entries for them skip via HistoryScratchFor.
        if (patch) {
            // The walk keeps the reconstruction it is leaving (moved, not
            // copied): stepping back up over this entry restores it whole.
            patch->isResize = true;
            patch->before = std::move(s);
            s = CanvasImpl::HistoryScratch{};
        } else {
            impl.ReleaseScratchLayers(s);
        }
        for (const auto& snap : e.layerSnaps) {
            if (snap.second.empty() || impl.FindLayer(snap.first) == impl.layers.end()) continue;
            std::string copy = reg.CopyTexture(snap.second);
            if (!copy.empty()) s.layers[snap.first] = std::move(copy);
        }
        s.resizeCrossed = true;
        s.w = e.resizeW;
        s.h = e.resizeH;
        return true;
    }
    // Off the GPU (#766): restore from a transient upload, leaving the entry
    // where the tiers put it (a preview is not a use).
    const CanvasImpl::HistoryEntry* src = &e;
    CanvasImpl::HistoryEntry view;
    if (e.textureSnapshot.empty() && e.stored) {
        std::vector<uint8_t> rgba;
        if (!e.stored->Pixels(rgba)) return true;
        view = e;
        view.stored.reset();
        view.textureSnapshot = reg.CreateTextureFromRGBABytes(rgba.data(), e.stored->w, e.stored->h);
        if (view.textureSnapshot.empty()) return true;
        src = &view;
    }
    if (src->textureSnapshot.empty()) return true;
    bool ok = true;
    if (std::string* dst = HistoryScratchFor(impl, s, e.layerId)) {
        if (patch) {
            size_t& gpuBytes = impl.historyWalk.gpuPatchBytes;
            const bool offGpu = src == &view || gpuBytes + e.byteSize > CanvasImpl::kHistoryWalkGpuPatchBytes;
            ok = CaptureHistoryWalkPatch(impl, *src, *dst, s.w, s.h, offGpu, patch->entry);
            if (ok && !patch->entry.textureSnapshot.empty()) gpuBytes += e.byteSize;
        }
        if (ok) RestoreEntryInto(reg, *dst, static_cast<int>(s.w), static_cast<int>(s.h), *src);
    }
    if (src == &view) reg.ReleaseTexture(view.textureSnapshot);
    return ok;
}

// Composite reconstruction `s` into `outTex` under CURRENT layer props /
// order / clip masks, each layer's texture swapped for its scratch copy where
// one exists. `outTex` is (re)allocated at s.w x s.h, and kept when its dims
// (outW x outH) match so the returned id stays stable for display binding.
// Raw layer textures, not #388 display overrides: history frames show pixel
// history, not live-filter previews. After a crossed resize the live
// textures are at the wrong dims, so layers without a scratch copy (created
// after the resize) drop out. False on allocation failure.
static bool CompositeHistoryScratch(CanvasImpl& impl, const CanvasImpl::HistoryScratch& s,
                                    std::string& outTex, uint32_t& outW, uint32_t& outH) {
    TextureRegistry& reg = *impl.textureRegistry;
    if (!outTex.empty() && (outW != s.w || outH != s.h)) {
        reg.ReleaseTexture(outTex);
        outTex.clear();
    }
    if (outTex.empty()) {
        outTex = reg.CreateBlankTexture(static_cast<int>(s.w), static_cast<int>(s.h),
                                        0.0f, 0.0f, 0.0f, 0.0f);
        if (outTex.empty()) return false;
        outW = s.w;
        outH = s.h;
    }

    static const std::string kEmptyTex;
    auto texFor = [&](const CanvasImpl::LayerEntry& layer) -> const std::string& {
        auto found = s.layers.find(layer.id);
        if (found != s.layers.end()) return found->second;  // "" = nonexistent
        if (s.resizeCrossed) return kEmptyTex;
        return layer.textureId;
    };
    const std::vector<TextureRegistry::LayerInput> inputs =
        BuildCompositeInputsWith(impl, texFor);

    const int w = static_cast<int>(s.w);
    const int h = static_cast<int>(s.h);
    if (inputs.empty()) {
        reg.ClearTexture(outTex, 0.0f, 0.0f, 0.0f, 0.0f);
    } else if (reg.CompositeLayers(inputs, w, h, outTex, /*region*/ nullptr).empty()) {
        // Same degrade as CompositeTextureId: no-clip per-layer blend.
        reg.ClearTexture(outTex, 0.0f, 0.0f, 0.0f, 0.0f);
        for (size_t i = 0; i < inputs.size(); i++) {
            const int blendMode = (i == 0) ? 0 : inputs[i].blendMode;
            reg.WriteTexture(outTex, {outTex, inputs[i].textureId},
                [&](IRenderer& gpu, void* dest, auto tex) {
                    gpu.BlendTexturesRegion(dest, tex[0], tex[1], blendMode, inputs[i].opacity, 0, 0, w, h);
                    return true;
                });
        }
    }
    return true;
}

std::string Canvas::RenderHistoryFrame(size_t target) {
    if (!_impl || !_impl->textureRegistry) return "";
    if (_impl->strokeInProgress)           return "";

    const size_t cursor = _impl->undoStack.size();
    const size_t total  = cursor + _impl->redoStack.size();
    if (target > total) return "";

    // Per-layer scratch textures reconstructed to the state at `target`.
    CanvasImpl::HistoryScratch scratch;
    scratch.w = _impl->width;
    scratch.h = _impl->height;
    if (target <= cursor) {
        // Backward: replay undo entries newest -> target (inclusive), the
        // serial-Undo pop order.
        for (size_t i = cursor; i-- > target; ) {
            ApplyHistoryEntryToScratch(*_impl, scratch, _impl->undoStack[i], nullptr);
        }
    } else {
        // Forward: replay redo entries in serial-Redo pop order — from the
        // top of the stack (redoStack[size-1] pops first) down to the
        // boundary entry.
        const size_t k = target - cursor;
        const size_t redoSize = _impl->redoStack.size();
        for (size_t i = redoSize; i-- > redoSize - k; ) {
            ApplyHistoryEntryToScratch(*_impl, scratch, _impl->redoStack[i], nullptr);
        }
    }

    const bool ok = CompositeHistoryScratch(*_impl, scratch, _impl->historyFrameTextureId,
                                            _impl->historyFrameW, _impl->historyFrameH);
    _impl->ReleaseScratchLayers(scratch);
    return ok ? _impl->historyFrameTextureId : "";
}

bool Canvas::BeginHistoryWalk() {
    if (!_impl || !_impl->textureRegistry) return false;
    _impl->ReleaseHistoryWalk();
    if (_impl->strokeInProgress) return false;

    CanvasImpl::HistoryWalk& w = _impl->historyWalk;
    const size_t cursor = _impl->undoStack.size();
    w.scratch.w = _impl->width;
    w.scratch.h = _impl->height;
    w.patches.resize(cursor);
    // Down from the cursor to state 0 in the serial-Undo pop order, ONCE,
    // keeping what each step overwrites as the patch back up.
    for (size_t i = cursor; i-- > 0; ) {
        if (!ApplyHistoryEntryToScratch(*_impl, w.scratch, _impl->undoStack[i], &w.patches[i])) {
            _impl->ReleaseHistoryWalk();
            return false;
        }
    }
    w.shape  = _impl->CurrentHistoryShape();
    w.state  = 0;
    w.active = true;
    return true;
}

std::string Canvas::HistoryWalkFrame(size_t target) {
    if (!_impl || !_impl->textureRegistry) return "";
    CanvasImpl::HistoryWalk& w = _impl->historyWalk;
    if (!w.active || _impl->strokeInProgress) return "";
    if (!(_impl->CurrentHistoryShape() == w.shape)) {
        // A backstop: every history mutation ends the walk itself.
        _impl->ReleaseHistoryWalk();
        return "";
    }
    const size_t cursor = w.shape.cursor;
    if (target > w.shape.total || target < w.state) return "";

    const size_t redoSize = _impl->redoStack.size();
    for (; w.state < target; w.state++) {
        if (w.state < cursor) {
            CanvasImpl::HistoryWalkPatch& p = w.patches[w.state];
            if (p.isResize) {
                // Back up over a resize: the reconstruction it left, whole.
                _impl->ReleaseScratchLayers(w.scratch);
                w.scratch = std::move(p.before);
                p.before = CanvasImpl::HistoryScratch{};
            } else {
                ApplyHistoryEntryToScratch(*_impl, w.scratch, p.entry, nullptr);
            }
            // Spent: states only climb.
            _impl->ReleaseHistoryEntry(p.entry);
        } else {
            // Above the cursor: the redo entries in serial-Redo pop order
            // (redoStack[size-1] first), as RenderHistoryFrame replays them.
            ApplyHistoryEntryToScratch(*_impl, w.scratch,
                                       _impl->redoStack[redoSize - 1 - (w.state - cursor)], nullptr);
        }
    }

    if (!CompositeHistoryScratch(*_impl, w.scratch, w.frameTextureId, w.frameW, w.frameH)) return "";
    return w.frameTextureId;
}

void Canvas::EndHistoryWalk() {
    if (_impl) _impl->ReleaseHistoryWalk();
}

// Tests (#766 P2-3): FNV-1a over both stacks, entry by entry: identity,
// shape, tier, and the pixels wherever the tiers hold them. Read-only: a
// stored entry is decoded, never brought back.
std::string Canvas::HistoryFingerprintForTests() const {
    if (!_impl || !_impl->textureRegistry) return "";
    TextureRegistry& reg = *_impl->textureRegistry;
    uint64_t hash = 1469598103934665603ull;
    auto mix = [&](const void* p, size_t n) {
        const uint8_t* b = static_cast<const uint8_t*>(p);
        for (size_t i = 0; i < n; i++) { hash ^= b[i]; hash *= 1099511628211ull; }
    };
    auto mixU64 = [&](uint64_t v) { mix(&v, sizeof v); };
    auto mixStr = [&](const std::string& s) { mixU64(s.size()); mix(s.data(), s.size()); };
    auto mixPixels = [&](const std::vector<uint8_t>& px, int w, int h) {
        mixU64(static_cast<uint64_t>(w));
        mixU64(static_cast<uint64_t>(h));
        mix(px.data(), px.size());
    };
    auto mixTex = [&](const std::string& tex) {
        std::vector<uint8_t> px;
        int w = 0, h = 0;
        if (tex.empty() || !reg.ReadTextureData(tex, px, w, h)) { mixU64(UINT64_MAX); return; }
        mixPixels(px, w, h);
    };
    auto visit = [&](const CanvasImpl::HistoryEntry& e) {
        mixU64(e.serial);
        mixStr(e.layerId);
        mixU64(e.isResize ? 1 : 0);
        for (int32_t v : { e.boundsX, e.boundsY, e.boundsW, e.boundsH, e.atlasCols }) {
            mixU64(static_cast<uint64_t>(static_cast<int64_t>(v)));
        }
        mixU64(e.tiles.size());
        for (const auto& t : e.tiles) {
            for (int32_t v : { t.x, t.y, t.w, t.h }) mixU64(static_cast<uint64_t>(static_cast<int64_t>(v)));
        }
        mixU64(e.byteSize);
        if (e.isResize) {
            mixU64(e.resizeW);
            mixU64(e.resizeH);
            for (const auto& snap : e.layerSnaps) { mixStr(snap.first); mixTex(snap.second); }
            return;
        }
        mixU64(e.stored ? 1 : 0);   // the tier: a read must not move it
        if (e.textureSnapshot.empty() && e.stored) {
            std::vector<uint8_t> px;
            if (e.stored->Pixels(px)) mixPixels(px, e.stored->w, e.stored->h);
            else mixU64(UINT64_MAX);
        } else {
            mixTex(e.textureSnapshot);
        }
    };
    mixU64(_impl->undoStack.size());
    for (const auto& e : _impl->undoStack) visit(e);
    mixU64(_impl->redoStack.size());
    for (const auto& e : _impl->redoStack) visit(e);
    char buf[17];
    std::snprintf(buf, sizeof buf, "%016llx", static_cast<unsigned long long>(hash));
    return buf;
}

// Timelapse recording (#458 Phase 2 / #461)
// Thin forwarding over the CanvasRecorder; see CanvasRecorder.h for the
// contract and Canvas.h for the public surface docs.

void Canvas::StartTimelapseRecording() {
    if (!_impl || !_impl->textureRegistry) return;
    if (!_impl->recorder) {
        _impl->recorder = std::make_unique<CanvasRecorder>(_impl->textureRegistry,
                                                           _impl->timelapseTaskQueue,
                                                           _impl->timelapseSegmentFolder);
    }
    if (_impl->recorder->Start()) {
        // Mutations happened while stopped: append a full-canvas BRIDGE
        // (jump-cut over the gap) instead of destroying the log.
        RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Bridge),
                                0, 0, static_cast<int32_t>(_impl->width),
                                static_cast<int32_t>(_impl->height));
    }
}

// Lands every capture on its way and every shed region (#921).
static void FlushTimelapseLog(const Canvas& canvas, CanvasImpl& impl) {
    impl.recorder->FlushPendingCaptures();
    if (impl.strokeInProgress || !impl.recorder->OwesShed()) return;
    const std::string comp = canvas.CompositeTextureId();
    while (!comp.empty() && impl.recorder->SettleShed(comp, impl.width, impl.height)) impl.recorder->FlushPendingCaptures();
}

void Canvas::StopTimelapseRecording() {
    if (!_impl || !_impl->recorder) return;
    // Land a deferred layer-op patch from the live composite first (#766):
    // PrepareCapture does not run once stopped, so the patch would stay
    // pending forever while FrameCount counts it, and the last frame would
    // fail to render.
    if (_impl->recorder->HasPendingLayerOp()) EnsureTimelapseBase();
    LandHeldTimelapseCaptures(/*force*/ true);
    FlushTimelapseLog(*this, *_impl);
    _impl->recorder->Stop();
}

bool Canvas::IsTimelapseRecording() const {
    return _impl && _impl->recorder && _impl->recorder->IsRecording();
}

bool Canvas::IsTimelapseStale() const {
    return _impl && _impl->recorder && _impl->recorder->IsStale();
}

uint64_t Canvas::TimelapseRevision() const {
    return (_impl && _impl->recorder) ? _impl->recorder->Revision() : 0;
}

// Defined with SetLayerFilterTexture below.
static bool AnyLayerFilterBehind(const CanvasImpl& impl);

bool Canvas::DrainOneTimelapseCapture(size_t maxArea) {
    if (!_impl || !_impl->recorder) return false;
    // A shed region (#921), on a frame with no stroke anywhere.
    if (maxArea == SIZE_MAX && _impl->recorder->OwesShed() && !_impl->strokeInProgress
        && _impl->timelapseSeekDepth == 0 && !AnyLayerFilterBehind(*_impl)) {
        const std::string comp = CompositeTextureId();
        if (!comp.empty()) _impl->recorder->SettleShed(comp, _impl->width, _impl->height);
    }
    return _impl->recorder->DrainOnePendingCapture(maxArea);
}

bool Canvas::HasPendingTimelapseWork() const {
    return _impl && _impl->recorder && _impl->recorder->HasPendingWork();
}

// Dab capture (#554 Phase C)

void Canvas::SetTimelapseDabCapture(bool on) {
    if (!_impl || !_impl->textureRegistry) return;
    if (!_impl->recorder) {
        // Arming order is caller-defined (the JS session layer may set the
        // dab flag before startTimelapseRecording) — create lazily like
        // StartTimelapseRecording does. Disarming without a recorder is a
        // no-op, not a reason to allocate one.
        if (!on) return;
        _impl->recorder = std::make_unique<CanvasRecorder>(_impl->textureRegistry,
                                                           _impl->timelapseTaskQueue,
                                                           _impl->timelapseSegmentFolder);
    }
    _impl->recorder->SetDabCapture(on);
}

bool Canvas::IsTimelapseDabCapture() const {
    return _impl && _impl->recorder && _impl->recorder->DabCaptureEnabled();
}

bool Canvas::TickTimelapseDabCapture() {
    if (!_impl || !_impl->recorder) return false;
    // A held capture (#766) whose filter output never arrived (a filter
    // that errors, a pipeline that stopped): land it from what the canvas
    // shows. HasPendingWork keeps the frames coming until it does.
    if (!_impl->strokeInProgress && _impl->recorder->HasHeld()
        && _impl->recorder->HeldAgeMs() > CanvasRecorder::kMaxHoldMs) {
        LandHeldTimelapseCaptures(/*force*/ true);
    }
    // Fires ONLY during an in-flight stroke — the exact opposite gate of
    // the drain — and never mid-batch (the composite lags pending dabs
    // until EndDabBatch flushes them).
    if (!_impl->strokeInProgress || _impl->dabBatchActive) return false;
    if (!_impl->recorder->IsRecording() || !_impl->recorder->DabCaptureEnabled()) return false;
    if (!_impl->timelapseDabDirty.any) return false;
    // Same 1px AA margin as the composite's region refresh; CaptureEvent
    // clamps to the canvas.
    const StrokeBounds& b = _impl->timelapseDabDirty;
    const int32_t x0 = static_cast<int32_t>(std::floor(b.minX)) - 1;
    const int32_t y0 = static_cast<int32_t>(std::floor(b.minY)) - 1;
    const int32_t x1 = static_cast<int32_t>(std::ceil(b.maxX)) + 1;
    const int32_t y1 = static_cast<int32_t>(std::ceil(b.maxY)) + 1;
    const std::string comp = CompositeTextureId();
    if (comp.empty()) return false;
    if (!_impl->recorder->TickDabCapture(comp, _impl->width, _impl->height,
                                         x0, y0, x1 - x0, y1 - y0)) {
        // Paced / pressure-skipped / crop failed: the union keeps growing,
        // which is always pixel-safe (D4) — never reset on failure.
        return false;
    }
    _impl->timelapseDabDirty = StrokeBounds{};
    _impl->timelapseDabCapturedThisStroke = true;
    return true;
}

void Canvas::SetTimelapseSegmentFolder(std::shared_ptr<TimelapseSegments> folder) {
    if (_impl) _impl->timelapseSegmentFolder = std::move(folder);
}

void Canvas::SetTimelapseTaskQueue(TaskQueue* queue) {
    if (!_impl) return;
    _impl->timelapseTaskQueue = queue;
    if (_impl->recorder) _impl->recorder->SetTaskQueue(queue);
}

size_t Canvas::TimelapseFrameCount() const {
    if (!_impl || !_impl->recorder) return 0;
    // Count reads expect the materialized truth (the UI + bake walk
    // indices up to this). Flush queued captures first — guarded so a
    // mid-stroke poll (History popover open while painting) can't pull
    // the readback+encode back onto the stroke path; the count then lags
    // by the queue depth until pen-up, which the next read corrects.
    // (Pimpl indirection: mutating the recorder from a const method is
    // the same pointer-semantics as the other const wrappers here.)
    if (!_impl->strokeInProgress) {
        LandHeldTimelapseCaptures(/*force*/ true);
        FlushTimelapseLog(*this, *_impl);
    }
    return _impl->recorder->FrameCount();
}

std::vector<uint32_t> Canvas::TimelapseEventTimesMs() const {
    if (!_impl || !_impl->recorder) return {};
    // Same flush guard as TimelapseFrameCount: index parity between the
    // two reads is what the As-drawn bake plan (#554) relies on.
    if (!_impl->strokeInProgress) {
        LandHeldTimelapseCaptures(/*force*/ true);
        FlushTimelapseLog(*this, *_impl);
    }
    return _impl->recorder->EventTimesMs();
}

size_t Canvas::TimelapseQueuedFrameCount() const {
    return (_impl && _impl->recorder) ? _impl->recorder->QueuedFrameCount() : 0;
}

std::vector<uint32_t> Canvas::TimelapseQueuedEventTimesMs() const {
    if (!_impl || !_impl->recorder) return {};
    return _impl->recorder->QueuedEventTimesMs();
}

std::string Canvas::RenderTimelapseFrame(size_t index) {
    if (!_impl || !_impl->recorder) return "";
    if (_impl->strokeInProgress)    return "";
    EnsureTimelapseBase();   // materialize a pending deferred layer-op patch
    return _impl->recorder->RenderFrame(index);
}

void Canvas::EndTimelapseReplay() {
    if (_impl && _impl->recorder) _impl->recorder->EndReplay();
}

size_t Canvas::TimelapseByteSize() const {
    return (_impl && _impl->recorder) ? _impl->recorder->ByteSize() : 0;
}

Canvas::TimelapseStorage Canvas::TimelapseStorageInfo() const {
    TimelapseStorage s;
    if (!_impl || !_impl->recorder) return s;
    const CanvasRecorder& r = *_impl->recorder;
    s.bytes = r.ByteSize();
    s.residentBytes = r.ResidentBytes();
    s.pendingCropBytes = r.PendingCropBytes();
    s.segments = r.SegmentCount();
    s.writtenSegments = r.WrittenSegmentCount();
    s.mirrorBytes = r.MirrorBytes();
    return s;
}

void Canvas::FinishTimelapseSegmentWrites() {
    if (_impl && _impl->recorder) _impl->recorder->FinishSegmentWrites();
}

size_t Canvas::SealTimelapseForBackup() {
    return _impl && _impl->recorder ? _impl->recorder->SealForBackup() : 0;
}

size_t Canvas::TimelapseSegmentWritesInFlight() {
    return _impl && _impl->recorder ? _impl->recorder->SegmentWritesInFlight() : 0;
}

bool Canvas::SaveTimelapseTo(BlobStore& store, const std::string& nodeId) {
    if (!_impl || !_impl->recorder) return false;
    EnsureTimelapseBase();   // materialize a pending deferred layer-op patch
    FlushTimelapseLog(*this, *_impl);
    return _impl->recorder->SaveTo(store, nodeId);
}

bool Canvas::AddTimelapseSourcePicture(const std::string& docPath, const std::string& assetId,
                                       const std::string& hash) {
    if (!_impl || !_impl->recorder) return false;
    return _impl->recorder->OfferSourcePicture(docPath, assetId, hash);
}

size_t Canvas::ReferenceTimelapseSources(BlobStore& store, const std::vector<std::string>& assetIds) {
    if (!_impl || !_impl->recorder) return 0;
    for (const std::string& id : assetIds) _impl->recorder->AddSourcePicture(store, id);
    // Settled events only: a capture still on its way lands after them.
    EnsureTimelapseBase();
    FlushTimelapseLog(*this, *_impl);
    return _impl->recorder->ReferenceLeadingSources();
}

bool Canvas::SaveTimelapseManifestTo(BlobStore& store, const std::string& nodeId) {
    if (!_impl || !_impl->recorder) return false;
    EnsureTimelapseBase();
    FlushTimelapseLog(*this, *_impl);
    return _impl->recorder->SaveManifestTo(store, nodeId);
}

void Canvas::PurgeTimelapse() {
    if (_impl && _impl->recorder) _impl->recorder->Purge();
    if (_impl) _impl->timelapseCatchUpKind = -1;
}

std::vector<uint8_t> Canvas::SerializeTimelapse() {
    if (!_impl || !_impl->recorder) return {};
    EnsureTimelapseBase();   // materialize a pending deferred layer-op patch
    // Serialize() is const/pure — materialize queued captures here so the
    // written blob always carries the full log (#488 P2b).
    FlushTimelapseLog(*this, *_impl);
    return _impl->recorder->Serialize();
}

bool Canvas::LoadTimelapse(const uint8_t* data, size_t length) {
    if (!_impl || !_impl->textureRegistry) return false;
    if (!_impl->recorder) {
        _impl->recorder = std::make_unique<CanvasRecorder>(_impl->textureRegistry,
                                                           _impl->timelapseTaskQueue,
                                                           _impl->timelapseSegmentFolder);
    }
    return _impl->recorder->Load(data, length);
}

uint64_t Canvas::BeginTimelapseResume() {
    if (!_impl || !_impl->textureRegistry) return 0;
    if (!_impl->recorder) {
        _impl->recorder = std::make_unique<CanvasRecorder>(_impl->textureRegistry,
                                                           _impl->timelapseTaskQueue,
                                                           _impl->timelapseSegmentFolder);
    }
    return _impl->recorder->BeginResume();
}

bool Canvas::FinishTimelapseResume(uint64_t token, const uint8_t* data, size_t length) {
    if (!_impl || !_impl->recorder) return false;
    bool bridgeOwed = false;
    if (!_impl->recorder->FinishResume(token, data, length, &bridgeOwed)) return false;
    if (bridgeOwed) {
        RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Bridge),
                                0, 0, static_cast<int32_t>(_impl->width),
                                static_cast<int32_t>(_impl->height));
    }
    return true;
}

void Canvas::TimelapseResumeCopyFailed(uint64_t token) {
    if (_impl && _impl->recorder) _impl->recorder->ResumeCopyFailed(token);
}

void Canvas::CancelTimelapseResume() {
    if (_impl && _impl->recorder) _impl->recorder->CancelResume();
}

int Canvas::TimelapseResumeState() const {
    return static_cast<int>((_impl && _impl->recorder) ? _impl->recorder->GetResumeState()
                                                         : CanvasRecorder::ResumeState::None);
}

// A held capture about to land from a canvas whose filter output is still
// behind (#766): note it, so the output's arrival records the canvas again.
static void NoteForcedTimelapseLanding(CanvasImpl& impl) {
    if (impl.timelapseCatchUpKind < 0 && impl.recorder && impl.recorder->HasHeld()
        && AnyLayerFilterBehind(impl)) {
        impl.timelapseCatchUpKind = static_cast<int>(impl.recorder->HeldFrontKind());
    }
}

void Canvas::EnsureTimelapseBase(bool materializePending) {
    if (!_impl || !_impl->recorder || !_impl->recorder->IsRecording()) return;
    // Skip the composite build when PrepareCapture would no-op (the
    // common per-mutation case: base exists, no deferred layer op).
    if (!_impl->recorder->NeedsPrepare(materializePending)) return;
    NoteForcedTimelapseLanding(*_impl);   // PrepareCapture lands what is held
    // Callers invoke this at the ENTRY of every mutating op, when pixels
    // are still pre-mutation: the Base captures the untouched canvas, and
    // a pending layer-op patch materializes at its gesture's settled state.
    const std::string comp = CompositeTextureId();
    if (comp.empty()) return;
    _impl->recorder->PrepareCapture(comp, _impl->width, _impl->height, materializePending);
}

void Canvas::BeginTimelapseSeek() {
    if (!_impl) return;
    if (_impl->timelapseSeekDepth++ == 0) _impl->timelapseSeekAny = false;
}

void Canvas::EndTimelapseSeek() {
    if (!_impl || _impl->timelapseSeekDepth == 0) return;
    if (--_impl->timelapseSeekDepth > 0 || !_impl->timelapseSeekAny) return;
    _impl->timelapseSeekAny = false;
    RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Bridge),
                            _impl->timelapseSeekX0, _impl->timelapseSeekY0,
                            _impl->timelapseSeekX1 - _impl->timelapseSeekX0,
                            _impl->timelapseSeekY1 - _impl->timelapseSeekY0);
}

void Canvas::RecordTimelapseMutation(int kind, int32_t x, int32_t y, int32_t w, int32_t h) {
    if (!_impl || !_impl->recorder) return;
    // Inside a history seek (#766 P2-11) an undo or redo step only widens
    // the seek's union: the walk is one visual event, recorded at its end.
    const auto seekKind = static_cast<CanvasRecorder::EventKind>(kind);
    if (_impl->timelapseSeekDepth > 0 && w > 0 && h > 0
        && (seekKind == CanvasRecorder::EventKind::Undo || seekKind == CanvasRecorder::EventKind::Redo
            || seekKind == CanvasRecorder::EventKind::Bridge)) {
        if (!_impl->timelapseSeekAny) {
            _impl->timelapseSeekX0 = x; _impl->timelapseSeekY0 = y;
            _impl->timelapseSeekX1 = x + w; _impl->timelapseSeekY1 = y + h;
            _impl->timelapseSeekAny = true;
        } else {
            _impl->timelapseSeekX0 = std::min(_impl->timelapseSeekX0, x);
            _impl->timelapseSeekY0 = std::min(_impl->timelapseSeekY0, y);
            _impl->timelapseSeekX1 = std::max(_impl->timelapseSeekX1, x + w);
            _impl->timelapseSeekY1 = std::max(_impl->timelapseSeekY1, y + h);
        }
        return;
    }
    // #554 Phase C: fold any UNCAPTURED dab-dirty region into a Stroke
    // event's patch. After a ClearStrokeLayer wipe the dirty union can
    // exceed the final stroke bounds (the re-stamp moved); without the
    // fold, replay keeps pre-wipe ink a captured DabDelta already showed.
    // No-op in the common case (dirty ⊆ stroke bounds). CaptureEvent
    // clamps to the canvas, so unclamped folds are fine.
    if (static_cast<CanvasRecorder::EventKind>(kind) == CanvasRecorder::EventKind::Stroke
        && _impl->recorder->DabCaptureEnabled() && _impl->timelapseDabDirty.any
        && w > 0 && h > 0) {
        const StrokeBounds& d = _impl->timelapseDabDirty;
        const int32_t dx0 = static_cast<int32_t>(std::floor(d.minX)) - 1;
        const int32_t dy0 = static_cast<int32_t>(std::floor(d.minY)) - 1;
        const int32_t dx1 = static_cast<int32_t>(std::ceil(d.maxX)) + 1;
        const int32_t dy1 = static_cast<int32_t>(std::ceil(d.maxY)) + 1;
        const int32_t x1 = std::max(x + w, dx1);
        const int32_t y1 = std::max(y + h, dy1);
        x = std::min(x, dx0);
        y = std::min(y, dy0);
        w = x1 - x;
        h = y1 - y;
    }
    if (static_cast<CanvasRecorder::EventKind>(kind) == CanvasRecorder::EventKind::Stroke) {
        _impl->timelapseDabDirty = StrokeBounds{};
        _impl->timelapseDabCapturedThisStroke = false;
    }
    if (!_impl->recorder->IsRecording()) {
        // Mark the log stale without paying for a composite build.
        _impl->recorder->OnMutation(static_cast<CanvasRecorder::EventKind>(kind),
                                    "", 0, 0, 0, 0, 0, 0);
        return;
    }
    // A layer filter the pipeline applies has not caught up with these
    // pixels (#766): the composite still shows the layer's previous
    // filtered output. Hold the capture until it lands (CanvasRecorder.h,
    // "Held captures"). A LayerOp is already deferred to the next boundary,
    // which lands what is held first.
    // Known limit: a mutation that BEGINS before the filter catches up (two
    // edits inside one pipeline run, ~200 ms) lands the held one from the
    // canvas as it is then: for a stroke that is its live preview, for an
    // undo the previous output. One in-between frame can be off; the end
    // state is always right, since the next landing captures it.
    if (static_cast<CanvasRecorder::EventKind>(kind) != CanvasRecorder::EventKind::LayerOp
        && (_impl->recorder->HasHeld() || AnyLayerFilterBehind(*_impl))
        && _impl->recorder->HoldMutation(static_cast<CanvasRecorder::EventKind>(kind), x, y, w, h)) {
        return;
    }
    const std::string comp = CompositeTextureId();
    if (comp.empty()) return;
    _impl->recorder->OnMutation(static_cast<CanvasRecorder::EventKind>(kind),
                                comp, _impl->width, _impl->height, x, y, w, h);
}

void Canvas::PushPaintHistoryEntry(const LayerId& layerId,
                                   std::string snapshotTextureId,
                                   int32_t boundsX, int32_t boundsY,
                                   int32_t boundsW, int32_t boundsH) {
    PushPaintHistoryEntry(layerId, std::move(snapshotTextureId),
                          boundsX, boundsY, boundsW, boundsH, {}, 0);
}

void Canvas::PushPaintHistoryEntry(const LayerId& layerId,
                                   std::string snapshotTextureId,
                                   int32_t boundsX, int32_t boundsY,
                                   int32_t boundsW, int32_t boundsH,
                                   std::vector<HistoryTileRect> tiles,
                                   int32_t atlasCols) {
    if (!_impl || !_impl->textureRegistry) {
        if (!snapshotTextureId.empty() && _impl && _impl->textureRegistry) {
            _impl->textureRegistry->ReleaseTexture(snapshotTextureId);
        }
        return;
    }
    if (snapshotTextureId.empty()) return;

    // New entry — clear redo stack first (standard undo invariant).
    for (auto& redo : _impl->redoStack) _impl->ReleaseHistoryEntry(redo);
    _impl->redoStack.clear();

    CanvasImpl::HistoryEntry entry;
    entry.layerId         = layerId;
    entry.textureSnapshot = std::move(snapshotTextureId);
    entry.boundsX         = boundsX;
    entry.boundsY         = boundsY;
    entry.boundsW         = boundsW;
    entry.boundsH         = boundsH;
    entry.tiles           = std::move(tiles);
    entry.atlasCols       = atlasCols;
    entry.useStamp        = NextHistoryStamp();
    // Record the snapshot's full byte size for the byte-budget trim below.
    int snapW = 0, snapH = 0;
    if (_impl->textureRegistry->GetTextureInfo(entry.textureSnapshot, snapW, snapH)) {
        entry.byteSize = static_cast<size_t>(snapW) * static_cast<size_t>(snapH) * 4;
    }
    entry.serial = _impl->nextHistorySerial++;
    entry.useStamp = NextHistoryStamp();
    _impl->undoStack.push_back(std::move(entry));
    AfterHistoryPush(*_impl);

    // #493: same reasoning as the timelapse hook below - this is the funnel
    // every pixel-mutating op passes through, so the layer's content revision
    // moves here. The save / autosave bakes read it to decide whether a layer
    // needs re-encoding (texture identity is stable across strokes and cannot
    // answer that).
    BumpLayerContentRev(*_impl, layerId);

    // Timelapse (#461): every pixel-mutating op funnels through here
    // (CommitStroke + the CanvasRegistry cross-canvas ops), so this one
    // hook records them all with their touched bbox.
    RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::Stroke),
                            boundsX, boundsY, boundsW, boundsH);
}

// Selection mask binding

void Canvas::SetSelectionMask(const std::string& maskTextureId) {
    if (DabStreamTap::On()) DabStreamTap::Push(DabTapOp::SelectionMask, Id(), maskTextureId.empty() ? 0u : 1u);
    if (!_impl || _impl->selectionMaskTextureId == maskTextureId) return;
    // Retain before release: the same id can come back through here.
    if (_impl->textureRegistry && !maskTextureId.empty()) _impl->textureRegistry->RetainTexture(maskTextureId);
    ClearSelectionMaskRef(*_impl);
    _impl->selectionMaskTextureId = maskTextureId;
}
void Canvas::ClearSelectionMask() {
    if (DabStreamTap::On()) DabStreamTap::Push(DabTapOp::SelectionMask, Id(), 0u);
    if (_impl) ClearSelectionMaskRef(*_impl);
}

// A visible layer whose filter output is behind its pixels (#766).
static bool AnyLayerFilterBehind(const CanvasImpl& impl) {
    for (const auto& l : impl.layers) {
        if (l.props.visible && !l.filterTextureId.empty() && l.filterRev != l.contentRev) return true;
    }
    return false;
}

void Canvas::SetLayerFilterTexture(const LayerId& id, const std::string& texId, bool filterChanged) {
    if (!_impl || !_impl->textureRegistry) return;
    auto it = _impl->FindLayer(id);
    if (it == _impl->layers.end()) return;
    TextureRegistry& reg = *_impl->textureRegistry;
    const std::string next = (!texId.empty() && reg.HasTexture(texId)) ? texId : std::string();
    // A filter change is a layer op. An empty log founds its Base on the
    // canvas before it; an interim tick of the same drag does not flush the
    // previous tick's coalesced patch. Skipped while captures are held: the
    // entry would land them from the composite this call is about to fix.
    if (filterChanged && !(_impl->recorder && _impl->recorder->HasHeld())) {
        EnsureTimelapseBase(/*materializePending*/ false);
    }
    if (next != it->filterTextureId) {
        if (!next.empty()) reg.RetainTexture(next);
        if (!it->filterTextureId.empty()) reg.ReleaseTexture(it->filterTextureId);
        it->filterTextureId = next;
    }
    it->filterRev = it->contentRev;
    if (!_impl->strokeInProgress) it->displayTextureId.reset();
    _impl->compositeDirty = true;
    ++_impl->liveRev;
    RefreshMultiLayerComposite(*_impl);
    if (filterChanged) {
        RecordTimelapseMutation(static_cast<int>(CanvasRecorder::EventKind::LayerOp),
                                0, 0, static_cast<int32_t>(_impl->width),
                                static_cast<int32_t>(_impl->height));
    }
    const bool hadHeld = _impl->recorder && _impl->recorder->HasHeld();
    LandHeldTimelapseCaptures(/*force*/ false);
    // The output a forced landing ran ahead of has arrived (#766). Held
    // captures that landed just now, or a filter change's layer op, show it
    // already; otherwise record the canvas once more, full canvas, so the
    // timelapse ends on what the person sees (the recorder's duplicate-still
    // dedup drops it when nothing visible changed). Mid-stroke on another
    // layer, wait for a later push: the stroke's own patch covers only its
    // rect. The JS side makes this push arrive before a close or a save
    // (layerFilterSync's flush catch-up): one mechanism, two triggers.
    if (_impl->timelapseCatchUpKind >= 0 && !AnyLayerFilterBehind(*_impl)) {
        const auto kind = static_cast<CanvasRecorder::EventKind>(_impl->timelapseCatchUpKind);
        if (hadHeld || filterChanged) {
            _impl->timelapseCatchUpKind = -1;
        } else if (!_impl->strokeInProgress && _impl->recorder) {
            _impl->timelapseCatchUpKind = -1;
            const int32_t w = static_cast<int32_t>(_impl->width);
            const int32_t h = static_cast<int32_t>(_impl->height);
            if (!_impl->recorder->IsRecording()) {
                _impl->recorder->OnMutation(kind, "", 0, 0, 0, 0, 0, 0);   // marks the log stale
            } else {
                EnsureTimelapseBase();   // a pending layer op lands first
                const std::string comp = CompositeTextureId();
                if (!comp.empty()) _impl->recorder->OnMutation(kind, comp, _impl->width, _impl->height, 0, 0, w, h);
            }
        }
    }
}

bool Canvas::IsLayerFilterBehind(const LayerId& id) const {
    if (!_impl) return false;
    for (const auto& l : _impl->layers) {
        if (l.id == id) return !l.filterTextureId.empty() && l.filterRev != l.contentRev;
    }
    return false;
}

void Canvas::LandHeldTimelapseCaptures(bool force) const {
    if (!_impl || !_impl->recorder || !_impl->recorder->HasHeld()) return;
    if (!force && AnyLayerFilterBehind(*_impl)) return;
    NoteForcedTimelapseLanding(*_impl);
    const std::string comp = CompositeTextureId();
    if (comp.empty()) return;
    _impl->recorder->ResolveHeld(comp, _impl->width, _impl->height);
}

void Canvas::SetLayerDisplayTexture(const LayerId& id, const std::string& texId) {
    if (!_impl) return;
    for (auto& layer : _impl->layers) {
        if (layer.id != id) continue;
        // Empty clears the override (revert to the raw layer texture).
        if (texId.empty()) {
            if (!layer.displayTextureId.has_value()) return;  // already clear — no-op
            layer.displayTextureId.reset();
        } else {
            if (layer.displayTextureId == texId) {
                // Same override id: the live filter mutates a fresh texture id
                // per frame, so this is rare — but if the id is unchanged the
                // pixels may still differ (in-place), so fall through to refresh.
            }
            layer.displayTextureId = texId;
        }
        _impl->compositeDirty = true;
        ++_impl->liveRev;
        // Refresh the cached composite IN PLACE so a live-filter frame is
        // visible immediately (the display Image is bound to the stable
        // composite id; no setTextureId needed). No-op when no composite
        // texture is allocated yet — the next CompositeTextureId() builds it.
        RefreshMultiLayerComposite(*_impl);
        return;
    }
}

// Callbacks

void Canvas::SetStrokeCommittedCallback(StrokeCommittedCallback cb) {
    if (_impl) _impl->strokeCommittedCallback = std::move(cb);
}
void Canvas::SetLayerChangedCallback(LayerChangedCallback cb) {
    if (_impl) _impl->layerChangedCallback = std::move(cb);
}
void Canvas::SetLayerRemovedCallback(LayerRemovedCallback cb) {
    if (_impl) _impl->layerRemovedCallback = std::move(cb);
}

} // namespace magerie
