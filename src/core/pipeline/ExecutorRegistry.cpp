#include "pipeline/ExecutorRegistry.h"

#include "json/Json.h"
#include "renderer/TextureRegistry.h"
#include "Types.h"

#define _USE_MATH_DEFINES  // MSVC: expose M_PI from <cmath> — must precede the include
#include <cmath>
#include <cstdlib>
#include <initializer_list>
#include <sstream>
#include <utility>
#include <vector>

// MSVC may still not expose M_PI even with _USE_MATH_DEFINES when an earlier
// include pulled in <math.h> first; keep the explicit fallback.
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

namespace magerie {

// Registry

ExecutorRegistry::ExecutorRegistry() = default;
ExecutorRegistry::~ExecutorRegistry() = default;

void ExecutorRegistry::Register(const std::string& nodeType, NativeExecutor executor) {
    if (nodeType.empty() || !executor) return;
    _executors[nodeType] = Entry{ std::move(executor), /*enabled=*/true };
}

void ExecutorRegistry::Unregister(const std::string& nodeType) {
    _executors.erase(nodeType);
}

const NativeExecutor* ExecutorRegistry::FindEnabled(const std::string& nodeType) const {
    auto it = _executors.find(nodeType);
    if (it == _executors.end() || !it->second.enabled) return nullptr;
    return &it->second.executor;
}

bool ExecutorRegistry::Has(const std::string& nodeType) const {
    return _executors.find(nodeType) != _executors.end();
}

void ExecutorRegistry::SetEnabled(const std::string& nodeType, bool enabled) {
    auto it = _executors.find(nodeType);
    if (it != _executors.end()) it->second.enabled = enabled;
}

bool ExecutorRegistry::IsEnabled(const std::string& nodeType) const {
    auto it = _executors.find(nodeType);
    return it != _executors.end() && it->second.enabled;
}

// Param access
//
// paramsJson is the node's params as JS serialized them. Each executor
// parses it once with the core reader (core/json, #819) and reads the
// fields it needs with a fallback: an absent field, a field of another
// type, and params that are not a JSON object all read as the node's
// default, mirroring `params.x ?? default` in JS.
// scripts/check-native-executor-params.mjs reads the
// `params.NumberOr("key", <default>)` calls (String / Bool too, and the
// `params.Find*("key")` probes) in each executor body.

namespace {

json::Value ParseParams(const std::string& paramsJson) {
    json::Value params;
    if (!json::Parse(paramsJson, params) || !params.IsObject()) return json::Value();
    return params;
}

// Shared output helpers
//
// Wire format mirrors js/src/pipeline/NativePipelineEngine.ts
// encodeNodeOutputToNative exactly — the JS decode side
// (translateNativeOutputToNodeOutput) reads these without knowing
// which side produced them.

// `tiles`: the image repeats seamlessly (a Noise with Tile on), so a filter
// after it reads round the edge (its Edges on Auto). Written only when true,
// as the JS encoder does (ImageHandle.tiles).
std::string ImageSidecar(int width, int height, bool tiles) {
    std::ostringstream os;
    os << "{\"width\":" << width << ",\"height\":" << height;
    if (tiles) os << ",\"tiles\":true";
    os << "}";
    return os.str();
}

NodePortOutput ImageOutput(const std::string& portId, const std::string& textureId,
                           int width, int height, bool tiles = false) {
    NodePortOutput out;
    out.portId    = portId;
    out.textureId = textureId;
    out.valueJson = ImageSidecar(width, height, tiles);
    out.byteSize  = static_cast<uint32_t>(width) * static_cast<uint32_t>(height) * 4u;
    return out;
}

NodePortOutput EmptyOutput(const std::string& portId) {
    NodePortOutput out;
    out.portId = portId;
    return out;
}

NodePortOutput ErrorOutput(const std::string& portId, const std::string& message) {
    NodePortOutput out;
    out.portId = portId;
    // Mirrors the JS encoder's `{ error: message }` valueJson. Message
    // strings here contain no characters needing JSON escaping.
    out.valueJson = "{\"error\":\"" + message + "\"}";
    return out;
}

// A node with nothing on an input it needs (#1402): empty, with the inputs it
// lacks. The twin of js/src/nodes/_waiting.ts,
// and the same valueJson the JS encoder writes. Port ids need no escaping.
NodePortOutput WaitingOutput(const std::string& portId, std::initializer_list<const char*> inputs) {
    NodePortOutput out;
    out.portId = portId;
    std::string list;
    for (const char* in : inputs) list += std::string(list.empty() ? "" : ",") + "\"" + in + "\"";
    out.valueJson = "{\"waiting\":[" + list + "]}";
    return out;
}

// Resolve an image input by SHORT port id, accepting the production
// prefixed form (`<nodeId>-<portId>`) too — mirrors the dual-form
// lookup in Pipeline::GetNodeOutput and the JS input resolver.
const NodePortOutput* FindImageInput(const ExecuteRequest& req, const std::string& shortId) {
    const std::string prefixed = req.nodeId + "-" + shortId;
    for (const auto& in : req.inputs) {
        if ((in.portId == shortId || in.portId == prefixed) && !in.textureId.empty()) {
            return &in;
        }
    }
    return nullptr;
}

// Read a JSON array of gradient-stop objects into (position, colorHex) pairs:
// [{"position":0,"color":"#000000"},{"position":1,"color":"#ffffff"}].
// Position defaults to 0 when absent; a stop with no color string is
// skipped. Used by ExecuteGradient (#575 multi-stop).
struct GradientStopRaw { float position = 0.0f; std::string color; };
std::vector<GradientStopRaw> ParseGradientStops(const json::Value& colors) {
    std::vector<GradientStopRaw> stops;
    for (const json::Value& entry : colors.AsArray()) {
        GradientStopRaw stop;
        stop.color = entry.StringOr("color", "");
        stop.position = static_cast<float>(entry.NumberOr("position", 0.0));
        if (!stop.color.empty()) stops.push_back(stop);
    }
    return stops;
}

// Does the input say it tiles (its sidecar's `tiles`)?
bool InputTiles(const NodePortOutput& in) {
    json::Value sidecar;
    return json::Parse(in.valueJson, sidecar) && sidecar.BoolOr("tiles", false);
}

// A neighbour filter's Edges param: "wrap" and "clamp" decide; "auto" (and
// anything else) follows the input. Twin of resolveEdges in
// js/src/nodes/_edges.ts.
bool ResolveWrap(const std::string& edges, bool inputTiles) {
    if (edges == "wrap") return true;
    if (edges == "clamp") return false;
    return inputTiles;
}

// Input dimensions from the sidecar, falling back to the registry.
void InputDims(const NodePortOutput& in, TextureRegistry& textures, int& w, int& h) {
    json::Value sidecar;
    if (json::Parse(in.valueJson, sidecar)) {
        w = static_cast<int>(sidecar.NumberOr("width", 0));
        h = static_cast<int>(sidecar.NumberOr("height", 0));
    }
    if (w <= 0 || h <= 0) {
        textures.GetTextureInfo(in.textureId, w, h);
    }
}

// The size rule for a node that mixes image inputs (#875; its full text and
// the JS twin are js/src/nodes/_mixSize.ts): the output takes the size of the
// first input that has a size of its own (a 1x1 is a constant, not a size),
// and every other input is stretched to it with ResizeTexture's bilinear
// filter before the kernel, which reads both at the same pixel, runs.
struct FittedInputs {
    int w = 0, h = 0;
    bool tiles = false;                   // every input with a size tiles
    std::vector<std::string> textureIds;  // in input order, each at w x h
    std::vector<std::string> temps;       // the stretched copies, for ReleaseFitted
};

FittedInputs FitInputs(const std::vector<const NodePortOutput*>& inputs, TextureRegistry& textures) {
    FittedInputs fit;
    std::vector<std::pair<int, int>> dims;
    for (const NodePortOutput* in : inputs) {
        int w = 0, h = 0;
        InputDims(*in, textures, w, h);
        dims.emplace_back(w, h);
    }
    for (const auto& [w, h] : dims) {
        if (w * h > 1) { fit.w = w; fit.h = h; break; }
    }
    // A pointwise mix tiles when every input with a size of its own does (a
    // 1x1 is a constant, the same on both sides of any seam). Twin of
    // mixTiles in js/src/nodes/_edges.ts.
    bool anySized = false, allTile = true;
    for (size_t i = 0; i < inputs.size(); i++) {
        if (dims[i].first * dims[i].second <= 1) continue;
        anySized = true;
        if (!InputTiles(*inputs[i])) allTile = false;
    }
    fit.tiles = anySized && allTile;
    if (fit.w == 0 && !dims.empty()) { fit.w = dims[0].first; fit.h = dims[0].second; }
    for (size_t i = 0; i < inputs.size(); i++) {
        std::string id;
        if (dims[i].first != fit.w || dims[i].second != fit.h) {
            id = textures.MakeTexture({inputs[i]->textureId},
                [&](IRenderer& gpu, auto tex, int& outW, int& outH) {
                    outW = fit.w;
                    outH = fit.h;
                    return gpu.ResizeTexture(tex[0], fit.w, fit.h);
                });
        }
        if (id.empty()) {
            fit.textureIds.push_back(inputs[i]->textureId);
        } else {
            fit.temps.push_back(id);
            fit.textureIds.push_back(id);
        }
    }
    return fit;
}

void ReleaseFitted(const FittedInputs& fit, TextureRegistry& textures) {
    for (const std::string& id : fit.temps) textures.ReleaseTexture(id);
}

// blend (first native port, #305 item 3.1)
//
// Mirrors js/src/nodes/blend/blend/definition.ts execute() — including
// the single-input identity blend (which produces an OWNED texture so
// cache eviction never releases an upstream's texture) and the
// answer waiting for either input (WaitingOutput, #1402). The CPU pixel-loop branch
// is not ported: it only runs when context.gpu is absent (JS unit
// tests with a mocked gpu), which cannot happen on the native path.

// Mirror of BLEND_MODE_MAP in js/src/nodes/blend/blendUtils.ts
// (numeric constants match IRenderer.h).
int BlendModeFromString(const std::string& mode) {
    if (mode == "normal")      return 0;
    if (mode == "multiply")    return 1;
    if (mode == "screen")      return 2;
    if (mode == "overlay")     return 3;
    if (mode == "add")         return 4;
    if (mode == "subtract")    return 5;
    if (mode == "softLight")   return 7;
    if (mode == "hardLight")   return 8;
    if (mode == "colorDodge")  return 9;
    if (mode == "colorBurn")   return 10;
    if (mode == "darken")      return 11;
    if (mode == "lighten")     return 12;
    if (mode == "difference")  return 13;
    if (mode == "exclusion")   return 14;
    if (mode == "hue")         return 15;
    if (mode == "saturation")  return 16;
    if (mode == "color")       return 17;
    if (mode == "luminosity")  return 18;
    if (mode == "vividLight")  return 19;
    if (mode == "linearLight") return 20;
    if (mode == "pinLight")    return 21;
    if (mode == "linearBurn")  return 22;
    return 0;
}

ExecutorResult ExecuteBlend(const ExecuteRequest& req, const NativeExecutorContext& ctx) {
    ExecutorResult result;
    if (!ctx.textures) {
        result.errorMessage = "native blend: no texture registry";
        return result;
    }
    TextureRegistry& textures = *ctx.textures;
    const std::string outPort = "out-image";

    const NodePortOutput* inA = FindImageInput(req, "in-a");
    const NodePortOutput* inB = FindImageInput(req, "in-b");

    if (!inA && !inB) {
        result.outputs.push_back(WaitingOutput(outPort, { "in-a", "in-b" }));
        return result;
    }
    if (ctx.isCancelled && ctx.isCancelled()) {
        result.outputs.push_back(EmptyOutput(outPort));
        return result;
    }

    // Single input: identity blend producing an owned texture (never
    // pass an upstream's texture through — eviction would UAF it).
    if (!inA || !inB) {
        const NodePortOutput& solo = inA ? *inA : *inB;
        int w = 0, h = 0;
        InputDims(solo, textures, w, h);
        const std::string texId =
            textures.MakeTexture({solo.textureId, solo.textureId},
                [&](IRenderer& gpu, auto tex, int&, int&) {
                    return gpu.BlendTextures(tex[0], tex[1], 0, 0.0f);
                });
        if (texId.empty()) {
            result.outputs.push_back(EmptyOutput(outPort));
            return result;
        }
        result.outputs.push_back(ImageOutput(outPort, texId, w, h, InputTiles(solo)));
        return result;
    }

    // A Mask picture weighs the blend per pixel by its brightness (a
    // lerp from A to the blend, at full precision): the mask fits to A's
    // size with the inputs, and maskMode 2 reads its luma.
    const NodePortOutput* inMask = FindImageInput(req, "in-mask");
    const FittedInputs fit = inMask ? FitInputs({ inA, inB, inMask }, textures) : FitInputs({ inA, inB }, textures);
    const json::Value params = ParseParams(req.paramsJson);
    const std::string mode = params.StringOr("mode", "normal");
    const double opacity   = params.NumberOr("opacity", 1.0);
    constexpr int kMaskByLuma = 2;
    const std::string texId = inMask
        ? textures.MakeTexture({fit.textureIds[0], fit.textureIds[1], fit.textureIds[2]},
            [&](IRenderer& gpu, auto tex, int&, int&) {
                return gpu.BlendTexturesMasked(tex[0], tex[1], tex[2], BlendModeFromString(mode),
                                               static_cast<float>(opacity), kMaskByLuma);
            })
        : textures.MakeTexture({fit.textureIds[0], fit.textureIds[1]},
            [&](IRenderer& gpu, auto tex, int&, int&) {
                return gpu.BlendTextures(tex[0], tex[1], BlendModeFromString(mode), static_cast<float>(opacity));
            });
    ReleaseFitted(fit, textures);
    if (texId.empty()) {
        // JS falls through to a CPU branch that produces an empty
        // (non-GPU) handle for GPU inputs — downstream sees "empty"
        // either way.
        result.outputs.push_back(EmptyOutput(outPort));
        return result;
    }
    result.outputs.push_back(ImageOutput(outPort, texId, fit.w, fit.h, fit.tiles));
    return result;
}

} // namespace

// Generators (#305 item 3.1, third group)
//
// Both generators are pure outputs (no image inputs): they call a
// single TextureRegistry creation method and wrap the result as an
// image output. Width/height come from explicit params when present
// (null → the scheduler's size). Parity with the JS executors is exact by
// construction: native and JS both call the same underlying GPU kernel.

namespace {

// The size a generator draws at, as js/src/nodes/_drawSize.ts: its own Width
// and Height times the graph's Working Size (rounded, at least 1 px; 0 stays
// 0, an invalid size), else the size the scheduler resolved (Auto), already
// scaled. A subgraph interior gets no per-node size pushed, so its own is
// read here.
std::pair<int, int> DrawSize(const json::Value* width, const json::Value* height, const ExecuteRequest& req) {
    auto own = [&](const json::Value* v, uint32_t resolved) {
        if (v == nullptr || !v->IsNumber()) return static_cast<int>(resolved);
        const double px = v->AsNumber();
        if (px <= 0.0 || req.workingScale >= 1.0) return static_cast<int>(px);
        return std::max(1, static_cast<int>(std::lround(px * req.workingScale)));
    };
    return { own(width, req.outputWidth), own(height, req.outputHeight) };
}

} // namespace

ExecutorResult ExecuteNoise(const ExecuteRequest& req, const NativeExecutorContext& ctx) {
    ExecutorResult result;
    if (!ctx.textures) {
        result.errorMessage = "native noise: no texture registry";
        return result;
    }
    if (ctx.isCancelled && ctx.isCancelled()) {
        result.outputs.push_back(EmptyOutput("out-image"));
        return result;
    }

    const json::Value params = ParseParams(req.paramsJson);
    const auto [w, h] = DrawSize(params.Find("width"), params.Find("height"), req);
    if (w <= 0 || h <= 0) {
        result.outputs.push_back(EmptyOutput("out-image"));
        return result;
    }

    // Noise type (mirrors NOISE_TYPE_MAP in js/src/nodes/generators/noise/core.ts)
    const std::string typeStr = params.StringOr("type", "simplex");
    int noiseType = 1; // simplex
    if      (typeStr == "perlin")  noiseType = 0;
    else if (typeStr == "voronoi") noiseType = 2;
    else if (typeStr == "white")   noiseType = 3;
    // "turbulence" / "ridged" are the simplex kernel with a FORCED per-octave
    // fold (resolveNoisePreset in core.ts), not kernels of their own:
    // noiseType stays 1 and `fractal` is overridden below. With the octave
    // normalised to n = s*0.5+0.5, billow's |2n-1| is |s| (OneJS
    // onejsTurbulence) and ridged's (1-|2n-1|)^2 is (1-|s|)^2 (onejsRidged).

    // Voronoi sub-mode (VORONOI_MODE_MAP)
    const std::string voronoiModeStr = params.StringOr("voronoiMode", "f1");
    int voronoiMode = 0;
    if      (voronoiModeStr == "f2")    voronoiMode = 1;
    else if (voronoiModeStr == "f2-f1") voronoiMode = 2;
    else if (voronoiModeStr == "cell")  voronoiMode = 3;   // #588 flat facets

    // #588 shaping + tileable output (FRACTAL_MAP / NoiseGPUOpts in core.ts).
    // Production runs THIS executor, not the JS twin: unread here, Fractal /
    // Warp / Lacunarity / Cell / Tileable render as no-ops on the board while
    // every unit test passes. Pinned by noise-native-executor.test.tsx, which
    // drives the real engine.
    const std::string fractalStr = params.StringOr("fractal", "standard");
    int fractal = 0;
    if      (fractalStr == "ridged") fractal = 1;
    else if (fractalStr == "billow") fractal = 2;
    if      (typeStr == "turbulence") fractal = 2;   // |s| per octave
    else if (typeStr == "ridged")     fractal = 1;   // (1-|s|)^2 per octave
    const float lacunarity = static_cast<float>(params.NumberOr("lacunarity", 2.0));
    const float warp       = static_cast<float>(params.NumberOr("warp", 0.0));
    const bool  tile       = params.BoolOr("tile", false);

    // A wire into in-param-scale / -offsetX / -offsetY is in the params
    // already (MergeParamDrivingInputs, PipelineDrivenParams.cpp).
    const double finalScale  = params.NumberOr("scale",  8.0);
    // scaleY resolution, mirroring the JS twin (#455 rounds 3-6):
    // - a DIALED scaleY (differing from scale) wins: real anisotropic intent;
    // - scaleY equal to scale is the old default-stamped baseline and must
    //   not veto Aspect;
    // - aspect "square" derives the Y frequency from the OUTPUT aspect
    //   (scale * H/W) so features stay square-pixel on non-square outputs
    //   (the 16:9 video/filter-frame case); absent/"stretch" keeps legacy
    //   normalized-uv sampling (saved docs byte-identical).
    // NOTE: production noise runs THIS native executor - the JS definition is
    // its twin. Six review rounds patched only the twin; keep them in sync
    // (pinned by the measured-anisotropy e2e in video-live-filter-e2e).
    // Lock (2026-09): an explicit `scaleLock` decides outright - locked
    // follows scale (then Aspect), unlocked honours scaleY as dialed. Absent
    // = the legacy equality rule. Twin of the JS definition's `locked`.
    double finalScaleY = params.NumberOr("scaleY", finalScale);
    const bool hasLock = params.Find("scaleLock") != nullptr;
    const bool locked = hasLock ? params.BoolOr("scaleLock", true)
                                : (finalScaleY == finalScale);
    if (locked) {
        finalScaleY = finalScale;
        if (w > 0) {
            const std::string aspect = params.StringOr("aspect", "stretch"); // spec default (check-native-executor-params)
            if (aspect == "square") finalScaleY = finalScale * (static_cast<double>(h) / w);
        }
    }

    const double finalOffsetX = params.NumberOr("offsetX", 0.0);
    const double finalOffsetY = params.NumberOr("offsetY", 0.0);

    const int   seed        = static_cast<int>(params.NumberOr("seed",        0.0));
    const int   octaves     = static_cast<int>(params.NumberOr("octaves",     4.0));
    const float persistence = static_cast<float>(params.NumberOr("persistence", 0.5));
    // Bit Depth (docs/design/height-precision.md): "32" writes RGBA32F, the
    // same values without the 8-bit rounding. Absent = "8", saved docs as before.
    const bool float32 = params.StringOr("bitDepth", "8") == "32";

    const std::string texId = ctx.textures->MakeTexture({},
        [&](IRenderer& gpu, auto, int& outW, int& outH) {
            outW = w;
            outH = h;
            return gpu.GenerateNoiseTexture(
                w, h, noiseType, static_cast<float>(finalScale), static_cast<float>(finalScaleY), seed,
                octaves, persistence, static_cast<float>(finalOffsetX), static_cast<float>(finalOffsetY),
                voronoiMode, lacunarity, warp, fractal, tile, float32);
        });
    if (texId.empty()) {
        result.outputs.push_back(EmptyOutput("out-image"));
        return result;
    }
    // Tile on wraps every octave's lattice: the image repeats seamlessly.
    result.outputs.push_back(ImageOutput("out-image", texId, w, h, tile));
    return result;
}

ExecutorResult ExecuteGradient(const ExecuteRequest& req, const NativeExecutorContext& ctx) {
    ExecutorResult result;
    if (!ctx.textures) {
        result.errorMessage = "native gradient: no texture registry";
        return result;
    }
    if (ctx.isCancelled && ctx.isCancelled()) {
        result.outputs.push_back(EmptyOutput("out-image"));
        return result;
    }

    const json::Value params = ParseParams(req.paramsJson);
    const auto [w, h] = DrawSize(params.Find("width"), params.Find("height"), req);
    if (w <= 0 || h <= 0) {
        result.outputs.push_back(ErrorOutput("out-image", "Gradient: invalid output dimensions"));
        return result;
    }

    // Gradient type (mirrors GRADIENT_TYPE_MAP in gradient/definition.ts)
    const std::string typeStr = params.StringOr("type", "linear");
    int gradientType = 0; // linear
    if      (typeStr == "radial")  gradientType = 1;
    else if (typeStr == "angular") gradientType = 2;

    // Angle stored as degrees in params; native API takes radians.
    const double angleDeg = params.NumberOr("angle", 0.0);
    const float  angleRad = static_cast<float>(angleDeg * M_PI / 180.0);

    const float centerX = static_cast<float>(params.NumberOr("centerX", 0.5));
    const float centerY = static_cast<float>(params.NumberOr("centerY", 0.5));

    // Parse the "colors" JSON array into the flat [pos, r, g, b, a] x N stops
    // the multi-stop kernel takes (#575). The field is always present. Positions
    // are clamped + sorted; up to 16 stops (excess dropped by the renderer).
    std::vector<float> stops;
    {
        if (const json::Value* colors = params.FindArray("colors")) {
            auto raw = ParseGradientStops(*colors);
            std::stable_sort(raw.begin(), raw.end(),
                [](const GradientStopRaw& a, const GradientStopRaw& b) { return a.position < b.position; });
            for (const auto& s : raw) {
                Color c = Color::FromHex(s.color);
                float pos = std::max(0.0f, std::min(1.0f, s.position));
                stops.push_back(pos);
                stops.push_back(c.r); stops.push_back(c.g); stops.push_back(c.b); stops.push_back(c.a);
            }
        }
    }
    if (stops.empty()) {
        // Defensive: a black->white ramp so a malformed colors field still draws.
        const float fallback[] = { 0.f, 0.f, 0.f, 0.f, 1.f, 1.f, 1.f, 1.f, 1.f, 1.f };
        stops.assign(fallback, fallback + 10);
    }
    const int stopCount = static_cast<int>(stops.size() / 5);
    // Bit Depth, as Noise: "32" writes RGBA32F (undithered).
    const bool float32 = params.StringOr("bitDepth", "8") == "32";

    const std::string texId = ctx.textures->MakeTexture({},
        [&](IRenderer& gpu, auto, int& outW, int& outH) {
            outW = w;
            outH = h;
            return gpu.GenerateGradientTexture(
                w, h, gradientType, angleRad, centerX, centerY, stops.data(), stopCount, nullptr, float32);
        });
    if (texId.empty()) {
        result.outputs.push_back(EmptyOutput("out-image"));
        return result;
    }
    result.outputs.push_back(ImageOutput("out-image", texId, w, h));
    return result;
}

// Apply* filter family (#305 item 3.1, second group)
//
// Every node here is the same JS template (see
// js/src/nodes/filters/<type>/definition.ts): one "in-image" input,
// error output when missing, empty output on cancellation, one gpu
// kernel call, output dims = input dims. GPU-kernel failure mirrors
// the JS fall-through: the CPU section errors for GPU inputs with
// "<Name>: GPU input but GPU path unavailable".
//
// `apply` returns the new texture id (empty = kernel failure); it is told
// whether the input tiles, and `outputTiles` says whether the result does:
// KeepTiles for a pointwise filter, ResolveWrap of its Edges for one that
// reads its neighbours.
static bool KeepTiles(bool inputTiles) { return inputTiles; }

ExecutorResult SingleInputFilter(
    const ExecuteRequest& req, const NativeExecutorContext& ctx,
    const char* displayName,
    const std::function<std::string(TextureRegistry&, const std::string& inputTexId, bool inputTiles)>& apply,
    const std::function<bool(bool inputTiles)>& outputTiles) {
    ExecutorResult result;
    if (!ctx.textures) {
        result.errorMessage = std::string("native ") + displayName + ": no texture registry";
        return result;
    }
    const std::string outPort = "out-image";
    const NodePortOutput* input = FindImageInput(req, "in-image");
    if (!input) {
        result.outputs.push_back(WaitingOutput(outPort, { "in-image" }));
        return result;
    }
    if (ctx.isCancelled && ctx.isCancelled()) {
        result.outputs.push_back(EmptyOutput(outPort));
        return result;
    }
    int w = 0, h = 0;
    InputDims(*input, *ctx.textures, w, h);
    const bool inputTiles = InputTiles(*input);
    const std::string texId = apply(*ctx.textures, input->textureId, inputTiles);
    if (texId.empty()) {
        result.outputs.push_back(ErrorOutput(
            outPort, std::string(displayName) + ": GPU input but GPU path unavailable"));
        return result;
    }
    result.outputs.push_back(ImageOutput(outPort, texId, w, h, outputTiles(inputTiles)));
    return result;
}

ExecutorResult ExecuteInvert(const ExecuteRequest& req, const NativeExecutorContext& ctx) {
    const json::Value params = ParseParams(req.paramsJson);
    // INVERT_CHANNEL_MAP: rgb 0, r 1, g 2, b 3.
    const std::string channels = params.StringOr("channels", "rgb");
    int ch = 0;
    if (channels == "r") ch = 1;
    else if (channels == "g") ch = 2;
    else if (channels == "b") ch = 3;
    return SingleInputFilter(req, ctx, "Invert",
        [ch](TextureRegistry& t, const std::string& in, bool) {
            return t.MakeTexture({in},
                [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.ApplyInvert(tex[0], ch); });
        }, KeepTiles);
}

ExecutorResult ExecuteThreshold(const ExecuteRequest& req, const NativeExecutorContext& ctx) {
    const json::Value params = ParseParams(req.paramsJson);
    const float threshold = static_cast<float>(params.NumberOr("threshold", 0.5));
    const bool smooth = params.BoolOr("smooth", false);
    const float smoothness = smooth
        ? static_cast<float>(params.NumberOr("smoothness", 0.02))
        : 0.0f;
    return SingleInputFilter(req, ctx, "Threshold",
        [threshold, smoothness](TextureRegistry& t, const std::string& in, bool) {
            return t.MakeTexture({in},
                [&](IRenderer& gpu, auto tex, int&, int&) {
                    return gpu.ApplyThreshold(tex[0], threshold, smoothness);
                });
        }, KeepTiles);
}

ExecutorResult ExecuteBlur(const ExecuteRequest& req, const NativeExecutorContext& ctx) {
    const json::Value params = ParseParams(req.paramsJson);
    const float radius = static_cast<float>(params.NumberOr("radius", 5.0));
    // BLUR_QUALITY_MAP: low 0, medium 1, high 2.
    const std::string quality = params.StringOr("quality", "medium");
    int q = 1;
    if (quality == "low") q = 0;
    else if (quality == "high") q = 2;
    // Edges (EDGES_PARAM in js/src/nodes/_edges.ts): Wrap reads round the
    // edge and the output tiles; Auto follows the input.
    const std::string edges = params.StringOr("edges", "auto");
    return SingleInputFilter(req, ctx, "Blur",
        [radius, q, edges](TextureRegistry& t, const std::string& in, bool inputTiles) {
            const bool wrap = ResolveWrap(edges, inputTiles);
            return t.MakeTexture({in},
                [&](IRenderer& gpu, auto tex, int&, int&) { return gpu.ApplyBlur(tex[0], radius, q, wrap); });
        },
        [edges](bool inputTiles) { return ResolveWrap(edges, inputTiles); });
}

ExecutorResult ExecuteSharpen(const ExecuteRequest& req, const NativeExecutorContext& ctx) {
    const json::Value params = ParseParams(req.paramsJson);
    const float amount = static_cast<float>(params.NumberOr("amount", 0.5));
    const float radius = static_cast<float>(params.NumberOr("radius", 1.0));
    // Edges, as Blur's.
    const std::string edges = params.StringOr("edges", "auto");
    return SingleInputFilter(req, ctx, "Sharpen",
        [amount, radius, edges](TextureRegistry& t, const std::string& in, bool inputTiles) {
            const bool wrap = ResolveWrap(edges, inputTiles);
            return t.MakeTexture({in},
                [&](IRenderer& gpu, auto tex, int&, int&) {
                    return gpu.ApplySharpen(tex[0], amount, radius, wrap);
                });
        },
        [edges](bool inputTiles) { return ResolveWrap(edges, inputTiles); });
}

ExecutorResult ExecuteLevels(const ExecuteRequest& req, const NativeExecutorContext& ctx) {
    const json::Value params = ParseParams(req.paramsJson);
    const float inputBlack  = static_cast<float>(params.NumberOr("inputBlack", 0.0));
    const float inputWhite  = static_cast<float>(params.NumberOr("inputWhite", 1.0));
    const float gamma       = static_cast<float>(params.NumberOr("gamma", 1.0));
    const float outputBlack = static_cast<float>(params.NumberOr("outputBlack", 0.0));
    const float outputWhite = static_cast<float>(params.NumberOr("outputWhite", 1.0));
    return SingleInputFilter(req, ctx, "Levels",
        [=](TextureRegistry& t, const std::string& in, bool) {
            return t.MakeTexture({in},
                [&](IRenderer& gpu, auto tex, int&, int&) {
                    return gpu.ApplyLevels(tex[0], inputBlack, inputWhite, gamma, outputBlack, outputWhite);
                });
        }, KeepTiles);
}

// Builtin registration

void RegisterBuiltinNativeExecutors(ExecutorRegistry& registry) {
    registry.Register("blend",     ExecuteBlend);
    registry.Register("invert",    ExecuteInvert);
    registry.Register("threshold", ExecuteThreshold);
    registry.Register("blur",      ExecuteBlur);
    registry.Register("sharpen",   ExecuteSharpen);
    registry.Register("levels",    ExecuteLevels);
    registry.Register("noise",      ExecuteNoise);
    registry.Register("gradient",   ExecuteGradient);
}

} // namespace magerie
