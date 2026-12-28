// A JavaScript node takes a Flipbook's frames: `//@input frames <name>`
// (develop-your-own-tool Step 0). The input is the frame list, not its
// pixels: `clip.value.count`, `.width`, `.height`, `.holds`, and
// `clip.value.frame(i)` for one frame's texture. A saved frame is decoded when it
// is read and released once the call that read it (setup, onFrame, a draw)
// is done, so the node never holds every frame (image-array/materialize.ts).

import { describe, test, expect } from "./framework"
import { parseDirectives } from "../src/nodes"
import { createGraphNode } from "../src/node-graph"
import type { DrawOpts, GPUContext, NodeOutput, PortOutput } from "../src/pipeline"
import type { JavaScriptNodeParams } from "../src/node-types"
import { createMockContext, createMockGPU, runJavaScriptNode } from "./test-helpers"

/** Three saved frames; each asset's bytes say which frame it is (its length). */
const DESC = {
    width: 32, height: 16, revision: 7,
    frames: [{ assetRef: "assets/f0" }, { assetRef: "assets/f1", hold: 3 }, { assetRef: "assets/f2" }],
}

function world(nodeId: string) {
    const decoded: number[] = []
    const { gpu, releasedTextures } = createMockGPU({
        loadImageFromBytes(bytes: ArrayBuffer) {
            const i = bytes.byteLength - 1
            decoded.push(i)
            return { textureId: `frame-tex-${i}`, width: 32, height: 16 }
        },
    } as Partial<GPUContext>)
    const ctx = createMockContext({
        nodeId,
        gpu: gpu as GPUContext,
        getInput: (portId: string) => portId === "in-clip" ? { type: "imageArray", descriptor: DESC } as NodeOutput : null,
        readAsset: (ref: string) => {
            const i = DESC.frames.findIndex(f => f.assetRef === ref)
            return i < 0 ? null : new ArrayBuffer(i + 1)
        },
    })
    const run = (code: string) => runJavaScriptNode({ code, _runNonce: 1 } as JavaScriptNodeParams, ctx) as Promise<PortOutput[]>
    return { run, decoded, released: releasedTextures }
}

const out = (r: PortOutput[], name: string) => r.find(p => p.portId === `out-${name}`)?.output
const settle = () => new Promise<void>(resolve => resolve()).then(() => undefined)

describe("javascript node: //@input frames", () => {
    test("the directive makes a Frames port", () => {
        const parsed = parseDirectives("//@input frames clip")
        expect(parsed.errors).toEqual([])
        expect(parsed.inputs).toEqual([{ name: "clip", type: "frames" }])
        const node = createGraphNode({
            type: "javascript", x: 0, y: 0,
            params: { code: "//@input frames clip", portManifest: [{ name: "clip", type: "frames" }] },
        })
        expect(node.inputs.map(p => [p.name, p.type])).toEqual([["clip", "imageArray"]])
        // A frames input takes nothing after its name.
        expect(parseDirectives("//@input frames clip = 1").errors.length).toBe(1)
    })

    test("the list is read without decoding; frame(i) decodes that one frame, released when the call is done", async () => {
        const w = world("frames-setup")
        const r = await w.run([
            "//@input frames clip",
            "//@output text info",
            "const f = clip.value.frame(1)",
            "info.value = JSON.stringify({ count: clip.value.count, w: clip.value.width, h: clip.value.height, holds: clip.value.holds, f })",
        ].join("\n"))
        const info = out(r, "info")
        expect(info?.type).toBe("text")
        expect(JSON.parse((info as { value: string }).value)).toEqual({
            count: 3, w: 32, h: 16, holds: [1, 3, 1],
            f: { textureId: "frame-tex-1", width: 32, height: 16 },
        })
        // Only the frame read was decoded, and it does not outlive the call.
        expect(w.decoded).toEqual([1])
        await settle()
        expect(w.released).toEqual(["frame-tex-1"])
    })

    test("a draw's frames last through the draw and are released after it", async () => {
        const w = world("frames-draw")
        const r = await w.run([
            "//@input frames clip",
            "//@output renderer2d sheet 64x16",
            "sheet.draw((ctx) => {",
            "    ctx.drawImage(clip.value.frame(0), 0, 0)",
            "    ctx.drawImage(clip.value.frame(2), 32, 0)",
            "})",
        ].join("\n"))
        const sheet = out(r, "sheet")
        if (!sheet || sheet.type !== "renderer2d" || sheet.renderable.kind !== "canvas2d") throw new Error("expected a canvas2d renderable")
        const drawn: string[] = []
        const ctx = { drawImage: (img: { textureId: string }) => { drawn.push(img.textureId) } }
        ;(sheet.renderable.paint as (c: unknown, o: DrawOpts) => void)(ctx, { width: 64, height: 16, pixelRatio: 1, time: 0 } as DrawOpts)
        expect(drawn).toEqual(["frame-tex-0", "frame-tex-2"])
        // Renderer 2D replays the recorded draw after paint returns, in the
        // same turn: the textures must still be there for it.
        expect(w.released).toEqual([])
        await settle()
        expect(w.released.slice().sort()).toEqual(["frame-tex-0", "frame-tex-2"])
    })

    test("a frame outside the list is refused in words; an unwired input is an empty list", async () => {
        const w = world("frames-range")
        const r = await w.run([
            "//@input frames clip",
            "//@output text why",
            "try { clip.value.frame(3) } catch (e) { why.value = e.message }",
        ].join("\n"))
        expect((out(r, "why") as { value: string }).value).toContain("clip has 3 frames")
        const empty = createMockContext({ nodeId: "frames-empty" })
        const r2 = await runJavaScriptNode({
            code: "//@input frames clip\n//@output float n\nn.value = clip.value.count",
            _runNonce: 1,
        } as JavaScriptNodeParams, empty) as PortOutput[]
        expect((out(r2, "n") as { value: number }).value).toBe(0)
    })
})
