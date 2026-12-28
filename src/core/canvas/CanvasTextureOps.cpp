#include "canvas/CanvasTextureOps.h"

#include "renderer/TextureRegistry.h"

namespace magerie {

std::string CaptureTextureRegion(TextureRegistry& reg, const std::string& srcTexId,
                                 int x, int y, int w, int h) {
    if (w <= 0 || h <= 0) return "";
    std::string out = reg.CreateBlankTexture(w, h, 0.0f, 0.0f, 0.0f, 0.0f);
    if (out.empty()) return "";
    reg.BlitTexture(out, srcTexId, /*dstX*/ 0, /*dstY*/ 0, /*srcX*/ x, /*srcY*/ y, w, h,
                    /*blendMode Normal*/ 0, /*opacity*/ 1.0f);
    return out;
}

void RestoreIntoTexture(TextureRegistry& reg, const std::string& dstTexId,
                        int dstW, int dstH,
                        const std::string& snapshot,
                        int boundsX, int boundsY) {
    int snapW = 0, snapH = 0;
    reg.GetTextureInfo(snapshot, snapW, snapH);
    const bool cropped = snapW > 0 && (snapW != dstW || snapH != dstH);
    if (!cropped) {
        // Full-size restore: clear the whole texture, blit the full snapshot.
        reg.ClearTexture(dstTexId, 0, 0, 0, 0);
        reg.BlitTexture(dstTexId, snapshot, 0, 0, 0, 0, dstW, dstH, /* Normal */ 0, 1.0f);
        return;
    }
    // Cropped region restore: zero the bbox (Erase with an opaque rect: dst =
    // dst*(1-src.a), src.a=1 -> 0), then Normal-blit the snapshot back at its
    // offset. This is an exact replace, so a snapshot with partial/zero alpha
    // overwrites the destination pixels instead of compositing over them.
    std::string eraser = reg.CreateBlankTexture(snapW, snapH, 0.0f, 0.0f, 0.0f, 1.0f);
    if (!eraser.empty()) {
        reg.BlitTexture(dstTexId, eraser, boundsX, boundsY, 0, 0, snapW, snapH, /* Erase */ 6, 1.0f);
        reg.ReleaseTexture(eraser);
    }
    reg.BlitTexture(dstTexId, snapshot, boundsX, boundsY, 0, 0, snapW, snapH, /* Normal */ 0, 1.0f);
}

void RestoreMaskedIntoTexture(TextureRegistry& reg, const std::string& dstTexId,
                              const std::string& patch, const std::string& eraser,
                              int boundsX, int boundsY) {
    int w = 0, h = 0;
    reg.GetTextureInfo(patch, w, h);
    reg.BlitTexture(dstTexId, eraser, boundsX, boundsY, 0, 0, w, h, /* Erase */ 6, 1.0f);
    reg.BlitTexture(dstTexId, patch, boundsX, boundsY, 0, 0, w, h, /* Normal */ 0, 1.0f);
}

} // namespace magerie
