// The Effect node (docs/design/effect-node.md 2, E1b): dropped empty, it
// offers the presets; a preset is one undo step and starts it playing. The
// body: stopped, one real rendered frame at 40% of the loop and no timer;
// playing, a 30 fps loop that pauses off screen, with the window in the back,
// or under 48 px, and resumes after. Enter and a Space tap play and stop it.
// Its effect saves as an `effect` asset and a duplicate gets its own copy.

import React from "react"
import {
    describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, advanceFrames, pressKey, click,
    getText, getRect, expectElement, auditLayout, wallSleep, readRegion, inkBounds,
} from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import { ActionLog } from "../src/actions"
import { getCommitCount } from "../src/reconciler"
import { createGraphNode, effectOpStep } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { getDefaultSettings, saveSettings } from "../src/settings"
import { effectNodeBaker, restoreEffects } from "../src/app"
import { createDocument, openDocumentForEdit, effectAssetId, parseEffectAssetId } from "../src/document"
import type { DocumentHandle } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import {
    effectForNode, liveEffectForNode, releaseAllEffects, copyEffectToNode, hasUnloadableEffect,
    isEffectPlaying, setEffectPlaying, previewRuns, effectStill,
} from "../src/effect"

const HAS_EFFECT = typeof magerie !== "undefined" && magerie.effect !== undefined && magerie.scene !== undefined && magerie.gpu !== undefined
const fx = () => magerie.effect!

function spaceTap() {
    magerie.injectKeyboardEvent("down", " ", "Space")
    flushAll()
    magerie.injectKeyboardEvent("up", " ", "Space")
    flushAll()
}

/** The body's shown time, in seconds. */
function shownTime(nodeId: string): number {
    return parseFloat(getText(`effect-time-${nodeId}`))
}

/** Wall time passing with the board pumped: the body's timer runs on the
 *  timer clock, its time on the wall. */
async function pass(ms: number): Promise<void> {
    const end = Date.now() + ms
    while (Date.now() < end) {
        await wallSleep(40)
        advanceFrames(1, 40)
    }
}

/** The bodies' preview timers now pending (each running body holds one). */
function previewTimers(): number {
    return magerie.getActivityCounters()!.pendingTimers.filter(t => t.name === "effectPreviewTick").length
}

/** Counts the scene renders (each preview frame is one). */
function countRenders(): { count: () => number; restore: () => void } {
    const scene = magerie.scene!
    const render = scene.render
    let n = 0
    scene.render = ((...args: Parameters<typeof render>) => { n++; return render(...args) }) as typeof render
    return { count: () => n, restore: () => { scene.render = render } }
}

function mountBoard(graph: Graph, log: ActionLog) {
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} actionLog={log} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    advanceFrames(3)
}

/** The brightest and the darkest pixel over the element. */
function brightness(testId: string): { max: number; min: number } {
    const px = readRegion(testId)
    let max = 0, min = 255
    for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
        const p = px.at(x, y)
        const v = Math.max(p.r, p.g, p.b)
        max = Math.max(max, v)
        min = Math.min(min, v)
    }
    return { max, min }
}

describeIf(HAS_EFFECT, "the Effect node on the board", () => {
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        releaseAllEffects()
    })
    afterEach(() => {
        magerie.injectWindowFocus(true)
        releaseAllEffects()
    })

    test("dropped empty, it offers the presets; a preset is one undo step and plays", async () => {
        const log = new ActionLog()
        mountBoard({ nodes: [createGraphNode({ type: "effect", id: "fx1", x: 80, y: 80 })], connections: [] }, log)
        expectElement("effect-presets-fx1").toBeVisible()
        expectElement("effect-presets-fx1").toBeInsideOf("node-fx1")
        const button = "effect-preset-fx1-Fireball"
        expectElement(button).toBeVisible()
        expectElement(button).toMeetWCAG("AA")
        expectElement(button).toBeInsideOf("effect-ground-fx1")
        expect(isEffectPlaying("fx1")).toBe(false)

        click(button)
        advanceFrames(2)
        expect(log.getActions().length).toBe(1)
        expect(fx().info(liveEffectForNode("fx1")!)!.name).toBe("Fireball")
        expect(isEffectPlaying("fx1")).toBe(true)
        expectElement("effect-preview-fx1").toBeVisible()
        expectElement("effect-preview-fx1").toBeInsideOf("effect-ground-fx1")
        expectElement("effect-transport-fx1").toBeInsideOf("node-fx1")
        expectElement("effect-time-fx1").toMeetWCAG("AA")
        expect(auditLayout("node-fx1").filter(i => i.severity === "error")).toHaveLength(0)

        // Undo empties it again, and an empty effect has nothing to play.
        log.undo()
        advanceFrames(2)
        expect(fx().info(liveEffectForNode("fx1")!)!.parts).toBe(0)
        expectElement("effect-presets-fx1").toBeVisible()
    })

    test("stopped, the body is one real frame at the loop's busiest moment and draws nothing more", async () => {
        const log = new ActionLog()
        mountBoard({ nodes: [createGraphNode({ type: "effect", id: "fx1", x: 80, y: 80 })], connections: [] }, log)
        effectForNode("fx1")
        expect(effectOpStep(log, "fx1", { op: "preset", name: "Fireball" })).not.toBe(null)
        advanceFrames(2)
        expect(isEffectPlaying("fx1")).toBe(false)
        expect(shownTime("fx1")).toBeCloseTo(effectStill(liveEffectForNode("fx1")!), 2)

        // A real render: the fireball's light on the dark ground, not a stand-in.
        const lit = brightness("effect-preview-fx1")
        expect(lit.max).toBeGreaterThan(150)
        expect(lit.min).toBeLessThan(60)
        // Framed to its extent over the loop: its light spans a fair share of the
        // body's short side (a round effect in a wide body is held by its height).
        const ink = inkBounds("effect-preview-fx1", { tolerance: 40 })!
        const box = getRect("effect-preview-fx1")
        expect(Math.max(ink.width, ink.height)).toBeGreaterThan(Math.min(box.width, box.height) * 0.45)

        // Idle: no timer, and no frame drawn while time passes.
        expect(previewTimers()).toBe(0)
        const renders = countRenders()
        try {
            await pass(400)
            expect(renders.count()).toBe(0)
            // A change to the effect draws it once more.
            expect(effectOpStep(log, "fx1", { op: "set", field: "loop", value: false })).not.toBe(null)
            advanceFrames(2)
            expect(renders.count()).toBe(1)
        } finally {
            renders.restore()
        }
    })

    test("a burst rests where it is brightest, not on an empty box", () => {
        const log = new ActionLog()
        mountBoard({ nodes: [createGraphNode({ type: "effect", id: "fx1", x: 80, y: 80 })], connections: [] }, log)
        effectForNode("fx1")
        expect(effectOpStep(log, "fx1", { op: "preset", name: "Hit burst" })).not.toBe(null)
        advanceFrames(2)
        const id = liveEffectForNode("fx1")!
        const length = fx().info(id)!.length
        // Hit burst fires at 0: its still is early, where the 40% rule left a blank box.
        expect(effectStill(id)).toBeLessThan(0.25 * length)
        expect(shownTime("fx1")).toBeCloseTo(effectStill(id), 2)
        expect(brightness("effect-preview-fx1").max).toBeGreaterThan(150)
        // An empty effect rests at 40%.
        effectForNode("fx-empty")
        expect(effectStill(liveEffectForNode("fx-empty")!)).toBeCloseTo(0.4 * fx().info(liveEffectForNode("fx-empty")!)!.length, 5)
    })

    test("Play loops the effect at about 30 fps; Stop goes back to the still", async () => {
        const log = new ActionLog()
        mountBoard({ nodes: [createGraphNode({ type: "effect", id: "fx1", x: 80, y: 80 })], connections: [] }, log)
        effectForNode("fx1")
        effectOpStep(log, "fx1", { op: "preset", name: "Fireball" })
        advanceFrames(2)
        const still = shownTime("fx1")

        const renders = countRenders()
        try {
            click("effect-play-fx1")
            advanceFrames(1)
            expect(isEffectPlaying("fx1")).toBe(true)
            // One timer at 30 fps (the harness clock runs it faster than the wall: count frames, not the rate).
            const tick = magerie.getActivityCounters()!.pendingTimers.filter(t => t.name === "effectPreviewTick")
            expect(tick.length).toBe(1)
            expect(tick[0]!.interval).toBe(true)
            expect(Math.round(1000 / tick[0]!.delayMs)).toBe(30)
            const commits = getCommitCount()
            await pass(600)
            // A new frame drawn on each tick, written onto the native Image: no React render a tick.
            expect(renders.count()).toBeGreaterThan(6)
            expect(getCommitCount() - commits).toBeLessThan(3)
            expect(shownTime("fx1")).not.toBe(still)
        } finally {
            renders.restore()
        }
        click("effect-play-fx1")
        advanceFrames(2)
        expect(isEffectPlaying("fx1")).toBe(false)
        expect(shownTime("fx1")).toBe(still)
        expect(previewTimers()).toBe(0)
    })

    test("Enter and a Space tap play and stop the selected node", () => {
        const log = new ActionLog()
        mountBoard({ nodes: [createGraphNode({ type: "effect", id: "fx1", x: 80, y: 80 })], connections: [] }, log)
        effectForNode("fx1")
        effectOpStep(log, "fx1", { op: "preset", name: "Fireball" })
        advanceFrames(2)
        expect(selectNode("fx1")).toBe(true)
        spaceTap()
        expect(isEffectPlaying("fx1")).toBe(true)
        spaceTap()
        expect(isEffectPlaying("fx1")).toBe(false)
        pressKey("Enter", "Enter")
        advanceFrames(1)
        expect(isEffectPlaying("fx1")).toBe(true)
        pressKey("Enter", "Enter")
        advanceFrames(1)
        expect(isEffectPlaying("fx1")).toBe(false)
    })

    test("a playing body pauses off screen, with the window in the back, and under 48 px; it resumes after", async () => {
        const log = new ActionLog()
        // fx2 starts past the board's right edge.
        mountBoard({
            nodes: [createGraphNode({ type: "effect", id: "fx1", x: 80, y: 80 }), createGraphNode({ type: "effect", id: "fx2", x: 1500, y: 80 })],
            connections: [],
        }, log)
        for (const id of ["fx1", "fx2"]) {
            effectForNode(id)
            effectOpStep(log, id, { op: "preset", name: "Fireball" })
            setEffectPlaying(id, true)
        }
        advanceFrames(2)
        const board = getRect("node-graph")
        expect(getRect("node-fx2").x).toBeGreaterThan(board.x + board.width)

        const moved = async (id: string) => {
            const a = shownTime(id)
            await pass(300)
            return shownTime(id) !== a
        }
        expect(await moved("fx1")).toBe(true)
        expect(await moved("fx2")).toBe(false)
        // The paused body holds no timer: one for fx1 alone.
        expect(previewTimers()).toBe(1)

        // The window in the back: both pause; back in front, fx1 goes on.
        magerie.injectWindowFocus(false)
        advanceFrames(1)
        expect(await moved("fx1")).toBe(false)
        expect(previewTimers()).toBe(0)
        magerie.injectWindowFocus(true)
        advanceFrames(1)
        expect(await moved("fx1")).toBe(true)

        // Zoomed out, fx2 comes on screen and plays.
        magerie.injectMagnifyOnElement("node-graph", -0.5)
        advanceFrames(3)
        const r2 = getRect("node-fx2")
        expect(r2.x + r2.width).toBeLessThan(board.x + board.width)
        expect(r2.height).toBeGreaterThan(48 + 28)
        expect(await moved("fx2")).toBe(true)

        // Far out, the bodies are too small to see and stop stepping.
        magerie.injectMagnifyOnElement("node-graph", -0.85)
        advanceFrames(3)
        expect(getRect("effect-ground-fx1").height).toBeLessThan(48)
        expect(await moved("fx1")).toBe(false)
        expect(previewTimers()).toBe(0)
        // Still playing, as asked: the pause is the body's, not the play state.
        expect(isEffectPlaying("fx1")).toBe(true)
    })

    test("one predicate says whether a body steps", () => {
        const at = { playing: true, onScreen: true, focused: true, shortSidePx: 100 }
        expect(previewRuns(at)).toBe(true)
        expect(previewRuns({ ...at, playing: false })).toBe(false)
        expect(previewRuns({ ...at, onScreen: false })).toBe(false)
        expect(previewRuns({ ...at, focused: false })).toBe(false)
        expect(previewRuns({ ...at, shortSidePx: 47 })).toBe(false)
        expect(previewRuns({ ...at, shortSidePx: 48 })).toBe(true)
    })
})

const NODE = "effect-save-n1"
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`
const docPath = `${typeof magerie !== "undefined" ? magerie.fs?.tempDir : ""}/effect-save-${stamp}.mage`
const handles: DocumentHandle[] = []

function savedWithFireball(): DocumentHandle {
    const made = createDocument(docPath, "Effect Save")
    if (!made.ok) throw new Error("create failed")
    handles.push(made.value)
    made.value.updateGraph({ nodes: [createGraphNode({ type: "effect", id: NODE, x: 0, y: 0 })], connections: [], annotations: [] } as never)
    effectForNode(NODE)
    expect(effectOpStep(null, NODE, { op: "preset", name: "Fireball" })).not.toBe(null)
    expect(made.value.save(() => effectNodeBaker(made.value)(NODE)).ok).toBe(true)
    return made.value
}

function reopen(): DocumentHandle {
    const opened = openDocumentForEdit(docPath, getNodeRegistry())
    if (!opened.ok) throw new Error("reopen failed")
    handles.push(opened.value)
    restoreEffects(opened.value.document, opened.value)
    return opened.value
}

function countWrites(handle: DocumentHandle): () => string[] {
    const ids: string[] = []
    const write = handle.writeAssetText.bind(handle)
    handle.writeAssetText = (...args: Parameters<DocumentHandle["writeAssetText"]>) => {
        ids.push(args[0])
        return write(...args)
    }
    return () => ids
}

describeIf(HAS_EFFECT, "effects in the document", () => {
    afterEach(() => {
        releaseAllEffects()
        for (const h of handles.splice(0)) h.close()
        magerie.fs?.delete(docPath)
    })

    test("an effect saves as its node's asset and comes back on open, stopped", () => {
        const first = savedWithFireball()
        const json = fx().toJson(liveEffectForNode(NODE)!)
        expect(first.hasAsset(effectAssetId(NODE))).toBe(true)
        setEffectPlaying(NODE, true)
        first.close()
        handles.splice(0)
        releaseAllEffects()
        expect(isEffectPlaying(NODE)).toBe(false)

        reopen()
        // Parked, not loaded, until the node's first use.
        expect(liveEffectForNode(NODE)).toBeUndefined()
        expect(fx().toJson(effectForNode(NODE)!)).toBe(json)
        expect(isEffectPlaying(NODE)).toBe(false)
    })

    test("an unchanged effect writes nothing; an edit writes it", () => {
        const handle = savedWithFireball()
        const writes = countWrites(handle)
        expect(handle.save(() => effectNodeBaker(handle)(NODE)).ok).toBe(true)
        expect(writes().length).toBe(0)
        expect(effectOpStep(null, NODE, { op: "set", field: "loop", value: false })).not.toBe(null)
        expect(handle.save(() => effectNodeBaker(handle)(NODE)).ok).toBe(true)
        expect(writes()).toEqual([effectAssetId(NODE)])
    })

    test("an effect whose saved JSON does not load is kept as saved", () => {
        const first = savedWithFireball()
        first.writeAssetText(effectAssetId(NODE), "effect", "{ not json")
        expect(first.save(() => {}).ok).toBe(true)
        first.close()
        handles.splice(0)
        releaseAllEffects()
        const opened = reopen()
        effectForNode(NODE)
        expect(hasUnloadableEffect(NODE)).toBe(true)
        const writes = countWrites(opened)
        expect(opened.save(() => effectNodeBaker(opened)(NODE)).ok).toBe(true)
        expect(writes().length).toBe(0)
    })

    test("a duplicated Effect node gets its own copy", () => {
        effectForNode("fx-dup-a")
        expect(effectOpStep(null, "fx-dup-a", { op: "preset", name: "Hit burst" })).not.toBe(null)
        expect(copyEffectToNode("fx-dup-b", "fx-dup-a")).toBe(true)
        const a = liveEffectForNode("fx-dup-a")!, b = liveEffectForNode("fx-dup-b")!
        expect(b).not.toBe(a)
        expect(fx().toJson(b)).toBe(fx().toJson(a))
        // Its own: an edit to the copy leaves the source as it was.
        expect(effectOpStep(null, "fx-dup-b", { op: "set", field: "loop", value: false })).not.toBe(null)
        expect(fx().info(a)!.loop).toBe(true)
        expect(copyEffectToNode("fx-dup-c", "no-such-node")).toBe(false)
    })

    test("asset ids name their node", () => {
        expect(effectAssetId("n_1")).toBe("effect-n_1.json")
        expect(parseEffectAssetId("effect-n_1.json")).toBe("n_1")
        expect(parseEffectAssetId("scene-n_1.mscene")).toBe(null)
    })
})
