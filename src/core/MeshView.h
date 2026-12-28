#pragma once

// What IRenderer::RenderMeshView draws (docs/design/3d-mesh.md, 7.1): GPU-
// ready triangles and lines in plain arrays, and how to view them. The mesh
// module (core/mesh) builds a MeshDrawList; the renderer knows triangles and
// lines only and never includes the mesh module.
//
// Both backends implement the same spec (Metal: MetalRenderer+Mesh.mm,
// D3D11: D2DRenderer+Mesh.cpp), single-sample, so a readPixel test pins both:
//
// - Surfaces: depth-tested (Depth32Float / D32_FLOAT), back faces culled,
//   shaded by the camera-fixed studio light below, premultiplied into a
//   transparent background.
// - Lines (the overlay): one screen-space quad per edge with BUTT ends at its
//   two vertices and analytic coverage across its width, depth-tested against
//   the surface with a small bias towards the camera; then a disc of the
//   line's width at every line end (the round join: no line runs past its
//   vertex), seen or hidden whole by its centre's depth, as vertex points are.
// - X-ray (`xray`): a depth pre-pass, the surfaces' nearest layer at the caller's
//   surfaceColor alpha, then depth back at far: every line and join shows.
// - Supersampling: drawn at `supersample` x the output size, box-filtered
//   down (2 at 1x and in the board preview, 1 on Retina in the editor).
// Shading, per pixel, with n the view-space unit normal (+z towards the
// camera) and L = normalize(-0.45, 0.6, 0.66):
//   k = ambient 0.38 + diffuse 0.62 * max(dot(n, L), 0) + rim 0.10 * (1 - n.z)^2
//   rgb = surface.rgb * k (clamped to 1), the selected tint mixed in at
//   `selectedFaceMix` (ink 1) or the hover tint at `hoverFaceMix` (ink 2).

// surface.rgb is the albedo's texel over surfaceColor when there is one.

#include <cstdint>
#include <string>
#include <vector>

namespace magerie::json { class Value; }

namespace magerie {

struct MeshDrawRange {
    uint32_t first = 0;
    uint32_t count = 0;
    uint32_t slot = 0;
};

struct MeshDrawList {
    // Surface corners: 8 floats each, px py pz nx ny nz ink(0..2) weight
    // (the Weights view's, MeshViewSpec::weightRamp; 0 elsewhere).
    std::vector<float> surface;
    // The corners' UVs, 2 floats each beside `surface` (u right, v up), or
    // empty: only a draw with `MeshViewSpec::albedo` reads them.
    std::vector<float> uvs;
    // The corners' painted colours, 4 floats each beside `surface` (linear
    // RGBA, straight alpha, 0..1; glTF's COLOR_0), or empty: read under
    // MeshViewSpec::vertexColors, only when every corner has one.
    std::vector<float> colors;
    // Triangle corner indices into `surface`, three per triangle.
    std::vector<uint32_t> triangles;
    // The triangles by material slot (docs/design/3d-material-slots.md
    // section 3): each a run of `triangles`, `first` and `count` in indices,
    // drawn with MeshViewSpec::slots[slot]. Empty: every triangle on slot 0.
    std::vector<MeshDrawRange> ranges;
    // Overlay lines: 8 floats each, x0 y0 z0 x1 y1 z1 ink opacity(0..1).
    std::vector<float> lines;
    // Ground lines (the editor's grid), as `lines`, drawn before the
    // surfaces with no depth test or write: a backdrop the mesh covers
    // wherever it is, below the ground too. Drawn when `drawLines` is.
    std::vector<float> ground;
    // Round joins: 4 floats each, x y z ink; one per vertex that ends any
    // line, and one per vertex point, drawn after the lines in list order.
    std::vector<float> joins;
};

// Inks (the 3D editor's palette): every surface corner, line and join names
// one ink by number in its "ink" slot. Ink 0 is `lineColor` at `lineWidth`,
// ink 1 `selectedColor` at `lineWidth` (so the board preview, which only
// knows those two, draws as before); inks 2 and up take their colour and
// width from `inks` and `inkWidths`. A join's disc has its ink's width, so
// a vertex point is a join of a wider ink, over a wider dark ring: light in
// a dark ring, it reads on the backdrop and on a face alike. A line's last float is its
// opacity, multiplied into its ink's alpha (the grid fades out with it).
enum MeshInk : uint8_t {
    kInkEdge = 0,           // lineColor, lineWidth
    kInkSelected = 1,       // selectedColor, lineWidth
    kInkHover = 2,
    kInkGrid = 3,
    kInkGridMajor = 4,
    kInkAxisX = 5,
    kInkAxisZ = 6,
    kInkVertex = 7,         // vertex points (joins)
    kInkVertexSelected = 8,
    kInkVertexHover = 9,
    kInkSilhouette = 10,    // a selected object's outline
    kInkVertexRing = 11,    // under every vertex point
    kMeshInkCount = 12,
};

// A material slot as the renderer draws it (docs/design/3d-material-slots.md
// section 3). Per pixel: cover = picture alpha (1 with none) * color.a;
// base = (picture over the plain surface, else the plain surface).rgb *
// color.rgb. The plain surface is surfaceColor, a stand-in grey, unless the
// slot is `coloured` (somebody gave it a colour): then it is white, so
// `color` is the whole colour, as glTF and a scene draw it.
// Opaque draws at surfaceColor.a; alphaTest drops a pixel whose cover is
// under `cutoff`, else as opaque; alphaBlend draws at surfaceColor.a * cover,
// and additive adds rgb * that alpha, writing no alpha. Opaque and alphaTest
// ranges draw first, depth written; then alphaBlend, then additive, depth
// tested and not written. twoSided culls nothing (a back face is shaded with
// its normal turned to the camera); unlit skips the shading, not the tints.
// ownColor: a scene's file material, drawn as glTF does: the plain surface
// under it is white always; and base is the picture's own colour
// (un-premultiplied) times color wherever its alpha is over 0, never mixed
// over the plain surface (an opaque slot ignores the alpha, as glTF says;
// white only where it is 0 and no colour is left).
// glow: light the surface gives off by itself under the Lit view, linear,
// times glowMap by the same UVs when there is one: added to the shaded colour
// as light (decoded, summed, encoded). An additive slot adds its glow as the
// linear number, close to that sum over a colour already encoded behind it.
// Painted colours (MeshDrawList::colors) multiply base in linear light
// (decoded, multiplied, encoded) and cover by their alpha, as glTF's COLOR_0
// does; a slot with no picture is then white, not surfaceColor's stand-in
// grey, under them. A list without them draws as if there were none.
enum class MeshSlotMode : uint8_t { Opaque = 0, AlphaTest = 1, AlphaBlend = 2, Additive = 3 };
constexpr int kMeshMaxSlots = 32;   // mesh::kMaxSlots (MeshDraw.cpp holds them equal)

struct MeshSlotSpec {
    void* albedo = nullptr;    // a renderer texture, premultiplied; slot 0's falls back to MeshViewSpec::albedo
    float color[4] = {1, 1, 1, 1};
    MeshSlotMode mode = MeshSlotMode::Opaque;
    float cutoff = 0.5f;
    bool twoSided = false;
    bool unlit = false;
    bool ownColor = false;
    bool coloured = false;
    float glow[3] = {0, 0, 0};
    void* glowMap = nullptr;   // a renderer texture, premultiplied
};

// How a view lights the surface (MeshViewSpec::shading): the light the
// editor draws with; the colour as stored (the picture as a game draws it
// unlit); its luma (Rec. 709) in grey, to read light and shadow alone;
// Slots, each material slot a flat colour of its own in the editor's light
// (mesh::ApplySlotsLook turns the spec into a Lit one, so no renderer
// reads kMeshShadingSlots); Weights, each corner's weight on the selected
// joints through MeshViewSpec::weightRamp, in the editor's light.
enum MeshShading : int {
    kMeshShadingLit = 0,
    kMeshShadingUnlit = 1,
    kMeshShadingValue = 2,
    kMeshShadingSlots = 3,
    kMeshShadingWeights = 4,
};

// A scene's light (docs/design/3d-scene-model.md, 7, L1), in place of the
// editor's light under the Lit view: a sun (towards it, in world space;
// its colour already times its strength) over the light from the sky above
// and the ground below, by how far a surface faces up. Colours are encoded,
// as the shading's base is. With `sky`, the clear is a sky behind
// everything: zenith overhead, horizon level, below under it, by the view's
// direction. Off (the default): the editor's light and `background`.
// `lightFirst` clamps the light before the albedo takes it, per channel,
// albedo * saturate(k), as a fixed-function game light does (a Mesh node's
// light presets, docs/design/mesh-light.md); else min(albedo * k, 1).
// A point or spot light (L2), world space: its colour already times its
// strength, falling off smoothly to nothing at `reach` metres. A spot shines
// along `direction`, full inside cosInner and none past cosOuter; a point
// light has cosOuter -2. Lit under the scene's light and the editor's alike.
struct MeshPointLight {
    float position[3] = {0, 0, 0};
    float reach = 5;
    float color[3] = {1, 1, 1};
    float direction[3] = {0, 0, -1};
    float cosInner = -2;
    float cosOuter = -2;
};
constexpr int kMeshMaxLights = 8;

struct MeshSceneLight {
    bool on = false;
    float sunDirection[3] = {0, 1, 0};
    float sunColor[3] = {1, 1, 1};
    float skyLight[3] = {0.3f, 0.3f, 0.3f};
    float groundLight[3] = {0.15f, 0.15f, 0.15f};
    bool lightFirst = false;
    bool sky = false;
    float skyZenith[3] = {0.25f, 0.45f, 0.8f};
    float skyHorizon[3] = {0.7f, 0.8f, 0.9f};
    float skyBelow[3] = {0.3f, 0.3f, 0.28f};
    // Up to kMeshMaxLights point and spot lights, the strongest first.
    int lightCount = 0;
    MeshPointLight lights[kMeshMaxLights];
};

// A glow sprite (a scene's effects, docs/design/3d-scene-model.md, S4): a
// round sprite facing the camera, `size` metres across, at `center` (world);
// with a `stretch` (world metres, centred on it) an ellipse that long along
// it on screen, `size` across (a streak). With r the distance from the
// middle (0..1 of the half-size), h its hardness:
//   t = smoothstep(h * coreRadius, coreRadius, r)
//   colour = mix(core, edge, t); its alpha times mix((1 - r^2)^2, 1, h)
// (hardness 0: the colour runs from `core` at the middle to `edge` at
// coreRadius and fades to nothing at the rim; towards 1, a disc held to
// coreRadius with a crisp rim). With a picture (`texture` 0: the built-in
// tileable noise, MeshSpriteNoise.h, its whole tile from `window` on, so
// each sprite shows its own part of it; 1 to 8: MeshViewSpec::spriteTextures[k - 1];
// kMeshSpriteFlame: the built-in flame sheet, MeshSpriteFlame.h; -1: none),
// turned `angle` radians about the middle, its brightness (Rec. 601 luma of the premultiplied texel) times the
// alpha above is the sprite's shape: the picture shapes, the colours
// colour. Erosion e (0..1) eats that shape from its faint end: alpha times
// smoothstep(e, e + 0.15, shape), so as e rises the edge tears along the
// picture. A picture that is a sheet (MeshViewSpec::spriteSheets, the
// flame sheet) plays its frames once over the sprite's `age` (0 at birth,
// 1 at death), crossfading from each frame to the next; a whole picture is
// a sheet of one. Straight alpha. Additive adds its light (writing no alpha); else
// it is drawn over. Depth-tested against the surfaces, it writes no depth,
// and it is drawn after them in the order given, into the pass's glow
// target (16F), which the resolve lays over the surfaces with a shoulder
// that keeps hue rather than a clamp. 24 floats.
struct MeshSprite {
    float center[3] = {0, 0, 0};
    float size = 0;
    float core[4] = {1, 1, 1, 1};
    float edge[4] = {1, 1, 1, 0};
    float coreRadius = 0.3f;
    float additive = 1;
    float hardness = 0;
    float texture = -1;
    float stretch[3] = {0, 0, 0};
    float erosion = 0;
    float window[2] = {0, 0};
    float angle = 0;
    float age = 0;
};
static_assert(sizeof(MeshSprite) == 24 * sizeof(float), "MeshSprite is 24 floats");
// The pictures a pass's sprites may name (MeshViewSpec::spriteTextures).
constexpr int kMeshMaxSpriteTextures = 8;
// MeshSprite::texture for the built-in flame sheet.
constexpr int kMeshSpriteFlame = kMeshMaxSpriteTextures + 1;
// A sprite picture's frames: a grid `columns` x `rows`, row-major from the
// top left, `frames` of its cells used. {1, 1, 1}: a whole picture.
struct MeshSpriteSheet {
    float columns = 1;
    float rows = 1;
    float frames = 1;
    float pad = 0;
};
static_assert(sizeof(MeshSpriteSheet) == 4 * sizeof(float), "MeshSpriteSheet is one float4");
// A sprite picture as a scene names it: a texture id (resolved into
// MeshViewSpec::spriteTextures) and its frames when it is a sheet.
struct MeshSpritePicture {
    std::string texture;
    MeshSpriteSheet sheet;
    bool operator==(const MeshSpritePicture& o) const {
        return texture == o.texture && sheet.columns == o.sheet.columns && sheet.rows == o.sheet.rows && sheet.frames == o.sheet.frames;
    }
    bool operator!=(const MeshSpritePicture& o) const { return !(*this == o); }
};

// MeshSceneLight as the shaders read it, the last 12 registers of each
// renderer's mesh uniforms: directions in view space (the shading's normals
// are there), sunDirection.w 1 when on, sunColor.w 1 for lightFirst,
// skyBelow.w 1 for the sky pass, and
// the inverse view-projection the sky unprojects by. Filled by
// FillMeshLightBlock (MeshViewLight.cpp).
struct MeshLightBlock {
    float sunDirection[4];
    float sunColor[4];
    float skyLight[4];
    float groundLight[4];
    float up[4];
    float skyZenith[4];
    float skyHorizon[4];
    float skyBelow[4];
    float inverseViewProjection[16];
    // The point and spot lights in view space: position and reach; colour
    // and cosInner; direction and cosOuter. lightInfo.x is the count.
    float lightInfo[4];
    float lightPosition[kMeshMaxLights][4];
    float lightColor[kMeshMaxLights][4];
    float lightSpot[kMeshMaxLights][4];
};
static_assert(sizeof(MeshLightBlock) == 16 * (13 + 3 * kMeshMaxLights), "MeshLightBlock is 37 float4 registers");
struct MeshViewSpec;
void FillMeshLightBlock(const MeshViewSpec& spec, MeshLightBlock& out);

// A MeshLight (magerie-mesh.d.ts, { sunDirection, sunColor, ambient,
// lightFirst? }) as a scene light, on (MeshViewLight.cpp); false with why.
bool MeshSceneLightFromJson(const json::Value& v, MeshSceneLight& out, std::string& error);

// "lit", "unlit", "value", "slots", "weights" (the JS MeshShading); anything else Lit.
inline int MeshShadingFromWord(const std::string& word) {
    return word == "unlit" ? kMeshShadingUnlit : word == "value" ? kMeshShadingValue : word == "slots" ? kMeshShadingSlots
         : word == "weights" ? kMeshShadingWeights : kMeshShadingLit;
}

// The Weights view's ramp: up to kMeshWeightRampStops stops, each rgb then
// the weight it sits at, ascending; a weight between two stops blends them.
// A table so the look can change without a shader edit. The default is
// Blender's order (cyan, green, yellow, red at full) rising out of a dark
// neutral at zero, not Blender's vivid blue. Zero is lit
// like the rest, so it sits above the backdrop: the body's form reads, dim
// against the ramp (#1d1f22 to #33353a on screen).
constexpr int kMeshWeightRampStops = 8;
constexpr float kMeshWeightRampDefault[][4] = {
    {0.27f, 0.28f, 0.31f, 0.0f},    // no weight: dim neutral grey
    {0.05f, 0.62f, 0.85f, 0.25f},   // cyan
    {0.20f, 0.78f, 0.25f, 0.5f},    // green
    {0.96f, 0.86f, 0.12f, 0.75f},   // yellow
    {0.92f, 0.16f, 0.12f, 1.0f},    // red, the whole weight
};

struct MeshViewSpec {
    int width = 0;            // output pixels
    int height = 0;
    int supersample = 2;      // 1 or 2
    // Column-major 4x4 (glTF's order): world -> view (camera looks down -z),
    // and view -> clip with depth 0..1 (Metal's and D3D's convention).
    float view[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    float projection[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
    // Straight-alpha colours, 0..1.
    float background[4] = {0, 0, 0, 0};
    float surfaceColor[4] = {0.72f, 0.72f, 0.72f, 1};
    // The surface's picture (a renderer texture, premultiplied RGBA), drawn
    // in place of surfaceColor's rgb wherever it is opaque, when the list
    // has `uvs`: sampled at (u, 1 - v), bilinear, repeating past 0..1, and
    // used as stored (the shading works on encoded colour, as it does for
    // surfaceColor). Null: the plain surface. Both passes draw it (Metal's
    // meshSurfaceTex pipeline, D3D11's meshSurfaceTexVS / PS).
    void* albedo = nullptr;
    // The slots the list's ranges draw with; 0 (the default): one plain
    // slot, `albedo` its picture, as before slots.
    MeshSlotSpec slots[kMeshMaxSlots];
    int slotCount = 0;
    // The surfaces' painted colours (MeshDrawList::colors) drawn. Never under
    // Weights, whose ramp is the colour.
    bool vertexColors = true;
    float selectedColor[4] = {0.753f, 0.533f, 0.125f, 1};   // nodeSelected #c08820
    float selectedFaceMix = 0.35f;
    float hoverFaceMix = 0.18f;
    float lineColor[4] = {0.10f, 0.10f, 0.10f, 0.55f};
    bool drawLines = false;
    bool xray = false;        // surfaces write no depth: hidden lines and joins show
    bool ortho = false;       // `projection` is orthographic: the line bias moves depth only
    float lineWidth = 1.5f;   // output pixels; supersampled with the rest
    // Lines ride this far towards the camera, in view-space units per unit of
    // distance (so a far edge needs no bigger bias than a near one).
    float lineDepthBias = 0.002f;
    // Inks 2 and up (0 and 1 are lineColor and selectedColor above): straight
    // alpha, and widths in output pixels. The editor's palette is the default.
    float inks[kMeshInkCount][4] = {
        {0, 0, 0, 0}, {0, 0, 0, 0},
        {1.0f, 0.86f, 0.55f, 0.9f},      // hover: a pale gold
        {1, 1, 1, 0.07f},                // grid
        {1, 1, 1, 0.14f},                // grid, every fifth line
        {0.89f, 0.32f, 0.32f, 0.85f},    // X axis, red
        {0.32f, 0.52f, 0.92f, 0.85f},    // Z axis, blue
        {0.92f, 0.92f, 0.92f, 1},        // vertex
        {1.0f, 0.62f, 0.16f, 1},         // selected vertex
        {1.0f, 0.86f, 0.55f, 1},         // hovered vertex
        {0.95f, 0.62f, 0.13f, 1},        // silhouette
        {0.06f, 0.06f, 0.07f, 0.95f},    // vertex ring
    };
    float inkWidths[kMeshInkCount] = {0, 0, 2.0f, 1.0f, 1.0f, 1.5f, 1.5f, 5.0f, 6.0f, 6.0f, 2.0f, 8.0f};
    // MeshShading. Unlit and Value keep the selection and hover tints.
    int shading = kMeshShadingLit;
    // Weights (kMeshShadingWeights): the ramp, and how many stops it uses.
    // A corner's weight is its surface pad (the corner's eighth float).
    float weightRamp[kMeshWeightRampStops][4] = {};
    int weightRampStops = 0;
    // The albedo sampled nearest, not bilinear: a texel a square, as a
    // low-resolution game picture is drawn.
    bool pixels = false;
    MeshSceneLight light;
    // Glow sprites over the surfaces (MeshSprite); not owned. One draw for
    // them all, every picture bound.
    const MeshSprite* sprites = nullptr;
    uint32_t spriteCount = 0;
    // The sprites' pictures (MeshSprite::texture k names [k - 1]): renderer
    // textures, premultiplied, not owned. A null one draws as no picture.
    // Each one's frames, when it is a sheet.
    void* spriteTextures[kMeshMaxSpriteTextures] = {};
    MeshSpriteSheet spriteSheets[kMeshMaxSpriteTextures];
};

// The ramp a pass draws Weights with: the spec's stops, or the default when
// it gives none. Fills `out` and returns the stop count.
inline int MeshWeightRampOf(const MeshViewSpec& spec, float out[kMeshWeightRampStops][4]) {
    const bool own = spec.weightRampStops > 0;
    const int n = own ? (spec.weightRampStops < kMeshWeightRampStops ? spec.weightRampStops : kMeshWeightRampStops)
                      : static_cast<int>(sizeof(kMeshWeightRampDefault) / sizeof(kMeshWeightRampDefault[0]));
    for (int i = 0; i < n; ++i)
        for (int k = 0; k < 4; ++k) out[i][k] = own ? spec.weightRamp[i][k] : kMeshWeightRampDefault[i][k];
    return n;
}

// A scene's surfaces (docs/design/3d-scene-node.md, 7.2): a source's
// corners and triangles go up to the GPU once (IRenderer::CreateMeshSurface,
// from a MeshDrawList's surface, triangles, uvs and colors) and are drawn any number
// of times, at any number of places, with no CPU work a triangle.
//
// An instance is a model matrix, 12 floats: its three columns, then the
// translation (column-major 3 x 4, the affine part of glTF's 4 x 4). A
// corner is drawn at model * position; its normal by the matrix's cofactor
// (the inverse transpose up to a scale, which the shading's normalize
// removes), negated when the matrix mirrors, so a non-uniform scale shades
// right. For the identity, both are bit-exact: a mesh drawn as a scene of
// one gives RenderMeshView's pixels.
constexpr int kMeshInstanceFloats = 12;

struct MeshSurfaceDraw {
    void* surface = nullptr;        // from CreateMeshSurface
    // instanceCount x kMeshInstanceFloats; null: one identity instance.
    const float* instances = nullptr;
    uint32_t instanceCount = 1;
    // The picture on this source (premultiplied RGBA, the spec's albedo
    // rule), when the surface was made with uvs. Null: the plain surface.
    void* albedo = nullptr;
    // Its material slots, drawn by the ranges the surface was made with
    // (MeshViewSpec::slots' rule, `albedo` slot 0's fallback picture). None:
    // one plain slot.
    const MeshSlotSpec* slots = nullptr;
    int slotCount = 0;
};

} // namespace magerie
