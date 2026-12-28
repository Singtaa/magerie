// Renderable.id — cache invalidation contract.
// Without an id, the pipeline's content hash for a renderer2d output sees
// only the paint closure's source text (stable across re-executions; closure
// captures don't show up in Function.toString()), so downstream Renderer2D
// would never re-execute on a code edit. These tests lock in that both
// generators produce a different `id` whenever their effective rendering
// behavior changes.

import { describe, test, expect } from "./framework"
import { clearJavaScriptArm, bumpJavaScriptPlayEpoch } from "../src/nodes"
import { plotNode } from "../src/nodes/generators/plot"
import type { PortOutput } from "../src/pipeline"
import type { JavaScriptNodeParams } from "../src/node-types"
import { createMockContext, runJavaScriptNode } from "./test-helpers"

function idOf(result: PortOutput[]): string | undefined {
    const out = result[0]?.output
    if (!out || out.type !== "renderer2d" || !("renderable" in out)) return undefined
    return out.renderable.id
}

// The JavaScript node's renderer2d id is keyed by the arm nonce, not the
// source text: code edits don't auto-execute (manual model), and a Run / Play
// bumps the nonce, while during playback the downstream Renderer2D (itself
// time-dependent) drives the per-frame repaint. So the id is stable within an
// arm and changes when a new arm happens.
describe("Renderable.id — JavaScript", () => {
    const r2d = (nonce: number, nodeId: string) =>
        runJavaScriptNode(
            { code: "//@output renderer2d out\nout.draw((ctx) => {})", _runNonce: nonce } as JavaScriptNodeParams,
            createMockContext({ nodeId }),
        )

    test("id is stable across ticks within the same arm", async () => {
        const a = idOf(await r2d(1, "id-js-a"))
        const b = idOf(await r2d(1, "id-js-a"))
        clearJavaScriptArm("id-js-a")
        expect(a).not.toBe(undefined)
        expect(a).toBe(b)
    })

    test("id changes when a new Run / Play re-arms (nonce bump)", async () => {
        const a = idOf(await r2d(1, "id-js-b"))
        const b = idOf(await r2d(2, "id-js-b"))
        clearJavaScriptArm("id-js-b")
        expect(a).not.toBe(b)
    })

    test("id changes after a Stop -> Play re-arm (epoch bump, same nonce)", async () => {
        const id = "id-js-epoch"
        const playing = () =>
            runJavaScriptNode(
                { code: "//@output renderer2d out\nout.draw((ctx) => {})", _runNonce: 1 } as JavaScriptNodeParams,
                createMockContext({ nodeId: id, isPlaying: true }),
            )
        bumpJavaScriptPlayEpoch()
        const a = idOf(await playing())   // arm at this epoch
        bumpJavaScriptPlayEpoch()         // Stop bumps the epoch
        const b = idOf(await playing())   // same nonce, new epoch -> re-arm -> new id
        clearJavaScriptArm(id)
        expect(a).not.toBe(undefined)
        expect(a).not.toBe(b)
    })
})

describe("Renderable.id — Plot", () => {
    test("id differs when expressions differ", async () => {
        const a = idOf(await plotNode.execute({ code: "y = sin(x)" }, createMockContext()))
        const b = idOf(await plotNode.execute({ code: "y = cos(x)" }, createMockContext()))
        expect(a).not.toBe(b)
    })

    test("id is stable when expressions are identical", async () => {
        const a = idOf(await plotNode.execute({ code: "y = sin(x)" }, createMockContext()))
        const b = idOf(await plotNode.execute({ code: "y = sin(x)" }, createMockContext()))
        expect(a).toBe(b)
    })

    test("id differs even for whitespace-only edits (cache key is source-text-based, not AST-based)", async () => {
        // The compile cache dedupes ASTs across whitespace edits (compiler
        // uses a structural hash). But the cache-invalidation id MUST flip
        // on any source edit so the user's edit-feedback loop is tight —
        // even a whitespace edit re-runs the renderer (cheap, and avoids
        // confusing "I typed something but nothing happened" experiences).
        const a = idOf(await plotNode.execute({ code: "y = sin(x)" }, createMockContext()))
        const b = idOf(await plotNode.execute({ code: "y = sin(x) " }, createMockContext()))
        expect(a).not.toBe(b)
    })
})
