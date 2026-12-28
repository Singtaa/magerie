// src/core/stroke/QuickShapeReplay.h.

import type { RecognizedShape, StrokePoint, BrushSettings } from "./magerie-stroke"

declare module "./magerie-stroke" {
  interface MagerieStrokeNS {
    /** replayShape (brush/quickshape/replay.ts), byte for byte, with the
     *  "random" rotation mode's angles drawn from a fresh Rng(seed); the
     *  caller passes seed = hashStrokeId(strokeId + ":quickshape"). Each dab
     *  carries the fields replayShape's dabs do. */
    replayQuickShape(
      shape: RecognizedShape,
      points: StrokePoint[],
      settings: BrushSettings,
      seed: number,
    ): Array<{ x: number; y: number; pressure: number; size: number; dabOpacity: number; rotation: number; flow: number }>;
  }
}

export {};
