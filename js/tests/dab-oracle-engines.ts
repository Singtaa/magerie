// #770: the engines the dab-stream oracle runs (dab-oracle.test.tsx).
//
// Each engine is a way of driving today's stroke API: the JS engine (the
// fallback), every native piece at once with today's timing, route B's JS
// reference, and the app's default (every native piece with route B). No
// engine switches one native piece in alone: the app builds only all-native
// or all-JS. The oracle runs every case it holds an engine to
// and compares the stream with that engine's golden tree, byte for byte.
//
// A TREE is owned by the one engine that records it ("js" owns today's
// goldens, "js-routeb" owns route B's). Every other engine on a tree only
// verifies: a native port reproduces the owner's stream, it never writes it.
//
// GREEN is the set of cases an engine is held to: case names, or a family
// ending in "/" ("edge/"), or "all". While a port lands piece by piece, the
// cases outside it still run in a progress test that prints each first
// divergence and fails when one has started to match (move it into the set).
// The set only grows; "all" is the goal of every port.
//
// Each owner edits only their own entry.

import type { GoldenTree } from "./test-helpers"
import { setNativeQuickShapeReplay } from "../src/brush/quickshape"
import { hasNativeStrokeCoordinator, setNativeStrokeCoordinator, setStrokeRouteB, NATIVE_STROKE_ENGINE_DEFAULT, STROKE_ROUTE_B_DEFAULT } from "../src/brush"
import { setNativeDabRouter } from "../src/node-graph/hooks"

/** The stroke path's switches, set as one configuration. The native engine
 *  with route B is the app's default (brush/strokeEngineDefault.ts), so an
 *  engine sets every switch it does not want, rather than assuming the
 *  defaults are today's JS engine. */
interface StrokeEngineConfig { coordinator: boolean; router: boolean; quickshape: boolean; routeB: boolean }

function setStrokeEngine(c: StrokeEngineConfig): void {
    setNativeStrokeCoordinator(c.coordinator)
    setNativeDabRouter(c.router)
    setNativeQuickShapeReplay(c.quickshape)
    setStrokeRouteB(c.routeB)
}

/** Back to the app's defaults: what every engine's disable does. */
export function restoreStrokeEngineDefaults(): void {
    const on = NATIVE_STROKE_ENGINE_DEFAULT
    setStrokeEngine({ coordinator: on, router: on, quickshape: on, routeB: STROKE_ROUTE_B_DEFAULT })
}

const JS_ONLY: StrokeEngineConfig = { coordinator: false, router: false, quickshape: false, routeB: false }

export interface DabOracleEngine {
    /** The name in test titles ("js" keeps the P0 titles unprefixed). */
    name: string
    /** The golden tree the engine is compared with. */
    tree: GoldenTree
    /** Records its tree in a record run (the tree's owner); every other
     *  engine on the tree only verifies. */
    records: boolean
    /** The tick-rate families on an owned tree: "known-red" (today's engine,
     *  each rate commits a different stream, KNOWN_RED_TICK_RATES) or
     *  "identical" (route B: every member equals its 60 Hz member). */
    tickRates?: "known-red" | "identical"
    /** In this build: its native binding or its JS switch exists. */
    available(): boolean
    /** Switch the app's stroke path to the engine before a case mounts,
     *  and back after it. */
    enable(): void
    disable(): void
    /** The cases it is held to. */
    green: "all" | ReadonlyArray<string>
}

export const DAB_ORACLE_ENGINES: ReadonlyArray<DabOracleEngine> = [
    {
        // The JS engine (the native one's fallback, MAGERIE_STROKE_ENGINE=js):
        // the owner of the P0 goldens.
        name: "js",
        tree: "dab-oracle",
        records: true,
        tickRates: "known-red",
        available: () => true,
        enable: () => setStrokeEngine(JS_ONLY),
        disable: restoreStrokeEngineDefaults,
        green: "all",
    },
    {
        // P1 integration: every native piece at once with today's
        // timing (the app's default before route B). The native coordinator
        // hands its dabs to the native router in C++ (no JS per dab;
        // usePainting builds it with the router's handle), and QuickShape's
        // replay is native too.
        name: "native",
        tree: "dab-oracle",
        records: false,
        available: () => hasNativeStrokeCoordinator()
            && typeof magerie.stroke?.createDabRouter === "function"
            && typeof magerie.stroke?.replayQuickShape === "function",
        enable: () => setStrokeEngine({ coordinator: true, router: true, quickshape: true, routeB: false }),
        disable: restoreStrokeEngineDefaults,
        green: "all",
    },
    {
        // P2's reference: route B in the JS coordinator (js/src/brush/routeB/)
        // behind setStrokeRouteB. Owns its tree.
        name: "js-routeb",
        tree: "dab-oracle-routeb",
        records: true,
        tickRates: "identical",
        available: () => typeof setStrokeRouteB === "function",
        enable: () => setStrokeEngine({ ...JS_ONLY, routeB: true }),
        disable: restoreStrokeEngineDefaults,
        green: "all",
    },
    {
        // P2: the app's default. Every native piece at once (the
        // `native` engine's wiring) with route B's timing, held to the JS
        // reference's tree.
        name: "native-all-routeb",
        tree: "dab-oracle-routeb",
        records: false,
        available: () => hasNativeStrokeCoordinator()
            && (magerie.stroke as unknown as { Coordinator?: { routeB?: boolean } } | undefined)?.Coordinator?.routeB === true
            && typeof magerie.stroke?.createDabRouter === "function"
            && typeof magerie.stroke?.replayQuickShape === "function",
        enable: () => setStrokeEngine({ coordinator: true, router: true, quickshape: true, routeB: true }),
        disable: restoreStrokeEngineDefaults,
        green: "all",
    },
]

/** Whether the engine is held to the case. */
export function holds(engine: DabOracleEngine, caseName: string): boolean {
    if (engine.green === "all") return true
    return engine.green.some(g => g === caseName || (g.endsWith("/") && caseName.startsWith(g)))
}
