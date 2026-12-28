// Random rotations are seeded by the stroke, so every replay of the snapped
// shape (each drag restamp, a recorded take) turns dab k the same way. A
// stroke with no id draws from Math.random and always replays in JS.

import type { BrushSettings, Dab } from ".."
import { Rng, hashStrokeId, NATIVE_STROKE_ENGINE_DEFAULT } from ".."
import type { RecognizedShape, StrokePoint } from "./types"
import { replayShape } from "./replay"
import { registerSuiteGlobal } from "../../utils"

let nativeReplay = NATIVE_STROKE_ENGINE_DEFAULT

export function setNativeQuickShapeReplay(on: boolean): void {
    nativeReplay = on
}

registerSuiteGlobal("native quick-shape replay", {
    capture: () => nativeReplay,
    restore: startup => { nativeReplay = startup },
})

/** A fresh generator per replay, seeded by hashStrokeId(strokeId +
 *  ":quickshape"). */
export function replayShapeForStroke(
    shape: RecognizedShape,
    points: StrokePoint[],
    settings: BrushSettings,
    strokeId: string | undefined,
): Dab[] {
    if (!strokeId) return replayShape(shape, points, settings)
    const seed = hashStrokeId(`${strokeId}:quickshape`)
    const native = nativeReplay ? magerie.stroke?.replayQuickShape : undefined
    if (native) return native(shape, points, settings, seed)
    const rng = new Rng(seed)
    return replayShape(shape, points, settings, { random: () => rng.next() })
}
