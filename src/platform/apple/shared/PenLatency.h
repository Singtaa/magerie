#pragma once

// Pen-to-screen delay on the Mac, off unless MAGERIE_PEN_LATENCY is set
// (README.md "Pen-to-screen delay"). For each frame built while a button
// is held, from the newest pointer move it shows to the frame's
// presentedTime, split into event to build, build to commit, commit to
// GPU end, GPU end to screen. One [pen-lat] line per second of a gesture
// and one summary line when it ends, first second apart from the rest.
// Measures and changes nothing.

#include "runtime/PenLatencyStats.h"

namespace magerie::penlat {

bool Enabled();

// MetalView, every frame-loop pass after App::Update: the pass's start and
// whether it renders. A pass that does not render keeps its moves for the next.
void Frame(const PointerArrivals& arrivals, double buildStart, bool willRender);

// The clock App::SetPointerArrivalClock stamps arrivals on: nullptr unless
// MAGERIE_PEN_LATENCY is set, so App stamps nothing.
double (*ArrivalClock())();

// MetalRenderer::EndFrame, before the window frame's commit. No-op unless
// Frame armed this frame.
void OnCommit(void* commandBuffer, void* drawable);

// MetalView, after App::Render: drops an armed frame no commit took.
void EndFrame();

}  // namespace magerie::penlat
