// Record Mode determinism (docs/design/record-mode.md section 3): a replay
// rebuilds the board from the take's input in a window whose process did
// other things first. Everything the board mints for its document while a
// take records or replays (ids inside params, stroke seeds, a drop's scatter,
// a grainy stroke's offset) must come from the take, not from what the
// process minted before. Each case runs a "recording" after some unrelated
// history and a "replay" in a fresh state, and wants the same result.

import { describe, describeIf, test, expect, afterEach } from "./framework"
import { beginTake, endTake, newTakeSalt, takeRandom, forkTake, liveReach, isLiveNodeType, jobTurn, atJobTurn, setJobTurnSink, setJobTurnSource } from "../src/determinism"
import { generateGuid, generateNodeId, generateConnectionId, setIdSources } from "../src/graph-model"
import { generateStrokeId } from "../src/brush"
import { generateLayerId, generateFrameId } from "../src/nodes"
import { generateClipId } from "../src/video"
import { generateAssetId } from "../src/assets"
import { computeScatterOffsets, loadSubgraphInternalGraph } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"
import { brushSettingsToCanvasStrokeOpts, resolveGrainTextureForNative } from "../src/canvas"

/** What one edit of each kind mints: the ids a document would hold. */
function mintEach(): string[] {
    return [
        generateGuid(), generateStrokeId(), generateLayerId(), generateFrameId(),
        generateClipId(), generateAssetId("importedImage", "png"), generateGuid(), generateStrokeId(),
    ]
}

/** The process minting what a session does before Record is pressed. */
function history(n: number): void {
    for (let i = 0; i < n; i++) {
        mintEach()
        generateNodeId()
        generateConnectionId()
    }
}

describe("Record Mode determinism: what a take mints", () => {
    afterEach(() => {
        endTake()
        setIdSources(null, null)
    })

    test("a replay mints the ids its take minted, whatever the process minted before", () => {
        const salt = newTakeSalt()
        history(7)
        beginTake(salt)
        const recorded = mintEach()
        endTake()

        beginTake(salt)
        const replayed = mintEach()
        expect(replayed).toEqual(recorded)
        // The formats the asset and canvas parsers split on are kept.
        expect(recorded[2].startsWith("layer-")).toBe(true)
        expect(recorded[3].startsWith("frame-")).toBe(true)
        expect(recorded[5]).toMatch(/^import-[0-9a-z]{8}\.png$/)
        expect(recorded[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    })

    test("two takes on one board mint different ids, and none repeats within a take", () => {
        beginTake(newTakeSalt())
        const first = [...mintEach(), ...mintEach()]
        endTake()
        beginTake(newTakeSalt())
        const second = mintEach()
        expect(new Set(first).size).toBe(first.length)
        expect(second.filter((id) => first.includes(id))).toEqual([])
    })

    test("a replay's node and wire ids come from the take's rows and shift no other id", () => {
        const salt = newTakeSalt()
        beginTake(salt)
        // Recording: node and wire ids are minted live.
        const recordedNodes = [generateNodeId(), generateNodeId()]
        generateConnectionId()
        const recorded = mintEach()
        endTake()

        beginTake(salt)
        // Replay: the take hands out its node ids (record/replay.ts).
        const queue = [...recordedNodes]
        setIdSources(() => queue.shift(), () => undefined)
        expect([generateNodeId(), generateNodeId()]).toEqual(recordedNodes)
        expect(mintEach()).toEqual(recorded)
    })

    test("a Subgraph's interior wires take no id off a replay's queue, and keep theirs on every load", () => {
        // The child graph's sync loads the interior on every push.
        const sg = {
            id: "sg", type: "subgraph", x: 0, y: 0,
            subgraph: {
                nodes: [{ id: "n", type: "noise" }, { id: "i", type: "invert" }, { id: "b", type: "blur" }],
                connections: [
                    { fromNodeId: "n", fromPortId: "output", toNodeId: "i", toPortId: "input" },
                    { fromNodeId: "i", fromPortId: "output", toNodeId: "b", toPortId: "input" },
                ],
                layout: { n: { x: 0, y: 0 }, i: { x: 200, y: 0 }, b: { x: 400, y: 0 } },
            },
        } as unknown as GraphNode
        const queue = ["take-wire-1"]
        setIdSources(() => undefined, () => queue.shift())
        const first = loadSubgraphInternalGraph(sg).connections.map((c) => c.id)
        const second = loadSubgraphInternalGraph(sg).connections.map((c) => c.id)
        expect(first.length).toBe(2)
        expect(new Set(first).size).toBe(2)
        expect(second).toEqual(first)
        // The take's next wire still gets the take's id.
        expect(generateConnectionId()).toBe("take-wire-1")
    })

    test("a multi-file drop scatters its nodes the same way on replay", () => {
        const salt = newTakeSalt()
        // As useGraphFileDrop calls it inside a take.
        const scatter = () => computeScatterOffsets(5, 240, 0.1, takeRandom("dropScatter") ?? Math.random)
        scatter()
        beginTake(salt)
        scatter()
        const recorded = scatter()
        endTake()
        beginTake(salt)
        scatter()
        expect(scatter()).toEqual(recorded)
    })

    test("work on a fork mints the same ids wherever an edit lands among its turns", () => {
        const salt = newTakeSalt()
        const run = (editAt: number) => {
            beginTake(salt)
            const fork = forkTake("drop")
            const work: string[] = [], edit: string[] = []
            for (let i = 0; i < 3; i++) {
                if (i === editAt) edit.push(generateNodeId(), generateGuid())
                work.push(fork(() => generateNodeId()), fork(() => generateGuid()))
            }
            if (editAt >= 3) edit.push(generateNodeId(), generateGuid())
            endTake()
            return { work, edit }
        }
        const after = run(3)
        expect(run(0)).toEqual(after)
        expect(run(1)).toEqual(after)
        // The fork's ids are not the take's own.
        expect(after.work.some(id => after.edit.includes(id))).toBe(false)
    })

    test("a fork outlives no take: once its take ends, its work mints at random", () => {
        const salt = newTakeSalt()
        beginTake(salt)
        const fork = forkTake("drop")
        const inTake = fork(() => generateGuid())
        endTake()
        beginTake(salt)
        const late = forkTake("drop")
        endTake()
        expect(late(() => generateGuid())).not.toBe(inTake)
        expect(fork(() => generateGuid())).not.toBe(inTake)
    })
})

describeIf(typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu, "Record Mode determinism: a grainy stroke", () => {
    const W = 96
    const H = 64

    function paperGrain(): string {
        const id = resolveGrainTextureForNative("assets/brush-grains/paper.png")
        if (!id) throw new Error("paper.png did not resolve")
        return id
    }

    const opts = (grainTextureId: string) => ({
        ...brushSettingsToCanvasStrokeOpts({
            size: 80, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal",
            grainApply: "multiply", grainMode: "moving", grainDepth: 1, grainScale: 0.25, grade: 0,
        }),
        hardness: 1, grainTextureId, grainScale: 1,
    })

    /** One dab's layer, as RGBA, on a canvas that painted `before` strokes
     *  first (another layer): a window that painted before Record, or a
     *  replay's canvas fresh from the file. */
    function strokeAfter(before: number, grainSeed: number, grainTextureId: string): Uint8Array {
        const handle = magerie.canvas!.create(W, H)!
        const scratch = handle.addLayer()
        for (let i = 0; i < before; i++) {
            handle.beginStroke(scratch, opts(grainTextureId))
            handle.dab(20 + i, 20, 10, 1, 0)
            handle.commitStroke()
        }
        const layer = handle.addLayer()
        const tex = handle.layerTextureId(layer)
        handle.beginStroke(layer, { ...opts(grainTextureId), grainSeed })
        handle.dab(W / 2, H / 2, 40, 1, 0)
        handle.commitStroke()
        const out = magerie.gpu!.readbackTexture(tex)!.data
        handle.release()
        return out
    }

    function alphaSpread(rgba: Uint8Array): number {
        const a: number[] = []
        for (let y = H / 2 - 10; y < H / 2 + 10; y++) for (let x = W / 2 - 10; x < W / 2 + 10; x++) a.push(rgba[(y * W + x) * 4 + 3])
        const m = a.reduce((s, v) => s + v, 0) / a.length
        return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length) / 255
    }

    /** "" when the three dabs agree; else how many bytes differ and the first
     *  one, with each canvas's value: which canvas is off says whether it is
     *  the earlier strokes or the process's state (#1131, Windows). */
    function grainDiff(recorded: Uint8Array, replayed: Uint8Array, again: Uint8Array): string {
        let differ = 0
        let first = -1
        for (let i = 0; i < recorded.length; i++) {
            if (recorded[i] !== replayed[i] || replayed[i] !== again[i]) {
                differ++
                if (first < 0) first = i
            }
        }
        if (differ === 0) return ""
        const px = first >> 2
        return `${differ} byte(s) differ; the first at (${px % W}, ${Math.floor(px / W)}) ${"rgba"[first & 3]}: ` +
            `painted before ${recorded[first]}, fresh ${replayed[first]}, fresh again ${again[first]}`
    }

    test("lands on the same grain on a canvas fresh from the file as on one that painted before", () => {
        const grain = paperGrain()
        const recorded = strokeAfter(3, 0x5eed1234, grain)
        const replayed = strokeAfter(0, 0x5eed1234, grain)
        const again = strokeAfter(0, 0x5eed1234, grain)
        // Liveness: the grain shows in the dab.
        expect(alphaSpread(recorded)).toBeGreaterThan(0.1)
        expect(grainDiff(recorded, replayed, again)).toBe("")
    })

    test("two strokes with different seeds land on different grain", () => {
        const grain = paperGrain()
        const a = strokeAfter(0, 1, grain)
        const b = strokeAfter(0, 2, grain)
        let differ = 0
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differ++
        expect(differ).toBeGreaterThan(0)
    })
})

describe("Record Mode determinism: what a live node reaches", () => {
    const wire = (fromNodeId: string, toNodeId: string) => ({ fromNodeId, toNodeId })

    test("a Webpage, a Terminal and every node wired after them; not a node before or beside", () => {
        const graph = {
            nodes: [
                { id: "noise", type: "noise" }, { id: "page", type: "webpage" }, { id: "blend", type: "blend" },
                { id: "blur", type: "blur" }, { id: "shell", type: "terminal" }, { id: "text", type: "text" },
                { id: "aside", type: "invert" },
            ],
            connections: [wire("noise", "blend"), wire("page", "blend"), wire("blend", "blur"), wire("noise", "aside"), wire("shell", "text")],
        }
        expect([...liveReach(graph)].sort()).toEqual(["blend", "blur", "page", "shell", "text"])
        expect(["webpage", "terminal", "blend"].map(isLiveNodeType)).toEqual([true, true, false])
    })

    test("a Subgraph holding one at any depth, its instances, and what they feed", () => {
        const deep = { nodes: [{ id: "page", type: "webpage" }], connections: [] }
        const graph = {
            nodes: [
                { id: "outer", type: "subgraph", subgraph: { nodes: [{ id: "inner", type: "subgraph", subgraph: deep }], connections: [] } },
                { id: "copy", type: "subgraph", instanceOf: "outer" },
                { id: "after", type: "invert" },
                { id: "plain", type: "subgraph", subgraph: { nodes: [{ id: "n", type: "noise" }], connections: [] } },
            ],
            connections: [wire("copy", "after")],
        }
        expect([...liveReach(graph)].sort()).toEqual(["after", "copy", "outer"])
    })
})

describe("Record Mode determinism: a job's turns", () => {
    afterEach(() => {
        setJobTurnSink(null)
        setJobTurnSource(null)
        endTake()
    })

    test("a job in a take reports each turn under its fork's name, the same on every run", () => {
        const salt = newTakeSalt()
        const run = () => {
            const turns: string[] = []
            setJobTurnSink((job, k) => turns.push(`${job} ${k}`))
            beginTake(salt)
            forkTake("drop")
            const fork = forkTake("bake")
            expect(jobTurn(fork, 0)).toBe(null)
            expect(jobTurn(fork, 1)).toBe(null)
            endTake()
            return turns
        }
        const first = run()
        expect(first.length).toBe(2)
        expect(first[0].endsWith(" 0")).toBe(true)
        expect(run()).toEqual(first)
    })

    test("a replay's source holds a turn until it resolves; a turn it has no wait for goes on now", async () => {
        beginTake(newTakeSalt())
        const fork = forkTake("bake")
        let release = () => {}
        const held = new Promise<void>(r => { release = r })
        setJobTurnSource((_job, k) => k === 1 ? held : null)
        const ran: number[] = []
        atJobTurn(fork, 0, () => ran.push(0))
        atJobTurn(fork, 1, () => ran.push(1))
        expect(ran).toEqual([0])
        release()
        await held
        await Promise.resolve()
        expect(ran).toEqual([0, 1])
    })

    test("outside a take, or once its take ends, a job reports nothing and never waits", () => {
        const turns: number[] = []
        setJobTurnSink((_job, k) => turns.push(k))
        setJobTurnSource(() => new Promise<void>(() => {}))
        const outside = forkTake("bake")
        expect(outside.job).toBe(null)
        expect(jobTurn(outside, 0)).toBe(null)
        beginTake(newTakeSalt())
        const fork = forkTake("bake")
        endTake()
        expect(jobTurn(fork, 0)).toBe(null)
        expect(turns).toEqual([])
    })
})
