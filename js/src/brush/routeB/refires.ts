import type { GrowingDab, RouteBFire, SettlingDab } from "./types"

/** R(k) of the width catch-up at grid instant `g`: one re-fire of every
 *  unconverged dab in `dabs[from..]` born before `g`, newest first, at age
 *  `g - born`. Size, opacity and the final flag are fixed here, and a dab
 *  whose catch-up window (`ms`) has elapsed is marked converged. The same
 *  arithmetic as the coordinator's per-frame tick. */
export function catchupRefires<R>(
    dabs: Array<GrowingDab<R>>, from: number, g: number, ms: number,
    sizeFrac: (ageMs: number) => number, opacityFrac: (ageMs: number) => number,
): Array<RouteBFire<R>> {
    const out: Array<RouteBFire<R>> = []
    for (let j = dabs.length - 1; j >= from; j--) {
        const item = dabs[j]
        if (item.converged || item.bornMs >= g) continue
        const age = g - item.bornMs
        const final = age >= ms
        out.push({
            record: item.record,
            env: { sizeMul: item.env.sizeMul * sizeFrac(age), opacityMul: item.env.opacityMul * opacityFrac(age) },
            final,
        })
        if (final) item.converged = true
    }
    return out
}

/** R(k) of the post-lift settle at grid instant `g`: every unfinished dab,
 *  newest first, at min(its natural aging fraction, its frozen target); the
 *  target crossing (its last, depositing fire) is fixed here. The same
 *  arithmetic as the coordinator's per-frame settle tick. */
export function settleRefires<R>(
    dabs: Array<SettlingDab<R>>, g: number,
    sizeFrac: (ageMs: number) => number, opacityFrac: (ageMs: number) => number,
): Array<RouteBFire<R>> {
    const out: Array<RouteBFire<R>> = []
    for (let j = dabs.length - 1; j >= 0; j--) {
        const item = dabs[j]
        if (item.done) continue
        const age = g - item.bornMs
        const liveSize = sizeFrac(age)
        const liveOpacity = opacityFrac(age)
        const crossing = liveSize >= item.targetSizeFrac && liveOpacity >= item.targetOpacityFrac
        out.push({
            record: item.record,
            env: {
                sizeMul: item.env.sizeMul * Math.min(liveSize, item.targetSizeFrac),
                opacityMul: item.env.opacityMul * Math.min(liveOpacity, item.targetOpacityFrac),
            },
            final: crossing,
        })
        if (crossing) item.done = true
    }
    return out
}
