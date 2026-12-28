// usePipeline's display flush (#901). What the engine produces reaches the
// playback store (and so the board) through ONE throttled 32 ms timer, which
// is scheduled only while no flush is pending (playbackFlushTimerRef). If that
// ref were ever left holding a timer that will not fire, no change after it
// would reach the board again. Each test leaves a flush pending, does one thing
// that could lose its timer, and asserts the next change still lands.
//
// autoExecute is off: each test awaits execute() itself, so right after the
// await the engine holds the new output and the flush is still pending (the
// timer cannot fire inside the same synchronous turn).

import React from "react"
import { describe, test, expect, mountTestHarness, wallSleep } from "./framework"
import { usePipeline, toExecutableNodes } from "../src/pipeline"
import type { UsePipelineResult } from "../src/pipeline"
import { createGraphNode } from "../src/node-graph"

const NODE = "pat"
let current: UsePipelineResult | null = null

function Harness() {
    current = usePipeline({ autoExecute: false, debounceMs: 0 })
    return null
}

const pipe = (): UsePipelineResult => current!

function patternGraph() {
    return toExecutableNodes([createGraphNode({ type: "pattern", id: NODE, x: 0, y: 0 })])
}

/** The texture the engine holds for the node now. */
function engineTexture(): string | null {
    const out = pipe().getNodeOutput(NODE, "out-image")
    return out?.type === "image" && out.handle.isGPU ? out.handle.textureId : null
}

/** The texture the store (the board) shows for it. */
function storeTexture(): string | null {
    return pipe().playbackStore.getSnapshot().nodeOutputTextures.get(NODE) ?? null
}

/** Until the store shows what the engine holds, or 2 s of wall time. */
async function settled(): Promise<boolean> {
    const start = Date.now()
    for (;;) {
        const t = engineTexture()
        if (t !== null && storeTexture() === t) return true
        if (Date.now() - start > 2000) return false
        await wallSleep(5)
    }
}

async function mountPattern(): Promise<void> {
    current = null
    mountTestHarness(<Harness />)
    pipe().setGraph(patternGraph(), [])
    await pipe().execute()
}

/** A param change, executed: true when the engine holds a new texture and
 *  the store still shows the one before, so a flush is pending. */
async function leaveFlushPending(scale: number): Promise<boolean> {
    const shown = storeTexture()
    pipe().updateNodeParams(NODE, { scale })
    await pipe().execute()
    const t = engineTexture()
    return t !== null && t !== shown && storeTexture() === shown
}

async function changeLands(scale: number): Promise<boolean> {
    pipe().updateNodeParams(NODE, { scale })
    await pipe().execute()
    return settled()
}

describe("usePipeline flush: a pending flush is never lost (#901)", () => {
    test("a flush that throws: the next change still reaches the store", async () => {
        await mountPattern()
        expect(await settled()).toBe(true)
        const store = pipe().playbackStore
        const update = store.update.bind(store)
        let threw = 0
        store.update = () => {
            threw++
            store.update = update
            throw new Error("#901 test: a flush that throws")
        }
        expect(await leaveFlushPending(12)).toBe(true)
        const start = Date.now()
        while (threw === 0 && Date.now() - start < 2000) await wallSleep(5)
        // Liveness: the pending flush ran and threw.
        expect(threw).toBe(1)
        expect(await changeLands(16)).toBe(true)
    })

    test("unmount and remount while a flush is pending: the new board's changes reach its store", async () => {
        await mountPattern()
        expect(await settled()).toBe(true)
        expect(await leaveFlushPending(12)).toBe(true)
        await mountPattern()
        expect(await settled()).toBe(true)
        expect(await changeLands(16)).toBe(true)
    })

    test("a whole new graph while a flush is pending: the next change still reaches the store", async () => {
        await mountPattern()
        expect(await settled()).toBe(true)
        expect(await leaveFlushPending(12)).toBe(true)
        pipe().setGraph(patternGraph(), [])
        await pipe().execute()
        expect(await settled()).toBe(true)
        expect(await changeLands(16)).toBe(true)
    })

    test("pause and reset while a flush is pending: the next change still reaches the store", async () => {
        await mountPattern()
        expect(await settled()).toBe(true)
        expect(await leaveFlushPending(12)).toBe(true)
        pipe().pause()
        expect(await changeLands(16)).toBe(true)
        expect(await leaveFlushPending(20)).toBe(true)
        pipe().resetTime()
        expect(await changeLands(24)).toBe(true)
    })
})
