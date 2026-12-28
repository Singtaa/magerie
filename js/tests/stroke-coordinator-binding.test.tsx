// #770 P1: the native stroke coordinator's binding (magerie.stroke.Coordinator,
// StrokeCoordinatorBindings.cpp) and its facade (NativeStrokeCoordinator).
//
// Each scenario drives the JS StrokeCoordinator and the native one with the
// same calls and compares what came out bit for bit: every dab's keys in
// order, each value's type and its float64 bits (-0 and NaN included), the
// getters after every call, and how often each callback ran (onDab,
// onBeforeRestamp, the clock, generateStrokeId). A difference in an argument,
// an optional, a key or the seed shows here as the first diverging dab, with
// the scenario named. The dab-stream oracle (dab-oracle.test.tsx) then holds
// the whole app path to the goldens.

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { StrokeCoordinator, NativeStrokeCoordinator, hasNativeStrokeCoordinator, setStrokeIdSource, setStrokeRouteB, STROKE_ROUTE_B_DEFAULT } from "../src/brush"
import type { BrushSettings, Dab, DeviceClass, StrokeCoordinatorLike } from "../src/brush"
import type { DabRouterHandle, DabRouterHooks, DabRouterNode } from "../src/magerie-stroke-router"
import { isGPUAvailable } from "../src/pipeline"

// Helpers

const f64 = new DataView(new ArrayBuffer(8))

/** A value as type + exact bits: two values print the same only when they
 *  are the same JS value (Object.is), NaN payloads aside. */
function bits(v: unknown): string {
    if (typeof v === "number") {
        f64.setFloat64(0, v)
        return `n:${f64.getUint32(0).toString(16)}.${f64.getUint32(4).toString(16)}`
    }
    if (v === undefined) return "u"
    if (typeof v === "boolean") return `b:${v}`
    if (v !== null && typeof v === "object") {
        const o = v as Record<string, unknown>
        return `{${Object.keys(o).map(k => `${k}=${bits(o[k])}`).join(",")}}`
    }
    return `${typeof v}:${String(v)}`
}

function dabKey(d: Dab): string {
    const o = d as unknown as Record<string, unknown>
    return Object.keys(o).map(k => `${k}=${bits(o[k])}`).join(" ")
}

interface Run {
    events: string[]
    restamps: number
    clockCalls: number
    idCalls: number
}

type Engine = "js" | "native"
type Script = (c: StrokeCoordinatorLike, clock: { t: number }, log: (s: string) => void) => void

/** Run `script` against one engine: every dab, every getter read and every
 *  callback count goes into the transcript. */
function run(engine: Engine, script: Script, opts: { clock?: boolean } = {}): Run {
    const r: Run = { events: [], restamps: 0, clockCalls: 0, idCalls: 0 }
    const clock = { t: 5000 }
    const clockFn = opts.clock === false ? undefined : () => { r.clockCalls++; return clock.t }
    const onDab = (d: Dab) => { r.events.push(`dab ${dabKey(d)}`) }
    const onRestamp = () => { r.restamps++; r.events.push("restamp") }
    let n = 0
    setStrokeIdSource(() => { r.idCalls++; n++; return `stroke-${n}` })
    try {
        const c: StrokeCoordinatorLike = engine === "js"
            ? new StrokeCoordinator(onDab, onRestamp, clockFn)
            : new NativeStrokeCoordinator(onDab, onRestamp, clockFn)
        const log = (label: string) => {
            r.events.push(`${label}: active=${c.isActive} settling=${c.isSettling} device=${c.deviceClass} buffer=${c.catchupBufferLength}`)
        }
        script(c, clock, log)
        log("end")
    } finally {
        setStrokeIdSource(null)
    }
    return r
}

/** Both engines, compared; returns the JS run for liveness checks. */
function same(script: Script, opts: { clock?: boolean } = {}): Run {
    const js = run("js", script, opts)
    const native = run("native", script, opts)
    const n = Math.min(js.events.length, native.events.length)
    for (let i = 0; i < n; i++) {
        if (js.events[i] !== native.events[i]) {
            throw new Error(`first divergence at event ${i}:\n  js:     ${js.events[i]}\n  native: ${native.events[i]}`)
        }
    }
    expect(native.events.length).toBe(js.events.length)
    expect(native.restamps).toBe(js.restamps)
    expect(native.clockCalls).toBe(js.clockCalls)
    expect(native.idCalls).toBe(js.idCalls)
    return js
}

const BASE: BrushSettings = {
    size: 12,
    color: { r: 1, g: 0, b: 0 },
    opacity: 1,
    spacing: 0.15,
    blendMode: "normal",
}

/** A wiggly path: x, y, pressure, tiltX, tiltY per sample. */
function path(count: number, x0: number, y0: number): Array<[number, number, number, number, number]> {
    const out: Array<[number, number, number, number, number]> = []
    for (let i = 0; i < count; i++) {
        const a = i * 0.37
        out.push([x0 + i * 7.3 + Math.sin(a) * 4.1, y0 + i * 2.9 + Math.cos(a * 1.3) * 5.7, 0.2 + 0.7 * Math.abs(Math.sin(a * 0.7)), Math.sin(a) * 0.3, Math.cos(a) * 0.2])
    }
    return out
}

// Tests

describeIf(hasNativeStrokeCoordinator(), "native stroke coordinator binding (#770)", () => {
    // The scenarios pin the binding under today's timing (route A); the route
    // B tests below switch it on themselves. Route B is the app's default, so
    // each test starts from off and hands the default back.
    beforeEach(() => {
        setStrokeRouteB(false)
    })
    afterEach(() => {
        setStrokeIdSource(null)
        setStrokeRouteB(STROKE_ROUTE_B_DEFAULT)
    })

    describe("dab marshaling", () => {
        test("replay-timed pen stroke: twelve keys in JS order, every value bit for bit", () => {
            const settings: BrushSettings = { ...BASE, smoothing: 0.4, jitterLateral: 0.2, rotationRandomized: 0.5, rotationMode: "random" }
            const js = same((c, _clock, log) => {
                const p = path(30, 40, 60)
                c.beginStroke(p[0][0], p[0][1], p[0][2], settings, "replay-a", 0.5, p[0][3], p[0][4], "pen")
                log("begin")
                for (let i = 1; i < p.length; i++) {
                    c.strokeTo(p[i][0], p[i][1], p[i][2], 0.5 + i * 0.008, p[i][3], p[i][4], 0.5 + i * 0.008)
                    log(`to ${i}`)
                }
                c.endStroke()
            })
            const first = js.events.find(e => e.startsWith("dab "))
            expect(first !== undefined).toBe(true)
            const keys = (first as string).slice(4).split(" ").map(kv => kv.split("=")[0])
            expect(keys).toEqual(["x", "y", "pressure", "size", "dabOpacity", "rotation", "flow", "velocity", "tiltX", "tiltY", "final", "wet"])
            expect(js.events.filter(e => e.startsWith("dab ")).length).toBeGreaterThan(30)
        })

        test("a dry stroke's wet key is present and undefined; a wet stroke's is an object", () => {
            const dry = same((c) => {
                c.beginStroke(10, 10, 0.5, BASE, "dry", 0)
                c.strokeTo(80, 30, 0.6, 0.02)
                c.endStroke()
            })
            expect(dry.events.some(e => e.startsWith("dab ") && e.endsWith(" wet=u"))).toBe(true)
            const wetSettings: BrushSettings = { ...BASE, pull: 0.6, dilution: 0.3, charge: 0.8, wetMixBlur: 0.4 }
            const wet = same((c) => {
                c.beginStroke(10, 10, 0.5, wetSettings, "wet", 0)
                c.strokeTo(80, 30, 0.6, 0.02)
                c.strokeTo(140, 70, 0.7, 0.04)
                c.endStroke()
            })
            expect(wet.events.some(e => e.startsWith("dab ") && e.includes(" wet={pull=n:"))).toBe(true)
        })

        test("negative zero and the optional arguments' undefined pass through", () => {
            same((c, clock, log) => {
                c.beginStroke(-0, -0, 0.5, BASE, "zeros", undefined, -0, 0)
                log("begin")
                clock.t += 8
                c.strokeTo(-0, 30, 0.5, undefined, undefined, undefined, undefined)
                clock.t += 8
                c.strokeTo(20, -0, 0.5, undefined, -0)
                clock.t += 8
                c.strokeTo(40, 40, 0.5)
                c.endStroke()
            })
        })
    })

    describe("callbacks", () => {
        test("onBeforeRestamp fires once at lift for a taper-end brush (catch-up off)", () => {
            const settings: BrushSettings = { ...BASE, taperEndLength: 0.4, taperSize: 0.8, taperStartLength: 0.2 }
            const js = same((c, clock) => {
                const p = path(25, 0, 0)
                c.beginStroke(p[0][0], p[0][1], p[0][2], settings, "taper", 0)
                for (let i = 1; i < p.length; i++) { clock.t += 8; c.strokeTo(p[i][0], p[i][1], p[i][2], i * 0.008) }
                c.endStroke()
            })
            expect(js.restamps).toBe(1)
        })

        test("live stroke on the stroke clock: catch-up ticks, settle, finish", () => {
            const settings: BrushSettings = { ...BASE, taperEndLength: 0.3, taperSize: 0.9, taperStartLength: 0.3, taperOpacity: 0.4 }
            const js = same((c, clock, log) => {
                c.setCatchupEnabled(true)
                c.setSettleEnabled(true)
                const p = path(40, 200, 100)
                c.beginStroke(p[0][0], p[0][1], p[0][2], settings, "live", undefined, p[0][3], p[0][4], "pen")
                for (let i = 1; i < p.length; i++) {
                    clock.t += 7
                    c.strokeTo(p[i][0], p[i][1], p[i][2], undefined, p[i][3], p[i][4], clock.t / 1000)
                    if (i % 3 === 0) { c.tickCatchup(clock.t); log(`tick ${i}`) }
                }
                clock.t += 5
                c.endStroke()
                log("lift")
                let guard = 0
                while (c.isSettling && guard++ < 6) { clock.t += 16; c.settleTick(clock.t); log("settle") }
                c.finishSettle()
            })
            expect(js.clockCalls).toBeGreaterThan(0)
            expect(js.events.some(e => e.startsWith("lift:") && e.includes("settling=true"))).toBe(true)
        })

        test("mouse strokes, the default clock path and the id source", () => {
            const js = same((c, _clock, log) => {
                for (const dc of ["mouse", "touch", "pen"] as DeviceClass[]) {
                    c.beginStroke(5, 5, 0.5, BASE, undefined, 0, 0, 0, dc)
                    log(`begin ${dc}`)
                    c.beginStroke(9, 9, 0.5, BASE)  // in flight: ignored, draws no id
                    c.strokeTo(60, 20, 0.5, 0.016)
                    c.strokeTo(120, 40, 0.5, 0.032)
                    c.endStroke()
                }
                c.beginStroke(5, 5, 0.5, BASE, "named", 0)
                c.endStroke()
            }, { clock: false })
            expect(js.idCalls).toBe(3)
        })

        test("a mouse on a height-grain brush: opacity and flow at the mouse grain pressure (#861)", () => {
            const settings: BrushSettings = {
                ...BASE,
                grainApply: "height",
                pressureCurve: [{ x: 0, y: 0 }, { x: 0.4, y: 0.6 }, { x: 1, y: 1 }],
                dynamics: {
                    size: { min: 0.2, max: 1, curve: 1 },
                    opacity: { min: 0.15, max: 1, curve: 1.6 },
                    flow: { min: 0.5, max: 1, curve: 1.2 },
                },
            }
            same((c, _clock, log) => {
                for (const dc of ["mouse", "pen"] as DeviceClass[]) {
                    c.beginStroke(5, 5, 1, settings, `grain-${dc}`, 0, 0, 0, dc)
                    log(`begin ${dc}`)
                    c.strokeTo(60, 20, 1, 0.016)
                    c.strokeTo(120, 40, 0.8, 0.032)
                    c.endStroke()
                }
            })
        })

        test("a throw in onDab propagates out of the native call", () => {
            const c = new NativeStrokeCoordinator(() => { throw new Error("dab-boom") })
            expect(() => c.beginStroke(1, 1, 0.5, BASE, "t", 0)).toThrow("dab-boom")
        })

        test("re-entering a dab-emitting method from onDab is refused; the flag setters are allowed", () => {
            let c: NativeStrokeCoordinator | null = null
            let setters = 0
            c = new NativeStrokeCoordinator(() => {
                c?.setCatchupEnabled(false)
                c?.setSettleEnabled(false)
                setters++
                c?.strokeTo(50, 50, 0.5, 0.01)
            })
            expect(() => c?.beginStroke(1, 1, 0.5, BASE, "r", 0)).toThrow("strokeTo: called from inside one of its own callbacks")
            expect(setters).toBe(1)
        })

        test("suppressEndTaper from onDab is refused (it emits under route B)", () => {
            let c: NativeStrokeCoordinator | null = null
            let calls = 0
            c = new NativeStrokeCoordinator(() => {
                calls++
                c?.suppressEndTaper()
            })
            expect(() => c?.beginStroke(1, 1, 0.5, BASE, "s", 0)).toThrow("suppressEndTaper: called from inside one of its own callbacks")
            expect(calls).toBe(1)
            // Outside a callback it is an ordinary call.
            const free = new NativeStrokeCoordinator(() => {})
            free.beginStroke(1, 1, 0.5, BASE, "s2", 0)
            free.suppressEndTaper()
            free.endStroke()
            expect(free.isActive).toBe(false)
        })
    })

    describe("route B (#770 P2)", () => {
        test("beginStroke passes isStrokeRouteB() as its 10th argument, read after the in-flight early return", () => {
            const Coordinator = magerie.stroke?.Coordinator
            if (!Coordinator) throw new Error("no native coordinator")
            const proto = Coordinator.prototype as { beginStroke: (...args: unknown[]) => void }
            const original = proto.beginStroke
            const seen: unknown[] = []
            proto.beginStroke = function (this: unknown, ...args: unknown[]) {
                seen.push(args[9])
                // The native call itself, with route B off so it runs here.
                return original.apply(this, [...args.slice(0, 9), false])
            }
            try {
                for (const on of [false, true]) {
                    setStrokeRouteB(on)
                    const c = new NativeStrokeCoordinator(() => {})
                    c.beginStroke(1, 1, 0.5, BASE, `rb-${on}`, 0)
                    c.beginStroke(2, 2, 0.5, BASE, "in-flight")  // early return: never reaches native
                    c.endStroke()
                }
            } finally {
                proto.beginStroke = original
                setStrokeRouteB(false)
            }
            expect(seen).toEqual([false, true])
        })

        test("route B on: the native stream equals JS route B's, bit for bit, and differs from route B off", () => {
            expect(magerie.stroke?.Coordinator.routeB).toBe(true)
            // Route B engages on a live stroke (no explicit time) with the
            // catch-up active: a tapered brush on the stroke clock.
            const settings: BrushSettings = { ...BASE, taperEndLength: 0.4, taperSize: 0.9, taperStartLength: 0.2 }
            const script: Script = (c, clock, log) => {
                c.setCatchupEnabled(true)
                c.setSettleEnabled(true)
                const p = path(40, 30, 30)
                c.beginStroke(p[0][0], p[0][1], p[0][2], settings, "routeb", undefined, p[0][3], p[0][4])
                for (let i = 1; i < p.length; i++) {
                    clock.t += 7
                    c.strokeTo(p[i][0], p[i][1], p[i][2], undefined, p[i][3], p[i][4], clock.t / 1000)
                    if (i % 2 === 0) c.tickCatchup(clock.t)
                }
                clock.t += 3
                c.endStroke()
                log("lift")
                let guard = 0
                while (c.isSettling && guard++ < 20) { clock.t += 16; c.settleTick(clock.t) }
                c.finishSettle()
            }
            const off = same(script)
            setStrokeRouteB(true)
            const on = same(script)
            setStrokeRouteB(false)
            expect(on.events.filter(e => e.startsWith("dab ")).length).toBeGreaterThan(40)
            expect(on.events.join("\n") === off.events.join("\n")).toBe(false)
        })
    })

    describe("lifetime", () => {
        test("1000 coordinators whose callbacks hold their facade are all collected", () => {
            const Coordinator = magerie.stroke?.Coordinator
            if (!Coordinator) throw new Error("no native coordinator")
            magerie.runGC()
            const base = Coordinator.liveCount()
            let dabs = 0
            // The loop runs in its own function: QuickJS leaves a block's last
            // `const` in the frame's slot until the function returns
            // (close_lexical_var dups it into the closures and keeps the
            // slot), so an inline loop keeps the last coordinator alive past
            // runGC below.
            const makeAll = (): number => {
                for (let i = 0; i < 1000; i++) {
                    const holder: { c?: NativeStrokeCoordinator } = {}
                    holder.c = new NativeStrokeCoordinator(() => { dabs++; void holder.c }, () => { void holder.c }, () => 1000)
                    if (i % 50 === 0) {
                        holder.c.beginStroke(0, 0, 0.5, BASE, `s${i}`, 0)
                        holder.c.strokeTo(30, 0, 0.5, 0.01)
                        holder.c.endStroke()
                    }
                }
                return Coordinator.liveCount()
            }
            expect(makeAll()).toBeGreaterThanOrEqual(base + 1)
            magerie.runGC()
            expect(dabs).toBeGreaterThan(20)
            expect(Coordinator.liveCount()).toBe(base)
        })
    })
})

// The router path (#770 P1.4): new Coordinator(routerHandle, ...)

const hasRouter = () => typeof magerie.stroke?.createDabRouter === "function"

/** Five image nodes in a row along y = 0; a stroke from x = 10 to 480 crosses
 *  every one, so each node's first hit asks the plan hook once. */
const WALK: DabRouterNode[] = [0, 1, 2, 3, 4].map(i => ({
    id: `N${i}`, brush: false, x: i * 100, y: -50, w: 80, h: 100, rotation: 0, previewPad: 0, headerOffset: 0,
}))

interface RouterProbe {
    router: DabRouterHandle
    plans: string[]
    /** plan() throws for this walk index while set. */
    throwAt: number | null
}

/** A router over WALK whose plan hook records the dab it is asked about and
 *  skips the node (null), so no canvas is touched. */
function probeRouter(): RouterProbe {
    const probe = { plans: [] as string[], throwAt: null as number | null } as RouterProbe
    const hooks: DabRouterHooks = {
        plan: (walkIndex, d) => {
            if (probe.throwAt === walkIndex) throw new Error(`plan hook threw at ${walkIndex}`)
            probe.plans.push(`plan ${walkIndex} ${dabKey(d)}`)
            return null
        },
        stampImage: () => { throw new Error("stampImage: every node is skipped") },
        stampBrush: () => { throw new Error("stampBrush: no brush node") },
    }
    const router = magerie.stroke?.createDabRouter(hooks)
    if (!router) throw new Error("createDabRouter returned null")
    router.setContext(WALK, true, false, 0)
    probe.router = router
    return probe
}

/** The JS coordinator feeding the router through its JS entry point: the
 *  reference the native coordinator's direct Route must equal. */
function jsIntoRouter(router: DabRouterHandle, clock: () => number): StrokeCoordinator {
    return new StrokeCoordinator((d: Dab) => {
        const w = d.wet
        if (w) router.dab(d.x, d.y, d.pressure, d.size, d.dabOpacity, d.rotation, d.flow ?? 1, d.velocity ?? 0, d.tiltX ?? 0, d.tiltY ?? 0, d.final !== false, w.pull, w.deposit, w.blurRadius)
        else router.dab(d.x, d.y, d.pressure, d.size, d.dabOpacity, d.rotation, d.flow ?? 1, d.velocity ?? 0, d.tiltX ?? 0, d.tiltY ?? 0, d.final !== false)
    }, undefined, clock)
}

function strokeAcross(c: StrokeCoordinatorLike, settings: BrushSettings, id: string): void {
    c.beginStroke(10, 3, 0.5, settings, id, 0)
    for (let i = 1; i <= 48; i++) c.strokeTo(10 + i * 10, 3 + Math.sin(i * 0.4) * 6, 0.3 + 0.5 * Math.abs(Math.sin(i * 0.2)), i * 0.008)
    c.endStroke()
}

function getters(c: StrokeCoordinatorLike): string {
    return `active=${c.isActive} settling=${c.isSettling} device=${c.deviceClass} buffer=${c.catchupBufferLength}`
}

describeIf(hasNativeStrokeCoordinator() && hasRouter() && isGPUAvailable(), "native stroke coordinator binding (#770): the router path", () => {
    test("routes every dab natively: the router sees what it sees from the JS coordinator, bit for bit", () => {
        for (const settings of [BASE, { ...BASE, pull: 0.6, dilution: 0.3, charge: 0.8, wetMixBlur: 0.4 } as BrushSettings]) {
            const js = probeRouter()
            strokeAcross(jsIntoRouter(js.router, () => 0), settings, "route-1")
            const native = probeRouter()
            strokeAcross(new NativeStrokeCoordinator(native.router, undefined, () => 0), settings, "route-1")
            expect(js.plans.length).toBe(WALK.length)
            expect(native.plans).toEqual(js.plans)
            expect(native.router.stats().join(",")).toBe(js.router.stats().join(","))
        }
    })

    test("a hook throw propagates out of the native call, leaves the JS coordinator's state, and clears by the next stroke", () => {
        const run = (engine: Engine) => {
            const p = probeRouter()
            p.throwAt = 2
            const c: StrokeCoordinatorLike = engine === "js" ? jsIntoRouter(p.router, () => 0) : new NativeStrokeCoordinator(p.router, undefined, () => 0)
            let error = "none"
            try {
                strokeAcross(c, BASE, "abort")
            } catch (e) {
                error = (e as Error).message
            }
            return { p, c, error, state: getters(c) }
        }
        const js = run("js")
        const native = run("native")
        expect(js.error).toBe("plan hook threw at 2")
        expect(native.error).toBe(js.error)
        expect(native.p.plans).toEqual(js.p.plans)
        expect(native.state).toBe(js.state)

        // A call that routes no dab returns normally on the aborted
        // coordinator: no stale abort turns into an exception.
        const c = native.c
        c.tickCatchup(100)
        expect(c.settleTick(100)).toBe(false)
        c.finishSettle()

        // A new coordinator on the same handle routes the next stroke: the
        // router's abort clears at the next Route (DabRouter::Route).
        native.p.throwAt = null
        native.p.plans.length = 0
        native.p.router.resetStroke()
        const next = new NativeStrokeCoordinator(native.p.router, undefined, () => 0)
        next.tickCatchup(100)  // before its first dab: still a normal return
        strokeAcross(next, BASE, "after-abort")
        expect(native.p.plans.length).toBe(WALK.length)
    })

    test("syncContext runs first in every entry that can emit, and only with a router", () => {
        const p = probeRouter()
        const order: string[] = []
        let syncs = 0
        const sync = () => { syncs++; order.push("sync") }
        const c = new NativeStrokeCoordinator(p.router, undefined, () => 0, sync)
        const hooked = p.plans.length
        c.beginStroke(10, 3, 0.5, BASE, "sync", 0)
        expect(syncs).toBe(1)
        c.beginStroke(10, 3, 0.5, BASE, "in-flight")  // returns before the native call
        expect(syncs).toBe(1)
        c.strokeTo(200, 3, 0.5, 0.05)
        c.tickCatchup(10)
        c.suppressEndTaper()
        c.endStroke()
        c.settleTick(20)
        c.finishSettle()
        expect(syncs).toBe(7)
        expect(order[0]).toBe("sync")
        expect(p.plans.length).toBeGreaterThan(hooked)
        // With a JS onDab there is no router context to push.
        let jsSyncs = 0
        const plain = new NativeStrokeCoordinator(() => {}, undefined, () => 0, () => { jsSyncs++ })
        plain.beginStroke(1, 1, 0.5, BASE, "plain", 0)
        plain.endStroke()
        expect(jsSyncs).toBe(0)
    })

    test("the coordinator keeps its router handle alive; both are collected together", () => {
        const Coordinator = magerie.stroke?.Coordinator
        if (!Coordinator) throw new Error("no native coordinator")
        magerie.runGC()
        const base = Coordinator.liveCount()
        let plans = 0
        // The handle is reachable only through the coordinator once make returns.
        const make = () => {
            const router = magerie.stroke?.createDabRouter({ plan: () => { plans++; return null }, stampImage: () => null, stampBrush: () => null })
            if (!router) throw new Error("createDabRouter returned null")
            router.setContext(WALK, true, false, 0)
            return new NativeStrokeCoordinator(router, undefined, () => 0)
        }
        const use = () => {
            const c = make()
            magerie.runGC()
            strokeAcross(c, BASE, "alive")
            return Coordinator.liveCount()
        }
        expect(use()).toBe(base + 1)
        expect(plans).toBe(WALK.length)
        magerie.runGC()
        expect(Coordinator.liveCount()).toBe(base)
    })
})
