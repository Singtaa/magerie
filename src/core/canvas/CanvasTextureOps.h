#pragma once

// Shared per-texture pixel recipes for the canvas system (#461 review).
// Both Canvas.cpp (history restore, snapshot cropping) and
// CanvasRecorder.cpp (patch capture + replay) depend on the EXACT same
// operations; keeping one definition prevents the blend-mode magic
// ints (Normal=0, Erase=6) and the partial-alpha replace semantics from
// silently diverging between undo and timelapse replay.

#include <cstdint>
#include <string>

namespace magerie {

class TextureRegistry;

/** Copy a (w×h) region of `srcTexId` at (x,y) into a fresh w×h texture.
 *  A Normal blit over a transparent target is an exact premultiplied
 *  copy. Returns "" on allocation failure. Caller owns the returned
 *  texture's ref. */
std::string CaptureTextureRegion(TextureRegistry& reg, const std::string& srcTexId,
                                 int x, int y, int w, int h);

/** Exact-replace restore of `snapshot` into `dstTexId` (dims dstW×dstH).
 *  Full-size snapshots clear + full-blit; smaller (bbox-cropped)
 *  snapshots zero the bbox with an Erase blit first, then Normal-blit —
 *  so a partial/zero-alpha snapshot OVERWRITES the destination instead
 *  of compositing over it. */
void RestoreIntoTexture(TextureRegistry& reg, const std::string& dstTexId,
                        int dstW, int dstH,
                        const std::string& snapshot,
                        int boundsX, int boundsY);

/** Masked exact replace (a timelapse masked patch): where `eraser` is
 *  opaque the destination takes `patch`'s pixel, partial or zero alpha
 *  included; where it is transparent the destination keeps its own, and
 *  `patch` is transparent there. The cropped restore's two blits with the
 *  eraser given: Erase (dst*(1-eraser.a)), then Normal (patch + dst*(1-patch.a)). */
void RestoreMaskedIntoTexture(TextureRegistry& reg, const std::string& dstTexId,
                              const std::string& patch, const std::string& eraser,
                              int boundsX, int boundsY);

} // namespace magerie
