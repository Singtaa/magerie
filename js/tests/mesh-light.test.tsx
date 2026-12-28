// A chosen light on a mesh's views and picture (docs/design/mesh-light.md):
// the light clamped before the albedo takes it, as a fixed-function game
// light is, pinned by its pixels on the mesh pass; the named lights; the
// Light row of the 3D editor's Shading menu, which lights the editor's view
// and the board's preview, leaves Unlit alone, and is no undo step.

import { describe, describeIf, test, expect, afterEach, readTexture, getRect, pixelAt, pressKey, click, getText, elementExists } from "./framework"
import type { RGBA } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import { MESH_LIGHTS, meshLightIds, meshLightNamed, meshViewLook, setMeshViewLook, releaseAllMeshes } from "../src/mesh"
import type { MeshLight } from "../src/magerie"
import { MESH_VIEW, host, mountBoard, openEditor, centre, settle, pickRow } from "./mesh-editor-harness"

/** The study's sun and ambient (Light.dbc noon), as the design note gives them. */
const SUN: [number, number, number] = [1.0, 0.533, 0.0]
const AMBIENT: [number, number, number] = [0x68 / 255, 0x82 / 255, 0x9a / 255]
const GREY = 128 / 255

describe("the named lights", () => {
    test("Studio is the editor's own light; Warm Noon is the study's sun 55 degrees up, turned 30 from the front, clamped first", () => {
        expect(MESH_LIGHTS.map(r => `${r.id}:${r.label}`)).toEqual(["studio:Studio", "warm-noon:Warm Noon"])
        expect(meshLightNamed("studio")).toBe(null)
        const noon = meshLightNamed("warm-noon")!
        expect(noon.sunColor).toEqual(SUN)
        expect(noon.ambient).toEqual(AMBIENT)
        expect(noon.lightFirst).toBe(true)
        const [x, y, z] = noon.sunDirection
        expect(Math.abs(Math.asin(y) * 180 / Math.PI - 55)).toBeLessThan(1e-6)
        expect(Math.abs(Math.atan2(x, z) * 180 / Math.PI - 30)).toBeLessThan(1e-6)
    })

    test("an id that names no light is undefined, and the ids are listed", () => {
        expect(meshLightNamed("wow-elwynn-noon")).toBe(undefined)
        expect(meshLightIds()).toEqual(["studio", "warm-noon"])
    })

    test("a new look is Lit under Studio; a light is kept beside the shading", () => {
        expect(meshViewLook("fresh").light).toBe("studio")
        setMeshViewLook("fresh", { light: "warm-noon" })
        setMeshViewLook("fresh", { shading: "unlit" })
        expect(`${meshViewLook("fresh").shading} ${meshViewLook("fresh").light}`).toBe("unlit warm-noon")
    })
})

describeIf(isGPUAvailable() && MESH_VIEW, "the mesh pass under a chosen light (GPU)", () => {
    const made: string[] = []
    const textures: string[] = []
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    })

    /** A plane's middle, 50% grey, seen from straight above, under `light`. */
    function plane(light: MeshLight | undefined): RGBA {
        const id = magerie.mesh!.create()!
        made.push(id)
        magerie.mesh!.apply(id, { op: "primitive", shape: "plane" })
        const out = magerie.mesh!.render(id, {
            width: 32, height: 32, surfaceColor: [GREY, GREY, GREY, 1], camera: { yaw: 0, pitch: 90, distance: 3, ortho: true, target: [0, 0, 0] },
            ...(light ? { light } : {}),
        })
        expect(out === null ? magerie.mesh!.lastError() : "drawn").toBe("drawn")
        textures.push(out!.textureId)
        return readTexture(out!.textureId)!.at(16, 16)
    }

    const near = (p: RGBA, rgb: [number, number, number], tolerance = 1): string => {
        const off = Math.max(Math.abs(p.r - rgb[0]), Math.abs(p.g - rgb[1]), Math.abs(p.b - rgb[2]))
        return off <= tolerance ? "near" : `off by ${off}: ${p.r} ${p.g} ${p.b} vs ${rgb.join(" ")}`
    }
    const overhead = (lightFirst: boolean): MeshLight => ({ sunDirection: [0, 1, 0], sunColor: SUN, ambient: AMBIENT, lightFirst })

    test("light first: a grey face square to the sun takes the light clamped per channel, 128 128 77; clamped after, 180 133 77", () => {
        // The premise: the editor's light greys it evenly.
        const studio = plane(undefined)
        expect(studio.r === studio.g && studio.g === studio.b ? "grey" : `${studio.r} ${studio.g} ${studio.b}`).toBe("grey")
        // Red light 0.41 + 1.0 and green 0.51 + 0.53 pass 1 and clamp; blue is the ambient's 0.604.
        expect(near(plane(overhead(true)), [128, 128, 77])).toBe("near")
        // The scene light's rule: the multiply clamped, red and green brighter than the grey.
        expect(near(plane(overhead(false)), [180, 133, 77])).toBe("near")
    })

    test("a face away from the sun is the albedo times the ambient alone, 52 65 77", () => {
        const below: MeshLight = { sunDirection: [0, -1, 0], sunColor: SUN, ambient: AMBIENT, lightFirst: true }
        expect(near(plane(below), [52, 65, 77])).toBe("near")
    })

    test("a light that is not one is refused with its reason, and nothing is drawn", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        magerie.mesh!.apply(id, { op: "primitive", shape: "plane" })
        const bad = magerie.mesh!.render(id, { width: 8, height: 8, light: { sunDirection: [0, 0, 0], sunColor: SUN, ambient: AMBIENT } })
        expect(bad).toBe(null)
        expect(magerie.mesh!.lastError()).toContain("direction is not zero")
    })

    test("Unlit draws the colour as stored under any light", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        magerie.mesh!.apply(id, { op: "primitive", shape: "plane" })
        const out = magerie.mesh!.render(id, {
            width: 32, height: 32, shading: "unlit", surfaceColor: [GREY, GREY, GREY, 1], camera: { yaw: 0, pitch: 90, distance: 3, ortho: true, target: [0, 0, 0] },
            light: overhead(true),
        })!
        textures.push(out.textureId)
        expect(near(readTexture(out.textureId)!.at(16, 16), [128, 128, 128])).toBe("near")
    })
})

describeIf(MESH_VIEW, "3D editor - the Light row lights the view and the board's preview", () => {
    afterEach(() => {
        host.textures = new Map()
        releaseAllMeshes()
    })

    /** The cube's top face in the editor's view, clear of the gizmo. */
    const top = (): RGBA => {
        const c = centre()
        return pixelAt(c.x, c.y - 170)
    }
    const preview = (): RGBA => {
        const r = getRect("mesh-preview-m1")
        return pixelAt(r.x + r.width / 2, r.y + r.height * 0.3)
    }

    test("Shading > Light > Warm Noon warms the view's top face as the light says, keeps the log, and Studio brings the grey back", () => {
        mountBoard()
        const boardBefore = preview()
        openEditor()
        const studio = top()
        // The premise: the editor's light greys the top face evenly.
        expect(Math.max(Math.abs(studio.r - studio.g), Math.abs(studio.g - studio.b))).toBeLessThan(3)
        const cursor = host.log!.getCursor()

        pressKey("z", "KeyZ")
        settle()
        pickRow("Light", "Warm Noon")
        expect(meshViewLook("m1").light).toBe("warm-noon")
        const warm = top()
        // The top face faces up, N.L = sin 55: light 1.0 (clamped), 0.947, 0.604, each times the clay's grey.
        expect(Math.abs(warm.g / warm.r - (AMBIENT[1] + SUN[1] * Math.sin(55 * Math.PI / 180)))).toBeLessThan(0.03)
        expect(Math.abs(warm.b / warm.r - AMBIENT[2])).toBeLessThan(0.03)
        // The chip names the light while Lit draws with it.
        expect(getText("mesh-editor-view-chip-label")).toBe("Warm Noon")
        // A view setting: no step, the document as it was.
        expect(host.log!.getCursor()).toBe(cursor)

        // Unlit takes no light: the same pixels under Warm Noon as under Studio.
        pressKey("z", "KeyZ")
        pressKey("9", "Digit9")
        settle()
        const unlitWarm = top()
        setMeshViewLook("m1", { light: "studio" })
        settle()
        const unlitStudio = top()
        expect(`${unlitWarm.r} ${unlitWarm.g} ${unlitWarm.b}`).toBe(`${unlitStudio.r} ${unlitStudio.g} ${unlitStudio.b}`)

        pressKey("z", "KeyZ")
        pressKey("8", "Digit8")
        settle()
        const back = top()
        expect(Math.max(Math.abs(back.r - studio.r), Math.abs(back.g - studio.g), Math.abs(back.b - studio.b))).toBeLessThan(3)

        // The chip's click goes back to Studio, as it goes back to Lit.
        setMeshViewLook("m1", { light: "warm-noon" })
        settle()
        click("mesh-editor-view-chip-back")
        settle()
        expect(meshViewLook("m1").light).toBe("studio")
        expect(elementExists("mesh-editor-view-chip")).toBe(false)
        expect(boardBefore.a).toBe(255)
    })

    test("the board's preview follows the node's light", () => {
        mountBoard()
        settle()
        const grey = preview()
        expect(grey.a).toBe(255)
        expect(Math.abs(grey.r - grey.b)).toBeLessThan(4)
        setMeshViewLook("m1", { light: "warm-noon" })
        settle()
        const warm = preview()
        // A warm sun over a cool ambient: red well over blue.
        expect(warm.r - warm.b).toBeGreaterThan(30)
    })
})
