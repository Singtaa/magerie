// How a brush thumbnail draws. Most are white-on-black masks, drawn as a white
// silhouette over the chip's own ground (luminanceAsAlpha + tint); a brush
// with a non-Plain backdrop (Blender, Glow) is a picture, drawn as it is. The
// renderers mark their pictures; every draw site asks brushThumbnailLook.

/** Picture thumbnails by texture id. Ids are never reused, so a freed
 *  texture's entry is only dead weight: pruned as the set grows. */
const pictureThumbnails = new Set<string>()
const PICTURE_PRUNE_AT = 256

/** A renderer's thumbnail that is a picture, not a mask. */
export function markPictureThumbnail(textureId: string): void {
    if (pictureThumbnails.size >= PICTURE_PRUNE_AT) {
        const gpu = typeof magerie === "undefined" ? undefined : magerie.gpu
        for (const id of pictureThumbnails) if (!gpu?.hasTexture(id)) pictureThumbnails.delete(id)
    }
    pictureThumbnails.add(textureId)
}

/** The Image style for a brush thumbnail. */
export function brushThumbnailLook(textureId: string): { luminanceAsAlpha?: boolean; tintColor?: string } {
    if (pictureThumbnails.has(textureId)) return {}
    // eslint-disable-next-line magerie/no-raw-hex-colors -- luminance-as-alpha brush thumb tints to pure white by design
    return { luminanceAsAlpha: true, tintColor: "#ffffff" }
}
