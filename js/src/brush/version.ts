import { takeToken } from "../determinism"

/** FNV-1a 32-bit: stroke id -> Rng seed. Stable across platforms. */
export function hashStrokeId(id: string): number {
    let h = 0x811c9dc5
    for (let i = 0; i < id.length; i++) {
        h ^= id.charCodeAt(i)
        h = Math.imul(h, 0x01000193)
    }
    return h >>> 0
}

let strokeIdSource: (() => string) | null = null

/**
 * Replace (null = restore) the stroke-id source. The id seeds every random
 * draw a stroke makes. Live painting wants a fresh one per stroke; a recorded
 * take must re-roll the same numbers each run, or a grainy tip covers a
 * different pixel set every take. A deterministic driver installs a counter.
 */
export function setStrokeIdSource(fn: (() => string) | null): void {
    strokeIdSource = fn
}

/** Only needs to be unique; hashStrokeId makes it deterministic. A take
 *  (record or replay) names its strokes in order, so its brushes roll the
 *  same numbers on every run. */
export function generateStrokeId(): string {
    if (strokeIdSource) return strokeIdSource()
    const take = takeToken("stroke", 10)
    if (take) return `take-${take}`
    const t = Date.now().toString(36)
    const r = Math.random().toString(36).slice(2, 10)
    return `${t}-${r}`
}
