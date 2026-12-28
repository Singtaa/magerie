// What a Frame member is called wherever it shows: Contents, the Inspector,
// the keyframe lanes, the Lottie export.

import type { VectorPath, FrameImageElement, TextObject } from "../../graph-model"

/** Each member's label by id: its name, else Path N, Image N, a text's
 *  first line (cut at `max`) or Text N. N counts within each list. */
export function frameMemberLabels(paths: readonly VectorPath[], images: readonly FrameImageElement[], texts: readonly TextObject[], max = 24): Map<string, string> {
    const m = new Map<string, string>()
    paths.forEach((p, i) => m.set(p.id, p.name || `Path ${i + 1}`))
    images.forEach((el, i) => m.set(el.id, el.name || `Image ${i + 1}`))
    // By content: "Heading" beats "Text 2".
    texts.forEach((t, i) => {
        if (t.name) { m.set(t.id, t.name); return }
        const first = (t.text ?? "").split("\n")[0].trim()
        m.set(t.id, first.length > 0 ? (first.length > max ? `${first.slice(0, max)}...` : first) : `Text ${i + 1}`)
    })
    return m
}
