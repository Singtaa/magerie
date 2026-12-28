// The laser's Alt capture: the window as the person sees it (board, panels,
// chrome; no other apps) onto the clipboard as a PNG, nothing written to disk.
// Its size is the largest a paste into Claude Code sends unchanged (measured
// 13 Nov 2026 on Claude Code 2.1.325): it fits an image within 2000 px a side
// (the model's own limit is 2576, capped at 2000 per provider) and within
// 4,784 visual tokens of 28 x 28 px, and shrinks anything larger itself. A
// larger capture would only be scaled down twice. Random text at 8 pt on a
// retina window read without a slip at this size and with slips at 1568.

const MAX_EDGE = 2000
const MAX_TOKENS = 4784
const PATCH = 28

function tokens(w: number, h: number): number {
    return Math.ceil(w / PATCH) * Math.ceil(h / PATCH)
}

/** The longest edge, at most MAX_EDGE, whose picture fits MAX_TOKENS. */
function fitEdge(w: number, h: number): number {
    const long = Math.max(w, h), short = Math.min(w, h)
    let lo = 1, hi = Math.min(long, MAX_EDGE)
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2)
        if (tokens(mid, Math.max(1, Math.round(mid * short / long))) <= MAX_TOKENS) lo = mid
        else hi = mid - 1
    }
    return lo
}

/** True when the picture reached the clipboard. */
export function captureWindowToClipboard(): boolean {
    // pictureRegion clamps the rect to the window: this asks for all of it.
    let shot = magerie.window?.pictureRegion?.(0, 0, 1e5, 1e5, MAX_EDGE) ?? null
    if (!shot) return false
    // A near-square window is over the tokens at 2000: take it again smaller.
    if (tokens(shot.width, shot.height) > MAX_TOKENS) {
        shot = magerie.window?.pictureRegion?.(0, 0, 1e5, 1e5, fitEdge(shot.width, shot.height)) ?? null
        if (!shot) return false
    }
    return magerie.copyImagePNGToClipboard?.(shot.png) ?? false
}
