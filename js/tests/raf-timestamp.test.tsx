// The requestAnimationFrame timestamp is the time of the pass the callback
// runs in (App::Update moves the JS clock before FireFrameCallbacks).
//
// It used to move the clock only in TickTimers, after the callbacks, so every
// callback carried the PREVIOUS pass's time. In a steady loop that is one
// frame late and nobody sees it; after a stretch with no pass (an idle pause,
// then a key press handled outside any pass) the first callback carried the
// time from before the pause and the second jumped the whole pause. An ease
// that takes its start from its first frame (a node fit, a setView
// transition) then landed in two steps: Windows, 2026-10-15, Animate
// Transitions showed no animation after the board sat idle.
//
// What makes a timestamp stale is how long ago a pass last moved the clock.
// The tests below make that gap with a busy-wait where no pass can run: between
// two forceRender passes, and inside a block the OS main queue runs outside
// any pass (a GCD block on the Mac, a posted window message on Windows), the
// path a key press after a pause takes.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, wallSleep } from "./framework"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { VIEW_TRANSITION_MAX_MS } from "../src/node-graph"
import type { GraphCommandBridge } from "../src/node-graph/types"

const realSetTimeout = globalThis.setTimeout

function busy(ms: number): void {
    const end = Date.now() + ms
    while (Date.now() < end) { /* no pass runs while this does */ }
}

interface Stamp { ts: number; wall: number }

/** How far apart the stamps' clocks sit: each is the wall time a callback ran
 *  at minus the timestamp it was handed, so a stamp on its own pass's time
 *  shares the others' offset and a stale one sits a gap above them. */
function offsetSpread(stamps: Stamp[]): number {
    const off = stamps.map(s => s.wall - s.ts)
    return Math.max(...off) - Math.min(...off)
}

const GAP_MS = 300

describe("rAF timestamp: the time of the pass the callback runs in", () => {
    test("after a gap with no pass, the next frame callback carries the time after the gap", () => {
        const stamps: Stamp[] = []
        const rec = (ts: number) => { stamps.push({ ts, wall: Date.now() }) }
        requestAnimationFrame(rec)
        magerie.forceRender()
        requestAnimationFrame(rec)
        busy(GAP_MS)
        magerie.forceRender()
        requestAnimationFrame(rec)
        magerie.forceRender()
        expect(stamps.length).toBe(3)
        const spread = offsetSpread(stamps)
        expect(spread < 40 ? "each on its own pass's time" : `a stamp ${Math.round(spread)} ms stale`).toBe("each on its own pass's time")
        // The gap shows between the two frames it separates, not one later.
        const gaps = [stamps[1]!.ts - stamps[0]!.ts, stamps[2]!.ts - stamps[1]!.ts].map(Math.round)
        expect(gaps[0]! >= GAP_MS - 5 && gaps[1]! < GAP_MS / 2 ? "the gap is between frames 1 and 2" : `frame gaps ${gaps.join(", ")} ms`).toBe("the gap is between frames 1 and 2")
    })
})

const osQueue = typeof magerie !== "undefined" && typeof magerie._postToOSMainQueueForTests === "function"

/** Run `block` from the OS main queue, outside any pass. It leaves nothing
 *  for the loop to service (no Promise settles in it, and the caller waits on
 *  one long timer), so the next pass is the frame the block asked for: a
 *  Service pass in between would move the clock first and hide a stale stamp. */
function fromOSQueue(block: () => void): { posted: boolean; ran: () => boolean } {
    let ran = false
    const posted = magerie._postToOSMainQueueForTests(() => {
        block()
        ran = true
    })
    return { posted, ran: () => ran }
}

describeIf(osQueue, "rAF timestamp: the platform's own frames, requested outside any pass", () => {
    test("requested from the OS main queue a while after the last pass, the first frame carries its own pass's time", async () => {
        const FRAMES = 6
        const stamps: Stamp[] = []
        let done = false
        const loop = (ts: number) => {
            stamps.push({ ts, wall: Date.now() })
            if (stamps.length < FRAMES) requestAnimationFrame(loop)
            else done = true
        }
        const post = fromOSQueue(() => {
            busy(GAP_MS)
            requestAnimationFrame(loop)
        })
        expect(post.posted).toBe(true)
        await wallSleep(GAP_MS + 1000)
        expect(post.ran()).toBe(true)
        expect(done).toBe(true)
        expect(stamps.length).toBe(FRAMES)
        const spread = offsetSpread(stamps)
        const gaps = stamps.slice(1).map((s, i) => Math.round(s.ts - stamps[i]!.ts))
        expect(spread < 50 ? "each on its own pass's time" : `a stamp ${Math.round(spread)} ms stale; frame gaps ${gaps.join(" ")} ms`).toBe("each on its own pass's time")
    })

    // One rAF consumer end to end: a setView transition takes its start from
    // its first frame, so a stale first stamp landed it on its second.
    test("a setView transition started there runs through its frames instead of landing on the second", async () => {
        let bridge: GraphCommandBridge | null = null
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={{ nodes: [], connections: [] }}
                animateTransitions={true}
                initialViewport={{ x: 0, y: 0, scale: 1 }}
                onBridgeReady={(b) => { bridge = b }}
            />,
        )
        magerie.flushLayout()
        flushAll()
        const view = () => { const v = bridge!.getViewport(); return `${v.x},${v.y},${v.scale}` }
        const from = view()
        const seen: string[] = []
        let sampling = true
        const sample = () => {
            const v = view()
            if (seen[seen.length - 1] !== v) seen.push(v)
            if (sampling) requestAnimationFrame(sample)
        }
        const post = fromOSQueue(() => {
            // Longer than the longest transition: a stale start lands it at once.
            busy(VIEW_TRANSITION_MAX_MS + 150)
            bridge!.frameBounds({ minX: 60000, minY: -40000, maxX: 60400, maxY: -39800 })
            requestAnimationFrame(sample)
        })
        expect(post.posted).toBe(true)
        await wallSleep(VIEW_TRANSITION_MAX_MS * 2 + 600)
        expect(post.ran()).toBe(true)
        sampling = false
        await wallSleep(50)
        flushAll()
        // Liveness: the transition moved the view and settled.
        const landed = view()
        expect(landed === from ? "the view did not move" : "moved").toBe("moved")
        expect(seen[seen.length - 1]).toBe(landed)
        const between = seen.filter(v => v !== from && v !== landed).length
        expect(between >= 3 ? "eased" : `${between} views between start and end (${seen.length} distinct)`).toBe("eased")
    })
})
