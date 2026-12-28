// Every bake's frames at the writer's size (#1060): one rule for Image to
// Video, a fed filter's Render, a Frame's Render, the Flipbook, Timelapse
// and Frames to Video.

import { bakeRaster } from "../video"

export interface BakeFit {
    /** The writer's size. */
    readonly w: number
    readonly h: number
    /** `textureId` at the writer's scale: the texture itself when the bake
     *  does not scale, else a scaled copy the caller releases once appended
     *  (an append reads its frame back at once). "" when the copy failed. */
    fit(textureId: string): string
}

/** The writer for a `width` x `height` picture (`bakeRaster`). */
export function bakeFit(width: number, height: number, padded: boolean): BakeFit {
    const { w, h, scaled } = bakeRaster(width, height, padded)
    return {
        w, h,
        fit(textureId) {
            if (!scaled) return textureId
            const size = magerie.gpu?.getTextureSize(textureId)
            if (!size) return ""
            // Per side, so a frame of the picture's size fills the writer
            // exactly; one of another size (a timelapse state from before a
            // resize) scales by the same factor and the writer crops or pads.
            return magerie.gpu?.resizeTexture(textureId, Math.round(size.width * w / width), Math.round(size.height * h / height)) ?? ""
        },
    }
}
