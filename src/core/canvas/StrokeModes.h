#pragma once

// What each kind of stroke does with its dabs, read off its StrokeOpts: which
// strokes are wet, which dabs read their neighbours (and so stamp one at a
// time and paint in place), and where the Pixel brush's tip applies.
// Header-only and platform-free; Canvas.cpp is the consumer.

#include <cstddef>

#include "canvas/Canvas.h"

namespace magerie {

// Wet path (Brush node Wet Mix, docs/archive/design/wet-mix-design.md): pull or per-stamp
// blur above zero on a painting blend mode. Retouch modes and the eraser
// have their own in-place kernels and never deposit colour.
inline bool IsWetStroke(const StrokeOpts& o) {
    if (o.blendMode == BlendMode::Smudge || o.blendMode == BlendMode::Clone ||
        o.blendMode == BlendMode::Heal || o.blendMode == BlendMode::Erase) {
        return false;
    }
    return o.pull > 0.0f || o.wetMixBlur > 0.0f;
}

// What each brush mode's dab reads (#767 finding 11), declared per mode.
// readsNeighbours: the dab reads pixels AROUND its own, which the previous dab
// may just have written (Smudge drags from the previous dab's position, Clone
// and Heal sample a source offset). Such dabs stamp one dispatch at a time and
// are never queued into a dab batch: the fused batch kernel runs all of a
// pixel's dabs in one thread, which is exact only when each dab reads and
// writes its own pixel (docs/brush-stamp-batch.md). These modes also paint in
// place: their stroke buffer is a COPY of the layer, committed by replace.
// Every BlendMode declares it; a mode added without an entry fails the build.
struct ModeDabAccess {
    BlendMode mode;
    bool      readsNeighbours;
};
inline constexpr ModeDabAccess kModeDabAccess[] = {
    {BlendMode::Normal, false},     {BlendMode::Multiply, false},
    {BlendMode::Screen, false},     {BlendMode::Overlay, false},
    {BlendMode::Add, false},        {BlendMode::Subtract, false},
    {BlendMode::SoftLight, false},  {BlendMode::HardLight, false},
    {BlendMode::ColorDodge, false}, {BlendMode::ColorBurn, false},
    {BlendMode::Darken, false},     {BlendMode::Lighten, false},
    {BlendMode::Difference, false}, {BlendMode::Exclusion, false},
    {BlendMode::Hue, false},        {BlendMode::Saturation, false},
    {BlendMode::Color, false},      {BlendMode::Luminosity, false},
    {BlendMode::VividLight, false}, {BlendMode::LinearLight, false},
    {BlendMode::PinLight, false},   {BlendMode::LinearBurn, false},
    {BlendMode::Erase, false},      {BlendMode::Smudge, true},
    {BlendMode::Clone, true},       {BlendMode::Heal, true},
};
constexpr bool DeclaresEveryModeInOrder() {
    if (sizeof(kModeDabAccess) / sizeof(kModeDabAccess[0]) != kBlendModeCount) return false;
    for (size_t i = 0; i < kBlendModeCount; ++i) {
        if (static_cast<size_t>(kModeDabAccess[i].mode) != i) return false;
    }
    return true;
}
static_assert(DeclaresEveryModeInOrder(),
              "every BlendMode declares readsNeighbours in kModeDabAccess, in enum order");

inline bool ReadsNeighbours(BlendMode m) {
    return kModeDabAccess[static_cast<size_t>(m)].readsNeighbours;
}

// Strokes whose stroke buffer is a COPY of the layer, painted in place and
// committed by replace, as opposed to a transparent buffer composited over the
// snapshot at commit: the modes whose dabs read their neighbours.
inline bool PaintsInPlace(const StrokeOpts& o) {
    return ReadsNeighbours(o.blendMode);
}

// Strokes whose dabs are path-dependent (each reads what the previous one
// wrote around it) and must stamp one at a time: the modes that declare
// readsNeighbours, and the wet path (its pickup buffer). Dab batching, and so
// the fused batch kernel, is skipped for these.
inline bool PathDependent(const StrokeOpts& o) {
    return ReadsNeighbours(o.blendMode) || IsWetStroke(o);
}

// The Pixel brush's tip (StrokeOpts::aliasedShape) where it applies: the
// stamp-and-composite strokes (paint, erase). The path-dependent modes keep
// their own stamps. 0 = the antialiased stamp.
inline int PixelTip(const StrokeOpts& o) {
    return PathDependent(o) ? 0 : o.aliasedShape;
}

}  // namespace magerie
