// Params a node writes from the board clock when a bake or an export ends:
// a replay writes them at its own take time, a few ms from the take's, so a
// replay's compare skips them by name. Each entry is a decision: add one only
// with the writer that makes it.

/** Param keys a replay's compare skips, with where they sit: at a node's
 *  params top level (`lastBakeAt`), or inside the named param's object. */
export const VOLATILE_PARAM_KEYS: readonly { key: string; inside?: string }[] = [
    // useFramesToVideo, useTimelapseBake, useVideoRender, useFlipbookBake,
    // useFrameStatesBake, useFrameBake
    { key: "lastBakeAt" },
    // useVideoExport
    { key: "at", inside: "exportResult" },
    // useLottieExport
    { key: "at", inside: "lottieExportResult" },
    // WebpageNode's load (an accepted exception: its render is the take's)
    { key: "at", inside: "render" },
]
