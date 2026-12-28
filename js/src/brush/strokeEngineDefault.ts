// Where the four stroke-engine switches start: native (coordinator, dab
// router, QuickShape replay) with route B timing. For a field report without
// a rebuild, MAGERIE_STROKE_ENGINE=js runs the JS engine with route A, and
// MAGERIE_STROKE_ROUTE=a|b sets the timing alone, so native/route-A and
// JS/route-B can be bisected. A native piece missing from the build falls
// back to JS by itself.

import type { StrokeEngineDefaults } from "./types"

export function strokeEngineDefaults(engine: string | undefined, route: string | undefined): StrokeEngineDefaults {
    const native = engine !== "js"
    const routeB = route === "b" ? true : route === "a" ? false : native
    return { native, routeB }
}

function env(name: string): string | undefined {
    return typeof magerie !== "undefined" ? magerie.getenv?.(name) : undefined
}

const DEFAULTS = strokeEngineDefaults(env("MAGERIE_STROKE_ENGINE"), env("MAGERIE_STROKE_ROUTE"))

export const NATIVE_STROKE_ENGINE_DEFAULT: boolean = DEFAULTS.native

/** Route B: births at sample time, the catch-up on a 60 Hz grid. */
export const STROKE_ROUTE_B_DEFAULT: boolean = DEFAULTS.routeB
