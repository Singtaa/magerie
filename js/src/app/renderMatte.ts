// A render's matte stream (#1060 P2c, #1066). Both Renders, Image to Video's
// and a fed filter's, check each frame's alpha on the GPU and start the matte
// at the first frame that is not opaque, with white matte frames before it.
// So an opaque picture renders one stream, and transparency anywhere in the
// render keeps it, with no switch to forget.

/** gpu.computeHistogram channel 4: alpha, every pixel counted (#835). */
const ALPHA_CHANNEL = 4

/** False when the histogram can't tell: the frame then counts as cut. */
export function isOpaque(textureId: string): boolean {
    const size = magerie.gpu?.getTextureSize(textureId)
    const bins = size ? magerie.gpu?.computeHistogram(textureId, ALPHA_CHANNEL) : undefined
    return !!size && !!bins && bins[255] === size.width * size.height
}

export interface RenderMatte {
    /** The matte's frame export: "" while every frame so far was opaque. */
    readonly exportId: string
    /** Frame `index` into the colour export (`width` x `height`), split into
     *  the matte once one runs. "" when it went in, else what failed;
     *  `appendFail` names a failed append of the frame itself. */
    append(colorExportId: string, width: number, height: number, index: number, textureId: string, appendFail: string): string
}

/** The matte writes to `path` at the colour stream's size and rate. */
export function renderMatte(path: string, fps: number): RenderMatte {
    let exportId = ""
    return {
        get exportId() { return exportId },
        append(colorExportId, width, height, index, textureId, appendFail) {
            if (!exportId && !isOpaque(textureId)) {
                exportId = magerie.video.createFrameExport(path, width, height, fps)
                if (!exportId) return "the matte writer could not start"
                if (index > 0) {
                    const white = magerie.gpu?.createTextureFromRGBA(new Uint8Array(width * height * 4).fill(255), width, height)
                    const filled = !!white && magerie.video.appendFrameExport(exportId, white, index)
                    if (white) magerie.gpu?.releaseTexture(white)
                    if (!filled) return "the matte writer could not catch up"
                }
            }
            const ok = exportId
                ? magerie.video.appendFrameExportSplit(colorExportId, exportId, textureId)
                : magerie.video.appendFrameExport(colorExportId, textureId)
            return ok ? "" : appendFail
        },
    }
}
