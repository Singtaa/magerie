#pragma once

// The native stroke engine's shared types (#770): the world-space dab the
// coordinator produces and the router consumes. Mirrors `Dab` and
// `WetDabTerms` in js/src/brush/types.ts field for field, as doubles, so a
// dab crosses the coordinator / router seam with the bits JS would have
// handed `handleWorldDab`.

namespace magerie::stroke {

// Per-dab wet terms (WetDabTerms): set only when the stroke pulls or blurs.
struct WetDabTerms {
    double pull = 0;        // 0..1 drag strength
    double deposit = 0;     // 0..1 fresh paint: (1 - dilution) x charge load
    double blurRadius = 0;  // soften radius, the units of `size` (0 = off)
};

// One world-space dab (Dab).
struct WorldDab {
    double x = 0;
    double y = 0;
    double pressure = 0;    // raw 0..1
    double size = 0;        // world-space radius after dynamics and envelope
    double dabOpacity = 0;  // 0..1
    double rotation = 0;    // radians
    double roundness = 1;   // 0..1, times the brush roundness (tilt oval)
    double flow = 1;        // 0..1 (JS: optional; the coordinator always sets it)
    double velocity = 0;    // world units / second, smoothed
    double tiltX = 0;
    double tiltY = 0;
    bool   final = true;    // false: a catch-up growth fire; the same dab fires again larger
    bool   hasWet = false;  // `wet` is meaningful (JS: wet !== undefined)
    WetDabTerms wet;
};

}  // namespace magerie::stroke
