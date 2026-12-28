// A stale bake keeps playing its old render (#868).
//
// The stale dot is a cue, not a gate: it says the picture upstream changed
// since the bake, and the old video stays usable until the next Render. #868
// makes the bake signature canonical, so a bake saved before it can read as
// stale once after the update. That is only acceptable while a stale bake
// still plays, so this pins it through the real playback engine:
//   - on the board, a stale Image to Video's own Play opens a real session over
//     its bake and the picture advances (a frame-coded fixture: frame n has
//     red = 16n)
//   - the Image to Video's video output, which a Timeline or Monitor plays, is
//     the same whether the stored signature matches or not

import React from "react"
import { describe, test, expect, skip, mountTestHarness, flushAll, elementExists, getRect, click, settle, wallSleep, repoPath, missing, pointerSequence } from "./framework"
import { ContextMenuProvider, registerUiIcons } from "../src/components"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import { makeSingleClipDescriptor } from "../src/video"
import { generateConnectionId } from "../src/document"
import { createMockContext } from "./test-helpers"
import type { Graph, GraphNode } from "../src/node-graph/types"

function fixturePath(): string {
    return repoPath("js/tests/fixtures/video/ramp8-audio.mp4")
}

// The fixture's picture, without its audio track (no audio session in tests).
const INFO = { duration: 2, fps: 8, width: 64, height: 48, rotation: 0, hasAudio: false, codec: "avc1" }

const portOf = (n: GraphNode, suffix: string, outputs: boolean) => (outputs ? n.outputs : n.inputs).find(p => p.id.endsWith(suffix))!.id

/** Baked params whose stored signature is one the live graph no longer
 *  produces: a bake saved before #868, or one whose upstream changed. */
function bakedParams(bakeGraphHash: string): Record<string, unknown> {
    return {
        durationSec: 2, fps: 8, bakeMatteRef: "",
        assetRef: "assets/baked", sourceGuid: "g-stale", width: 64, height: 48,
        bakeDurationSec: 2, bakeFps: 8, bakeUpstreamId: "noise", bakeGraphHash, lastBakeAt: 1,
    }
}

const SESSION_BUDGET_MS = 4000
const FIRST_FRAME_BUDGET_MS = 3000
const ADVANCE_BUDGET_MS = 3000

describe("a stale bake keeps playing", () => {
    test("a stale Image to Video's own Play plays its bake, and the picture advances", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const path = fixturePath()
        // The app registers its icons at startup, so the toggle draws.
        registerUiIcons()
        const noise = createGraphNode({ type: "noise", id: "noise", x: 0, y: 40, params: { width: 32, height: 32 } })
        const vr = createGraphNode({ type: "videoRender", id: "vr1", x: 320, y: 40, params: bakedParams("signature-before-868") })
        const graph: Graph = {
            nodes: [noise, vr],
            connections: [{ id: generateConnectionId(), fromNodeId: "noise", fromPortId: portOf(noise, "out-image", true), toNodeId: "vr1", toPortId: portOf(vr, "in-image", false) }],
        }
        // What the pipeline publishes for a baked Image to Video: a clip over
        // its baked file.
        const store = new PlaybackStore()
        store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([["vr1", JSON.stringify(makeSingleClipDescriptor({ path, guid: "g-stale" }, INFO))]]) })
        mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} playbackStore={store} /></ContextMenuProvider>)
        await settle("elementExists('video-render-button-vr1')", () => elementExists("video-render-button-vr1"), { budgetMs: 3000 })
        // Liveness: it reads as stale.
        expect(elementExists("video-render-stale-dot-vr1")).toBe(true)

        const b = getRect("node-vr1")
        pointerSequence([{ type: "move", x: b.x + b.width / 2, y: b.y + 40 }], { flush: "none" })
        await settle("elementExists('video-render-play-vr1')", () => elementExists("video-render-play-vr1"), { budgetMs: 1500 })
        click("video-render-play-vr1")
        // Watch it as a person does, pointer off the node: while hovered, the
        // Play / Stop toggle draws a white icon over the centre of the
        // preview, where the frame is read. The icon draws only once the UI
        // icons are registered, so the read hit it only after a file that
        // registers them ran first (k10's full runs, 2026-10-17).
        pointerSequence([{ type: "move", x: b.x + b.width + 200, y: b.y + b.height / 2 }])
        try {
            await settle("a play image", () => elementExists("video-render-play-image-vr1"), { budgetMs: SESSION_BUDGET_MS })
            const img = getRect("video-render-play-image-vr1")
            const cx = img.x + img.width / 2, cy = img.y + img.height / 2
            // A fixture frame has red = 16n and green = 255 - 16n, so a pixel
            // whose red and green sum to about 255 is the video, not chrome.
            const sample = () => { magerie.forceRender(); return magerie.readPixel(cx, cy) }
            const isFrame = (p: { r: number; g: number } | null) => !!p && Math.abs(p.r + p.g - 255) < 24
            const rgb = (p: { r: number; g: number; b: number } | null) => (p ? `${p.r},${p.g},${p.b}` : "none")
            // Each failure says which wait ran out, and what the pixel was.
            await settle("a fixture frame", () => isFrame(sample()), { budgetMs: FIRST_FRAME_BUDGET_MS, diagnose: () => `pixel ${rgb(sample())}` })
            const first = sample()!
            // Frames advance at 8 fps, red +16 per frame, wrapping when the
            // loop restarts.
            let last = first
            const start = Date.now()
            while (Date.now() - start < ADVANCE_BUDGET_MS) {
                await wallSleep(150)
                flushAll()
                const p = sample()
                if (isFrame(p) && Math.abs(p!.r - first.r) >= 12) { last = p!; break }
            }
            const advanced = isFrame(last) && Math.abs(last.r - first.r) >= 12
            expect(advanced ? "advanced" : `no advance within ${ADVANCE_BUDGET_MS} ms (first ${rgb(first)}, last ${rgb(last)})`).toBe("advanced")
            expect(elementExists("video-render-stale-dot-vr1")).toBe(true)   // still stale while it plays
        } finally {
            // Stop: hover to show the toggle, then end the session.
            pointerSequence([{ type: "move", x: b.x + b.width / 2, y: b.y + 40 }], { flush: "none" })
            // Best effort: the toggle may not show once the session has ended.
            await settle("the play toggle", () => elementExists("video-render-play-vr1"), { budgetMs: 1500 })
                .then(() => click("video-render-play-vr1"), () => {})
            flushAll()
        }
    })

    test("the video a Timeline or Monitor plays is the same whether the stored signature matches", async () => {
        if (!magerie.fs) return skip(missing("fs"))
        const path = fixturePath()
        const bytes = magerie.fs.readFileBuffer(path)
        if (!bytes.ok) throw new Error(`${path}: ${bytes.error.message}`)
        const def = getNodeRegistry().get("videoRender")!
        const context = createMockContext({ readAsset: () => bytes.value })
        const run = async (hash: string) => JSON.stringify(await def.execute(bakedParams(hash) as never, context))
        const matching = await run("current-signature")
        const stale = await run("signature-before-868")
        // Liveness: a real clip, not the un-baked empty output.
        expect(matching.includes("\"type\":\"video\"")).toBe(true)
        expect(stale).toBe(matching)
    })
})
