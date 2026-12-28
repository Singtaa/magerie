// The Scene editor's viewport shows the scene's own light (docs/design/3d-scene-model.md,
// 7.1, L1 and L2): its sky, its sun, its lights and its effects, as
// magerie.scene.render does, so what is tweaked in the viewport is what
// renders. A new scene time redraws it even when nothing in the scene
// changed (a burst's sparks spread between two keys).

import React from "react"
import { describeIf, test, expect, afterEach, mountTestHarness, advanceFrames, flushAll, readRegion, readTexture, diffPixels } from "./framework"
import type { Pixels } from "./framework"
import { View } from "../src/components"
import type { MeshCamera, SceneOp } from "../src/magerie"

const SCENE_VIEW = typeof magerie !== "undefined" && magerie.scene !== undefined && (magerie.platform === "macos" || magerie.platform === "windows")

const meshes: string[] = []
const scenes: string[] = []
const textures: string[] = []

function cleanup(): void {
    mountTestHarness(null)
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    for (const s of scenes.splice(0)) magerie.scene!.release(s)
    for (const m of meshes.splice(0)) magerie.mesh!.release(m)
}

function apply(scene: string, op: SceneOp) {
    const r = magerie.scene!.apply(scene, op)
    if (!r) throw new Error(magerie.scene!.lastError())
    return r
}

/** A white floor 8 m across at y 0, wired into a new scene. */
function floorScene(): string {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    if (!magerie.mesh!.apply(id, { op: "primitive", shape: "plane", settings: { size: 8 } })) throw new Error(magerie.mesh!.lastError())
    const snap = magerie.mesh!.snapshot(id)!
    meshes.push(snap)
    const scene = magerie.scene!.create()!
    scenes.push(scene)
    magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Floor", mesh: snap, albedos: [] }])
    apply(scene, { op: "set", object: "Floor", field: "position", value: [0, 0, 0] })
    return scene
}

const W = 240, H = 240

function mount(scene: string, camera: MeshCamera): void {
    mountTestHarness(
        <View style={{ width: 400, height: 300 }}>
            <magerie-mesh-view testID="vp" sceneId={scene} camera={camera} style={{ position: "absolute", left: 20, top: 20, width: W, height: H }} />
        </View>,
    )
    settle()
}

function settle(): void {
    advanceFrames(2)
    flushAll()
    magerie.forceRender()
}

const shot = (): Pixels => { settle(); return readRegion("vp") }

/** The mean colour of a square of the viewport, `fx` and `fy` its centre as fractions of the view. */
function mean(p: Pixels, fx: number, fy: number, half = 4): [number, number, number] {
    const cx = Math.round(fx * (p.width - 1)), cy = Math.round(fy * (p.height - 1))
    const s = [0, 0, 0]
    let n = 0
    for (let y = cy - half; y <= cy + half; y++)
        for (let x = cx - half; x <= cx + half; x++) {
            const c = p.at(x, y)
            s[0] += c.r; s[1] += c.g; s[2] += c.b
            n++
        }
    return [s[0] / n, s[1] / n, s[2] / n]
}

const sum = (c: number[]) => c[0] + c[1] + c[2]

describeIf(SCENE_VIEW, "the Scene viewport's light", () => {
    afterEach(cleanup)

    test("the sky and the sun are the scene's, as scene.render draws them", () => {
        const scene = floorScene()
        // Low over the floor: sky over its far edge.
        const camera: MeshCamera = { yaw: 0, pitch: 6, distance: 6, target: [0, 0.6, 0], fovY: 40 }
        mount(scene, camera)
        // The camera given with the scene is the one it draws through (not its own framing).
        const cam = (magerie.findElementByTestId("vp") as unknown as { viewState(): { camera: MeshCamera } }).viewState().camera
        expect([cam.yaw, cam.pitch, cam.distance, cam.fovY]).toEqual([0, 6, 6, 40])
        const studio = shot()
        apply(scene, { op: "set", field: "preset", value: "dusk" })
        const dusk = shot()
        const r = magerie.scene!.render(scene, { width: W, height: H, supersample: 1, camera })!
        textures.push(r.textureId)
        const render = readTexture(r.textureId)
        const sky = mean(dusk, 0.5, 0.05), renderSky = mean(render, 0.5, 0.05), studioSky = mean(studio, 0.5, 0.05)
        console.log(`sky: viewport ${sky.map(Math.round)}, render ${renderSky.map(Math.round)}, studio viewport ${studioSky.map(Math.round)}`)
        // The viewport shows the render's sky, not the editor's backdrop.
        for (let i = 0; i < 3; i++) expect(Math.abs(sky[i] - renderSky[i])).toBeLessThan(10)
        expect(Math.abs(sum(sky) - sum(studioSky))).toBeGreaterThan(30)
        // And the floor takes the dusk light, warm where the studio's is neutral.
        const floor = mean(dusk, 0.5, 0.85), renderFloor = mean(render, 0.5, 0.85)
        console.log(`floor: viewport ${floor.map(Math.round)}, render ${renderFloor.map(Math.round)}`)
        expect(Math.abs(sum(floor) - sum(renderFloor))).toBeLessThan(40)
    })

    test("a light lights the floor in the viewport, and nothing past its reach", () => {
        const scene = floorScene()
        apply(scene, { op: "set", field: "preset", value: "night" })
        // Straight down from 10 m: the middle is the floor under the light.
        mount(scene, { yaw: 0, pitch: 89.9, distance: 10, target: [0, 0, 0], fovY: 40 })
        const dark = shot()
        apply(scene, { op: "add", type: "Light", light: { colour: [1, 0.6, 0.3], strength: 1.5, reach: 2 }, at: [0, 0.5, 0] })
        const lit = shot()
        const under = mean(lit, 0.5, 0.5), dUnder = mean(dark, 0.5, 0.5)
        // 3 m right of the middle: past its 2 m reach (3.64 m each side of the middle).
        const far = mean(lit, 0.5 + 3 / 7.28, 0.5), dFar = mean(dark, 0.5 + 3 / 7.28, 0.5)
        console.log(`under ${under.map(Math.round)} (dark ${dUnder.map(Math.round)}); 3 m ${far.map(Math.round)} (dark ${dFar.map(Math.round)})`)
        expect(sum(under)).toBeGreaterThan(sum(dUnder) + 150)
        expect(under[0]).toBeGreaterThan(under[2] + 40)
        expect(Math.abs(sum(far) - sum(dFar))).toBeLessThan(6)
    })

    test("effects show in the viewport, and a new time redraws them with nothing else changed", () => {
        const scene = floorScene()
        apply(scene, { op: "set", field: "preset", value: "night" })
        mount(scene, { yaw: 0, pitch: 30, distance: 6, target: [0, 0.5, 0], fovY: 40 })
        apply(scene, { op: "add", type: "Effect", effect: { kind: "burst", size: 0.8, light: 3, lightReach: 3 }, at: [0, 0.6, 0] })
        apply(scene, { op: "key", object: "Burst", field: "shown", at: 0, value: false })
        apply(scene, { op: "key", object: "Burst", field: "shown", at: 30, value: true })
        // The scene's own fps, 30.
        const at = (frame: number) => { magerie.scene!.setTime(scene, frame / 30); return shot() }
        const before = at(29), flash = at(31)
        const flashed = diffPixels(before, flash, 24).count
        // Shown at 30 and still shown at 37: no key changes, only the time. Its sparks spread and its flash fades.
        const later = at(37)
        const spread = diffPixels(flash, later, 24).count
        console.log(`burst: ${flashed} pixels at its flash, ${spread} changed by 37`)
        expect(flashed).toBeGreaterThan(500)
        expect(spread).toBeGreaterThan(200)
    })
}, { platformGated: !SCENE_VIEW })
