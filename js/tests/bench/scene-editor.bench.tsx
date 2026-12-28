// The Scene editor's path on the made tiles (docs/design/3d-scene-node.md 7
// and 12, phase 1): the two shapes a real tile's manifest gives
// (test-helpers/madeTileGlb.ts; the real tile is private and never a
// fixture): light, about 74 k triangles in 86 trees over the ground; full,
// about 1.05 M triangles in 2.6 k placements of 78 models, 297 pictures.
//
//   open    magerie.scene.importGlb: the file walked, each held mesh decoded
//           once, its pictures kept (what a drop on the board does).
//   first   a fresh viewport's first frame: the GPU view built (sources and
//           pictures uploaded) and drawn.
//   orbit   FRAMES frames of an Alt-orbit through the viewport in scene mode
//           (MeshViewElement::PrepareScene: cells culled, one instanced draw a
//           source), each frame rendered to the screen.
//   pick    a click on the view: Scene::Pick on the camera's ray, the box drawn.
//
// Each row logs the view's own counts ([scene-editor-bench]) so the frame
// cost can be read against what it drew.

import React from "react"
import { bench, benchSuite } from "./runner"
import { mountTestHarness, flushAll, advanceFrames } from "../framework/utils"
import { View } from "magerie-react"
import { madeTileGlb } from "../test-helpers/madeTileGlb"
import type { MeshViewElement } from "../../src/magerie"

const native = typeof magerie !== "undefined" && !!magerie.scene && !!magerie.gpu
const FRAMES = 12
const W = 1200
const H = 760

// matched: the full tile in the real one's shape where it costs (one terrain
// source of 165 material slots, 395 materials: madeTileGlb.ts), the shape
// that froze the window for 125 s on the PC before the slots were split from
// one build.
type Shape = "light" | "full" | "matched"
const files = new Map<Shape, ArrayBuffer>()
const scenes = new Map<Shape, string>()

function file(shape: Shape): ArrayBuffer {
    let f = files.get(shape)
    if (!f) {
        f = madeTileGlb({ full: shape === "full", matched: shape === "matched", pictureSize: 128 }).bytes
        files.set(shape, f)
    }
    return f
}

function sceneOf(shape: Shape): string {
    let id = scenes.get(shape)
    if (!id) {
        id = magerie.scene!.create()!
        if (!magerie.scene!.importGlb(id, file(shape))) throw new Error(magerie.scene!.lastError())
        scenes.set(shape, id)
    }
    return id
}

const viewEl = () => magerie.findElementByTestId("bench-scene-view") as unknown as MeshViewElement

function mountView(sceneId: string): void {
    mountTestHarness(
        <View style={{ width: 1280, height: 800 }}>
            <magerie-mesh-view testID="bench-scene-view" sceneId={sceneId} style={{ position: "absolute", left: 40, top: 20, width: W, height: H }} />
        </View>,
    )
    flushAll()
}

function frame(): void {
    advanceFrames(1)
    magerie.forceRender()
}

// The runner calls a row's setup before each iteration: each line prints once.
const said = new Set<string>()

function log(shape: Shape, label: string): void {
    if (said.has(`${shape} ${label}`)) return
    said.add(`${shape} ${label}`)
    const s = viewEl().viewState()?.scene
    if (s) console.log(`  [info] scene editor ${shape} ${label}: ${JSON.stringify(s)}`)
}

// The viewport's own cost a frame (viewState().scene.cpuMs: the cull, the
// overlay and the draw submitted), by shape, read across the orbit rows.
const frameCpu = new Map<Shape, number[]>()

function reportOrbit(shape: Shape): void {
    const all = (frameCpu.get(shape) ?? []).slice().sort((a, b) => a - b)
    if (all.length === 0 || said.has(`${shape} orbit`)) return
    said.add(`${shape} orbit`)
    const at = (q: number) => all[Math.min(all.length - 1, Math.floor(q * all.length))].toFixed(2)
    console.log(`  [info] scene editor ${shape} orbit: PrepareScene ${all.length} frames, median ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms`)
}

function orbit(shape: Shape): void {
    const view = viewEl()
    const samples = frameCpu.get(shape) ?? []
    frameCpu.set(shape, samples)
    const start = view.viewState()!.camera
    for (let i = 0; i < FRAMES; i++) {
        view.setCamera({ yaw: start.yaw + 2.5, pitch: start.pitch })
        frame()
        // The yaw read back each frame, so the next step turns on from it.
        const state = view.viewState()!
        start.yaw = state.camera.yaw
        if (state.scene) samples.push(state.scene.cpuMs)
    }
}

function click(): void {
    const x = 40 + W / 2, y = 20 + H / 2
    magerie.injectPointerEvent("down", x, y, {})
    magerie.injectPointerEvent("up", x, y, {})
    frame()
}

benchSuite("scene editor", () => {
    if (!native) return
    // Ceilings on every machine (scripts/bench-budget.mjs): far above the Mac
    // and the PC (about 2.7 times the Mac), far below the old slot cost.
    const budget = (light: number, big: number) => (shape: Shape) => (shape === "light" ? light : big)
    const openBudget = budget(1000, 6000), firstBudget = budget(1000, 3000)
    for (const shape of ["light", "full", "matched"] as const) {
        bench(`scene editor open ${shape} glb`, () => {
            const id = magerie.scene!.create()!
            if (!magerie.scene!.importGlb(id, file(shape))) throw new Error(magerie.scene!.lastError())
            magerie.scene!.release(id)
        }, { setup: () => { file(shape) }, warmup: 1, iterations: 3, budgetMs: openBudget(shape) })

        bench(`scene editor first frame ${shape}`, () => {
            // A fresh scene each time: its GPU view is built by this frame.
            const id = magerie.scene!.create()!
            magerie.scene!.copyFrom(id, sceneOf(shape))
            mountView(id)
            frame()
            mountTestHarness(null)
            magerie.scene!.release(id)
        }, { setup: () => { sceneOf(shape) }, warmup: 1, iterations: 3, budgetMs: firstBudget(shape) })

        bench(`scene editor orbit x${FRAMES} ${shape}`, () => orbit(shape), {
            setup: () => {
                mountView(sceneOf(shape))
                frame()
                frame()
                log(shape, "framed")
            },
            warmup: 1,
            iterations: 5,
        })

        bench(`scene editor pick ${shape}`, click, {
            setup: () => {
                reportOrbit(shape)
                mountView(sceneOf(shape))
                frame()
                // Looking down on the tile's middle: the click lands on the ground or a tree.
                viewEl().setCamera({ yaw: 0, pitch: 60, distance: 120, target: [0, 0, 0] })
                frame()
            },
            warmup: 1,
            iterations: 10,
        })
    }
})
