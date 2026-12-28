import type { BrushSettings, WetDabTerms } from "./types"
import type { Rng } from "./Rng"

export type { WetDabTerms }

/**
 * Wet Mix per-dab maths; each slider has a visible effect on its own.
 *
 *   Dilution   thins the fresh paint each dab lays; 1 lays none.
 *   Charge     paint loaded at pen-down; 1 never runs dry. A dry brush stops
 *              depositing but keeps pulling.
 *   Jitter     per-dab noise on Dilution and Pull.
 *   Pull       how much paint under the previous dab travels into this one.
 *   Blur       per-stamp soften under the footprint, with its own jitter.
 *
 * A WET stroke (pull or blur > 0) hands native three per-dab terms and leaves
 * the dab opacity alone, so full dilution still pulls. A DRY stroke folds
 * `deposit` into the opacity.
 */

/** Rescales the blur radius when a dab changes space, as `size` is. */
export function scaleWetTerms(wet: WetDabTerms | undefined, k: number): WetDabTerms | undefined {
    if (!wet) return undefined
    if (k === 1 || wet.blurRadius === 0) return wet
    return { pull: wet.pull, deposit: wet.deposit, blurRadius: wet.blurRadius * k }
}

export function isWetStroke(s: Pick<BrushSettings, "pull" | "wetMixBlur">): boolean {
    return (s.pull ?? 0) > 0 || (s.wetMixBlur ?? 0) > 0
}

/** Load left after `cumulativeDist` px, 1 full .. 0 dry. Dry after
 *  4 / (1 - charge) diameters: 4 at charge 0, 40 at 0.9, never at 1. */
export function chargeLoad(charge: number, size: number, cumulativeDist: number): number {
    const c = Math.max(0, Math.min(1, charge))
    if (c >= 0.999) return 1
    const diameter = Math.max(1, size * 2)
    const fadeLength = diameter * 4 / (1 - c)
    return Math.max(0, 1 - cumulativeDist / fadeLength)
}

/** Draws rng only when a jitter is set, so brushes without one keep their
 *  rng sequence and recorded strokes. */
export function resolveWetMix(
    s: BrushSettings,
    cumulativeDist: number,
    rng: Rng,
): WetDabTerms {
    const dilution = s.dilution ?? 0
    const charge = s.charge ?? 1
    const jitter = s.wetnessJitter ?? 0
    const pull = s.pull ?? 0
    const blur = s.wetMixBlur ?? 0
    const blurJitter = s.wetMixBlurJitter ?? 0

    let effectiveDilution = dilution
    let effectivePull = pull
    if (jitter > 0) {
        // Half strength, so max jitter never blanks a dab or doubles a drag.
        const noise = (rng.next() * 2 - 1) * jitter * 0.5
        effectiveDilution = Math.max(0, Math.min(1, dilution + noise))
        if (pull > 0) effectivePull = Math.max(0, Math.min(1, pull + noise))
    }
    const deposit = (1 - effectiveDilution) * chargeLoad(charge, s.size, cumulativeDist)

    let blurRadius = 0
    if (blur > 0) {
        // Half the dab radius at full blur; jitter scales it 0..1x.
        let amount = blur
        if (blurJitter > 0) amount *= 1 - rng.next() * blurJitter
        blurRadius = Math.max(0, amount * s.size * 0.5)
    }

    return { pull: effectivePull, deposit, blurRadius }
}

/** Dry stroke: deposit as an opacity multiplier. Identity, with no rng draw,
 *  at default dilution, charge and jitter. `cumulativeDist` is px. */
export function applyWetMix(
    dabOpacity: number,
    s: BrushSettings,
    cumulativeDist: number,
    rng: Rng,
): number {
    const dilution = s.dilution ?? 0
    const charge = s.charge ?? 1
    const jitter = s.wetnessJitter ?? 0
    if (dilution === 0 && charge >= 0.999 && jitter === 0) {
        return dabOpacity
    }
    return dabOpacity * resolveWetMix(s, cumulativeDist, rng).deposit
}
