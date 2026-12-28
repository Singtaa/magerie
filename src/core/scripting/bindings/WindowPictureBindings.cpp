// magerie.window.pictureRegion: a PNG of what the window shows inside one
// rect, for the board picture an agent asks for (mcp/pictureBoard.ts,
// docs/design/headless.md). One frame is drawn now and the rect read from it,
// area-averaged down to the longest edge asked for (never up) and encoded,
// all here: the frame is millions of pixels, which JS must never loop over.
// pictureRegionLater is the same picture with no wait: the frame is drawn
// now, and a worker does the rest while the person goes on (Voice Notes takes
// one at each pointing word, voice/track.ts).

#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/JSBoundary.h"
#include "async/TaskQueue.h"
#include "renderer/PngEncoder.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <exception>
#include <future>
#include <memory>
#include <vector>

namespace magerie {

namespace {

// A part of a frame, and where it lies in it: device pixels.
struct FramePart : IRenderer::ReadbackView {
    int x = 0, y = 0;
};

struct Picture {
    int width = 0, height = 0;
    std::vector<uint8_t> png;   // empty: nothing could be read
};

// Area average of a BGRA part into outW x outH straight RGBA: each output
// pixel is the mean of the source pixels its footprint covers, edges weighted
// by the part covered.
std::vector<uint8_t> Shrink(const FramePart& part, int outW, int outH) {
    const int w = part.width, h = part.height;
    std::vector<uint8_t> out(size_t(outW) * size_t(outH) * 4);
    const double sx = double(w) / outW;
    const double sy = double(h) / outH;
    for (int oy = 0; oy < outH; oy++) {
        const double fy0 = oy * sy, fy1 = fy0 + sy;
        const int iy0 = int(fy0), iy1 = std::min(h, int(std::ceil(fy1)));
        for (int ox = 0; ox < outW; ox++) {
            const double fx0 = ox * sx, fx1 = fx0 + sx;
            const int ix0 = int(fx0), ix1 = std::min(w, int(std::ceil(fx1)));
            double acc[4] = {0, 0, 0, 0};
            double total = 0;
            for (int iy = iy0; iy < iy1; iy++) {
                const double wy = std::min(fy1, double(iy + 1)) - std::max(fy0, double(iy));
                const uint8_t* row = part.data + size_t(iy) * part.rowBytes;
                for (int ix = ix0; ix < ix1; ix++) {
                    const double wt = wy * (std::min(fx1, double(ix + 1)) - std::max(fx0, double(ix)));
                    const uint8_t* p = row + size_t(ix) * 4;
                    acc[0] += wt * p[2];
                    acc[1] += wt * p[1];
                    acc[2] += wt * p[0];
                    acc[3] += wt * p[3];
                    total += wt;
                }
            }
            uint8_t* d = out.data() + (size_t(oy) * size_t(outW) + size_t(ox)) * 4;
            for (int ch = 0; ch < 4; ch++) {
                d[ch] = static_cast<uint8_t>(std::clamp(std::lround(acc[ch] / std::max(total, 1e-9)), 0L, 255L));
            }
        }
    }
    return out;
}

// The ring's colour (#00E5FF): clear of the laser's red and the UI's greys.
constexpr uint8_t kRing[4] = {0, 229, 255, 255};
constexpr double kRingHalf = 2, kDotRadius = 14;   // picture pixels: half its width; the radius round one spot

constexpr double kPi = 3.14159265358979323846;

struct Spot { double x, y; };

// The path, in picture pixels, drawn on the picture; one spot gets a ring
// round it and a dot.
void DrawRing(std::vector<uint8_t>& rgba, int w, int h, std::vector<Spot> path) {
    auto dab = [&](double cx, double cy) {
        const int left = std::max(0, int(std::floor(cx - kRingHalf))), right = std::min(w - 1, int(std::ceil(cx + kRingHalf)));
        const int top = std::max(0, int(std::floor(cy - kRingHalf))), bottom = std::min(h - 1, int(std::ceil(cy + kRingHalf)));
        for (int y = top; y <= bottom; y++) {
            for (int x = left; x <= right; x++) {
                if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > kRingHalf * kRingHalf + 0.5) continue;
                std::copy(kRing, kRing + 4, rgba.begin() + (ptrdiff_t(y) * w + x) * 4);
            }
        }
    };
    if (path.size() == 1) {
        const Spot c = path[0];
        dab(c.x, c.y);
        path.clear();
        for (int i = 0; i <= 40; i++) path.push_back({c.x + kDotRadius * std::cos(i * kPi / 20), c.y + kDotRadius * std::sin(i * kPi / 20)});
    }
    const double reach = double(w) + h;   // a point far off the picture never makes a long walk
    for (size_t i = 1; i < path.size(); i++) {
        const Spot a = path[i - 1], b = path[i];
        const double length = std::hypot(b.x - a.x, b.y - a.y);
        if (!(length < reach * 4)) continue;
        const int steps = std::max(1, int(std::ceil(length)));
        for (int s = 0; s <= steps; s++) dab(a.x + (b.x - a.x) * s / steps, a.y + (b.y - a.y) * s / steps);
    }
}

// Draws a frame now and reads the rect (logical points, as getScreenRect
// gives) from it, so the picture is the scene as it stands. The part lands
// once the GPU has copied it; a renderer that cannot copy without a wait has
// it landed on return.
std::future<FramePart> DrawAndRead(App& app, double x, double y, double w, double h) {
    IRenderer& renderer = app.GetRenderer();
    const double dpr = std::max(0.01, double(renderer.GetDevicePixelRatio()));
    const int x0 = int(std::lround(x * dpr)), y0 = int(std::lround(y * dpr));
    const int x1 = int(std::lround((x + w) * dpr)), y1 = int(std::lround((y + h) * dpr));
    auto landed = std::make_shared<std::promise<FramePart>>();
    std::future<FramePart> part = landed->get_future();
    const bool later = renderer.ReadNextFrame(x0, y0, x1 - x0, y1 - y0, [landed, x0, y0](IRenderer::ReadbackView view) {
        landed->set_value({std::move(view), std::max(0, x0), std::max(0, y0)});
    });
    if (!later) renderer.RequestReadback();
    // Drawn even when nothing is dirty; kept pictures stand where nothing
    // marked them (#1116).
    app.RequestFrame();
    app.Render();
    if (later) {
        renderer.DropFrameRead();   // no frame took it: a window with no drawable
        return part;
    }
    auto frame = std::make_shared<std::vector<uint8_t>>();
    int fw = 0, fh = 0;
    FramePart cut;
    if (renderer.ReadbackFrame(*frame, fw, fh)) {
        const int cx = std::clamp(x0, 0, fw), cy = std::clamp(y0, 0, fh);
        cut.x = cx;
        cut.y = cy;
        cut.width = std::clamp(x1, cx, fw) - cx;
        cut.height = std::clamp(y1, cy, fh) - cy;
        cut.rowBytes = size_t(fw) * 4;
        cut.format = IRenderer::ReadbackFormat::BGRA8;
        cut.data = frame->data() + size_t(cy) * cut.rowBytes + size_t(cx) * 4;
        cut.owner = frame;
    }
    landed->set_value(std::move(cut));
    return part;
}

// Any thread: waits for the part, then shrinks it, draws the ring (device
// pixels of the frame) and encodes it.
Picture Encode(std::future<FramePart>& landing, double maxEdge, std::vector<Spot> ring) {
    const FramePart part = landing.get();
    if (!part.data || part.width <= 0 || part.height <= 0) return {};
    const double scale = std::min(1.0, std::max(1.0, maxEdge) / double(std::max(part.width, part.height)));
    Picture out;
    out.width = std::max(1, int(std::lround(part.width * scale)));
    out.height = std::max(1, int(std::lround(part.height * scale)));
    std::vector<uint8_t> rgba = Shrink(part, out.width, out.height);
    for (Spot& p : ring) p = {(p.x - part.x) * out.width / part.width, (p.y - part.y) * out.height / part.height};
    DrawRing(rgba, out.width, out.height, std::move(ring));
    out.png = EncodeRGBAToPng(rgba.data(), out.width, out.height);
    return out;
}

::JSValue ToJS(JSContext* c, const Picture& picture) {
    if (picture.png.empty()) return JS_NULL;
    ::JSValue obj = JS_NewObject(c);
    JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, picture.width));
    JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, picture.height));
    JS_SetPropertyStr(c, obj, "png", JS_NewUint8ArrayCopy(c, picture.png.data(), picture.png.size()));
    return obj;
}

struct Ask {
    App* app = nullptr;
    double x = 0, y = 0, w = 0, h = 0, maxEdge = 0;
};

Ask ReadAsk(JSContext* c, int argc, ::JSValue* argv) {
    Ask a;
    if (argc < 5) return a;
    a.app = ElementBindings::GetApp(c);
    JS_ToFloat64(c, &a.x, argv[0]);
    JS_ToFloat64(c, &a.y, argv[1]);
    JS_ToFloat64(c, &a.w, argv[2]);
    JS_ToFloat64(c, &a.h, argv[3]);
    JS_ToFloat64(c, &a.maxEdge, argv[4]);
    return a;
}

// [x, y, x, y, ...] in window points, as device pixels.
std::vector<Spot> ReadRing(JSContext* c, ::JSValue list, double dpr) {
    std::vector<Spot> ring;
    if (!JS_IsArray(list)) return ring;
    auto number = [&](uint32_t i) {
        ::JSValue v = JS_GetPropertyUint32(c, list, i);
        double d = 0;
        JS_ToFloat64(c, &d, v);
        JS_FreeValue(c, v);
        return d * dpr;
    };
    ::JSValue lengthVal = JS_GetPropertyStr(c, list, "length");
    uint32_t length = 0;
    JS_ToUint32(c, &length, lengthVal);
    JS_FreeValue(c, lengthVal);
    for (uint32_t i = 0; i + 1 < length; i += 2) {
        const double x = number(i);
        ring.push_back({x, number(i + 1)});
    }
    return ring;
}

// pictureRegionLater's answer: a picture being made. take() waits for it.
using Coming = std::shared_future<Picture>;

JSClassID g_comingClassId = 0;

void ComingFinalizer(::JSRuntime*, ::JSValueConst val) noexcept {
    delete static_cast<Coming*>(JS_GetOpaque(val, g_comingClassId));
}

const JSClassDef kComingClass = { "WindowPicture", ComingFinalizer, nullptr, nullptr, nullptr };

::JSValue Take(JSContext* c, ::JSValueConst self, int, ::JSValueConst*) {
    auto* coming = static_cast<Coming*>(JS_GetOpaque(self, g_comingClassId));
    if (!coming) return JS_NULL;
    try {
        return ToJS(c, coming->get());
    } catch (const std::exception&) {
        return JS_NULL;   // the worker went with the app before it ran
    }
}

} // namespace

namespace internal {

void RegisterWindowPictureAPIs(JSRuntime& runtime, JSValue& windowNS) {
    // pictureRegion(x, y, width, height, maxEdge): the window's pixels in
    // the rect, longest edge at most maxEdge device pixels. Null when nothing
    // can be read back or the rect misses the frame.
    windowNS.SetProperty("pictureRegion", runtime.NewFunction("pictureRegion",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const Ask a = ReadAsk(c, argc, argv);
            if (!a.app) return JSValue(c, JS_NULL);
            std::future<FramePart> part = DrawAndRead(*a.app, a.x, a.y, a.w, a.h);
            return JSValue(c, ToJS(c, Encode(part, a.maxEdge, {})));
        }));

    JSContext* ctx = runtime.GetContext();
    ::JSRuntime* rt = JS_GetRuntime(ctx);
    if (g_comingClassId == 0) JS_NewClassID(rt, &g_comingClassId);
    if (!JS_IsRegisteredClass(rt, g_comingClassId)) JS_NewClass(rt, g_comingClassId, &kComingClass);
    ::JSValue proto = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, proto, "take", NewGuardedCFunction(ctx, Take, "take", 0));
    JS_SetClassProto(ctx, g_comingClassId, proto);

    // pictureRegionLater(..., ring?): { take() }, the same picture of the
    // same frame, drawn now and made on a worker, a ring drawn on it.
    windowNS.SetProperty("pictureRegionLater", runtime.NewFunction("pictureRegionLater",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const Ask a = ReadAsk(c, argc, argv);
            if (!a.app) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObjectClass(c, g_comingClassId);
            if (JS_IsException(obj)) return JSValue(c, obj);
            std::vector<Spot> ring;
            if (argc > 5) ring = ReadRing(c, argv[5], a.app->GetRenderer().GetDevicePixelRatio());
            auto part = std::make_shared<std::future<FramePart>>(DrawAndRead(*a.app, a.x, a.y, a.w, a.h));
            auto make = std::make_shared<std::packaged_task<Picture()>>([part, maxEdge = a.maxEdge, ring = std::move(ring)] { return Encode(*part, maxEdge, ring); });
            JS_SetOpaque(obj, new Coming(make->get_future().share()));
            a.app->GetTaskQueue().Submit<bool>([make] { (*make)(); return true; }, [](bool) {}, nullptr, "window-picture");
            return JSValue(c, obj);
        }));
}

} // namespace internal

} // namespace magerie
