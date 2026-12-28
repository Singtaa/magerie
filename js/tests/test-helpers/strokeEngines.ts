// #770 P3b-pre: the stroke engines a coordinator behaviour test runs on.
//
// The native engine ships; the JS StrokeCoordinator ships beside it as the
// MAGERIE_STROKE_ENGINE=js fallback for one release. Every test that drives a
// coordinator runs once per engine (`forEachStrokeEngine`) and builds its
// coordinator with `coordinatorOn`, so the engine that ships is held to every
// behaviour case and the JS one cross-checks it. A case green on one engine
// and red on the other is a finding about the port, never a reason to fork
// the expectation. P3b deletes the JS coordinator with the fallback and drops
// the js row here.

import { describe } from "../framework"
import { createStrokeCoordinator, setNativeStrokeCoordinator, NativeStrokeCoordinator, NATIVE_STROKE_ENGINE_DEFAULT } from "../../src/brush"
import type { DabCallback, StrokeCoordinatorLike } from "../../src/brush"

export type StrokeEngineName = "js" | "native"

export const STROKE_ENGINES: readonly StrokeEngineName[] = ["js", "native"]

/** A coordinator on `engine`, built with `createStrokeCoordinator` (the app's
 *  own factory) and the switch put back to the app's default at once, so
 *  nothing outside the call sees the flip. Throws when the build cannot give
 *  the engine asked for: a native row must never pass on the JS one. */
export function coordinatorOn(engine: StrokeEngineName, onDab: DabCallback, onBeforeRestamp?: () => void, clock?: () => number): StrokeCoordinatorLike {
    setNativeStrokeCoordinator(engine === "native")
    let coordinator: StrokeCoordinatorLike
    try {
        coordinator = createStrokeCoordinator(onDab, onBeforeRestamp, clock)
    } finally {
        setNativeStrokeCoordinator(NATIVE_STROKE_ENGINE_DEFAULT)
    }
    if ((coordinator instanceof NativeStrokeCoordinator) !== (engine === "native")) {
        throw new Error(`coordinatorOn: asked for the ${engine} stroke engine and got the other one`)
    }
    return coordinator
}

/** `describe(name [engine], ...)` once per engine; `fn` builds its
 *  coordinators with `coordinatorOn(engine, ...)`. */
export function forEachStrokeEngine(name: string, fn: (engine: StrokeEngineName) => void): void {
    for (const engine of STROKE_ENGINES) describe(`${name} [${engine}]`, () => fn(engine))
}
