/** Route B's public shapes (#770). The schedule is generic over what a fire
 *  carries; the coordinator's fire is its dab record plus the envelope fixed
 *  at birth or at the grid evaluation. */

/** What a frame may run: every key up to `limit`, inclusive or strict. */
export interface RouteBHorizon {
    limit: number
    inclusive: boolean
}

/** R(k)'s evaluator: the re-fires of grid instant `g` (index `k`), newest dab
 *  first, their envelopes and final flags fixed at `g`. */
export type RefireEvaluator<P> = (k: number, g: number) => P[]

/** A dab's size and opacity multipliers. */
export interface DabEnvelope {
    sizeMul: number
    opacityMul: number
}

/** One route B fire: a dab record with its envelope and final flag, fixed at
 *  its birth or at the grid evaluation that re-fires it. */
export interface RouteBFire<R> {
    record: R
    env: DabEnvelope
    final: boolean
}

/** A dab the width catch-up is growing (the coordinator's catch-up buffer). */
export interface GrowingDab<R> {
    record: R
    env: DabEnvelope
    bornMs: number
    converged: boolean
}

/** A dab the post-lift settle is growing toward its frozen target. */
export interface SettlingDab<R> {
    record: R
    env: DabEnvelope
    bornMs: number
    targetSizeFrac: number
    targetOpacityFrac: number
    done: boolean
}
