// src/core/stroke/StrokeCoordinator.h. Callers go through the facade (js/src/brush/nativeStrokeCoordinator.ts),
// which applies JS's own defaults before calling in: the stroke id hashed to
// the Rng seed, the clock defaulted to Date.now, beginStroke's tilt and
// device class defaults.

import type { BrushSettings, DabCallback, DeviceClass } from "./magerie-stroke"

/** One native coordinator: StrokeCoordinator.ts's public surface, with the
 *  stroke id replaced by its seed. */
export interface MagerieStrokeCoordinator {
  /** `seed` = hashStrokeId(strokeId), a uint32. `time` (seconds) undefined =
   *  the stroke clock. `routeB` = isStrokeRouteB(). */
  beginStroke(
    x: number, y: number, pressure: number, settings: BrushSettings, seed: number,
    time: number | undefined, tiltX: number, tiltY: number, deviceClass: DeviceClass, routeB: boolean,
  ): void;
  strokeTo(
    x: number, y: number, pressure: number, time?: number, tiltX?: number, tiltY?: number, sampleTime?: number,
  ): void;
  endStroke(): void;
  tickCatchup(nowMs: number): void;
  settleTick(nowMs: number): boolean;
  finishSettle(): void;
  /** Emits under route B: a callback calling it is refused like the other
   *  emitting methods. */
  suppressEndTaper(): void;
  /** Flag setters: the only methods a callback may call on its own
   *  coordinator. The others throw a TypeError when re-entered. */
  setCatchupEnabled(enabled: boolean): void;
  setSettleEnabled(enabled: boolean): void;
  readonly isActive: boolean;
  readonly isSettling: boolean;
  readonly deviceClass: DeviceClass;
  readonly catchupBufferLength: number;
}

/** Where the coordinator's dabs go: a JS callback (one object per dab, keys
 *  in JS's order: x, y, pressure, size, dabOpacity, rotation, roundness, flow, velocity,
 *  tiltX, tiltY, final, wet) or a native dab router handle
 *  (magerie.stroke.createDabRouter), which keeps the dab native. */
export type MagerieStrokeDabSink = DabCallback | object;

export interface MagerieStrokeCoordinatorClass {
  /** `onBeforeRestamp` and `clock` are used when they are functions; with no
   *  clock the native wall clock runs (the facade always passes one). */
  new (sink: MagerieStrokeDabSink, onBeforeRestamp: (() => void) | undefined, clock: (() => number) | undefined): MagerieStrokeCoordinator;
  /** Tests: native coordinators the GC has not finalized yet. */
  liveCount(): number;
  /** This build's coordinator has route B. */
  readonly routeB: boolean;
}

declare module "./magerie-stroke" {
  interface MagerieStrokeNS {
    Coordinator: MagerieStrokeCoordinatorClass;
  }
}
