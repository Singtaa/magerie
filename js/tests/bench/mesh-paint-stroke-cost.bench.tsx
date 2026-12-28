// Paint on the model: does a stroke keep pace with the pen? (docs/design/
// 3d-paint-on-model.md: a 1024 picture and a 1,500-triangle body.)
//
// Method: the 3D editor over the real board (the test harness's Host, as
// mesh-paint-on-model.test.tsx mounts it), a 32 x 24 sphere (1,472 triangles,
// asserted below) with a 1024 x 1024 Image as its Material's Albedo, the
// Paint tool on (B). Each frame injects one pen sample, renders
// (forceRender) and reads one screen pixel under the pen: the read cannot
// return before that frame's dabs, their projection onto the picture, the
// picture's composite and the frame drawn are done on the GPU, so the time
// is dab-to-screen, CPU + GPU. The harness runs no pipeline, so the model
// here does not wear the picture: in the app the live picture (item 1)
// hands the composite to the model, one texture swap a frame, not counted
// here. Each stroke reports the texels it painted. Pen-down is timed on its own: it
// lays the texel map for the camera (PAINT_MAP_KERNEL), once a stroke, and
// the mesh's surface the first time (kept between strokes).
//
// As with paint-frame-cost, the Mac's read waits about one refresh, so its
// median sits at the display interval: compare the max and the frames over
// 16.7 ms. The app's scheduling priority is printed beside these by
// ./bench.sh ("app pri ... value x samples"): a pri under 31 means the run
// was throttled and the times do not count.

import { bench, benchSuite } from "./runner"
import { flushAll, mountTestHarness, pressKey } from "../framework/utils"
import React from "react"
import { View } from "magerie-react"
import { createGraphNode } from "../../src/node-graph"
import type { Graph } from "../../src/node-graph/types"
import { releaseAllMeshes } from "../../src/mesh"
import { releaseMeshPaintCache } from "../../src/mesh-paint"
import { MESH_VIEW, host, mountBoard, openEditor, centre, settle } from "../mesh-editor-harness"

const SIZE = 1024
const FRAMES = 90

function info(msg: string): void {
    console.log("  [info] " + msg)
}

function mountBody(): void {
    const image = createGraphNode({ type: "image", x: 500, y: 400, id: "pic", label: "Skin" })
    image.params = { ...image.params, canvasWidth: SIZE, canvasHeight: SIZE }
    const material = createGraphNode({ type: "material", x: 900, y: 400, id: "mat", label: "Material" })
    const connections: Graph["connections"] = [
        { id: "c1", fromNodeId: "mat", fromPortId: "out-material", toNodeId: "m1", toPortId: "in-material" },
        { id: "c2", fromNodeId: "pic", fromPortId: "out-image", toNodeId: "mat", toPortId: "in-albedo" },
    ]
    host.brush = { size: 24, color: { r: 0.85, g: 0.1, b: 0.1 }, opacity: 1, spacing: 0.15, blendMode: "normal", smoothing: 0 }
    const meshId = mountBoard("m1", [image, material], connections, true)
    if (!magerie.mesh!.apply(meshId, { op: "primitive", shape: "sphere", settings: { segments: 32, rings: 24 } })) {
        throw new Error(magerie.mesh!.lastError() || "no sphere")
    }
    const triangles = magerie.mesh!.info(meshId)!.triangles
    if (triangles < 1400 || triangles > 1600) throw new Error(`the body has ${triangles} triangles, not about 1,500`)
    openEditor()
    pressKey("b", "KeyB")
    settle()
    if (host.editor?.tool !== "paint") throw new Error("B did not pick Paint")
    info(`body ${triangles} triangles, picture ${SIZE}x${SIZE}`)
}

function stats(times: number[]): string {
    const s = [...times].sort((a, b) => a - b)
    const median = s[Math.floor(s.length / 2)]
    return `median ${median} ms, p90 ${s[Math.floor(s.length * 0.9)]} ms, max ${s[s.length - 1]} ms, ` +
        `over 16.7 ms ${times.filter(t => t > 16.7).length}/${times.length}`
}

/** One stroke across the body: pen-down's time and each sample's. */
/** Texels of the picture with paint on them. */
function paintedTexels(): number {
    const id = host.bridge?.getPaintTarget("pic")?.texId
    const px = id ? magerie.gpu?.readbackTexture(id) : null
    if (!px) return 0
    let n = 0
    for (let i = 3; i < px.data.length; i += 4) if (px.data[i] > 8) n++
    return n
}

function stroke(mirror: boolean): { down: number; frames: number[]; painted: number } {
    host.editor!.setSymmetry(mirror ? "x" : "none")
    settle()
    const c = centre()
    const y = c.y + 20
    let x = c.x - 70
    magerie.forceRender()
    const d0 = Date.now()
    magerie.injectPointerEvent("down", x, y, { pressure: 1 })
    flushAll()
    magerie.forceRender()
    magerie.readPixel(Math.round(x), Math.round(y))
    const down = Date.now() - d0
    const frames: number[] = []
    for (let i = 0; i < FRAMES; i++) {
        x = c.x - 70 + 140 * ((i + 1) / FRAMES)
        const t0 = Date.now()
        magerie.injectPointerEvent("move", x, y, { pressure: 1 })
        flushAll()
        magerie.forceRender()
        magerie.readPixel(Math.round(x), Math.round(y))
        frames.push(Date.now() - t0)
    }
    magerie.injectPointerEvent("up", x, y, { pressure: 1 })
    flushAll()
    // The stroke ends at a frame and commits once it has settled.
    for (let i = 0; i < 20; i++) {
        magerie.advanceTime(50)
        settle()
    }
    return { down, frames, painted: paintedTexels() }
}

benchSuite("mesh paint stroke", () => {
    bench("dab-to-screen on a 1,500-triangle body, 1024 picture (info)", () => {
        if (!MESH_VIEW || !magerie.gpu) { info("no mesh view or GPU - skipped"); return }
        mountBody()
        const first = stroke(false)
        info(`first stroke: pen-down ${first.down} ms (the surface made, the map laid); ${stats(first.frames)}; texels painted ${first.painted} (all strokes so far)`)
        const next = stroke(false)
        info(`next stroke: pen-down ${next.down} ms (the map laid); ${stats(next.frames)}; texels painted ${next.painted} (all strokes so far)`)
        const mirrored = stroke(true)
        info(`Symmetry X: pen-down ${mirrored.down} ms (two maps); ${stats(mirrored.frames)}; texels painted ${mirrored.painted} (all strokes so far)`)
        releaseMeshPaintCache()
        host.brush = undefined
        mountTestHarness(<View />)
        flushAll()
        releaseAllMeshes()
    }, { warmup: 0, iterations: 1 })
})
