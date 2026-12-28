// A brush's Backdrop: what its thumbnail and
// preview show the stroke on, a per-brush setting saved with the brush,
// custom brushes included. Absent = the default for its effect (plain; paint
// for a brush that lays no paint of its own; dusk for one that adds light).
// The Blender has Paint by its recipe, not by a case in the renderer.

import React, { useCallback, useRef } from "react"
import {
    describe, describeIf, test, expect, mountTestHarness, advanceFrames, click, flushAll, elementExists,
    expectElement, auditLayout, repoPath,
} from "./framework"
import { View } from "magerie-react"
import {
    NodeGraph, createGraphNode, generateAutoPreview, getBrushThumbnail, previewBackdropFor, resolvePickerBrushThumbnail,
    type Graph, type NodeGraphAction,
} from "../src/node-graph"
import { BRUSH_CATEGORIES, categoryParams } from "../src/brush-simple"
import { brushDefinitionToSettings, type BrushPreset } from "../src/brush-library"
import { createDefaultBrushDefinition, brushThumbnailLook, type BrushDefinition, type BrushGPU, type BrushPreviewBackdrop } from "../src/brush"
import { getMalSingleton } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"
import { isGPUAvailable } from "../src/pipeline"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"

const recipe = (id: string) => categoryParams(BRUSH_CATEGORIES.find(c => c.id === id)!) as unknown as BrushDefinition
const settingsOf = (def: BrushDefinition, size = 10) => {
    const s = brushDefinitionToSettings(def, size, { r: 0, g: 0, b: 0 }, 1)
    return def.shapeAssetPath ? { ...s, shapeTexturePath: repoPath(def.shapeAssetPath) } : s
}

describe("Backdrop: the setting decides, absent falls back to the effect", () => {
    test("a backdrop is one of three grounds, never a blend mode (#926 A3)", () => {
        // Two continuation lines of BrushBlendMode's union once sat under
        // BrushPreviewBackdrop's first line, so the type took seven blend
        // modes. tests-tsc fails if this line typechecks again.
        // @ts-expect-error softLight is a blend mode, not a ground
        const stray: BrushPreviewBackdrop = "softLight"
        const grounds: BrushPreviewBackdrop[] = ["plain", "paint", "dusk"]
        expect(grounds.includes(stray)).toBe(false)
        expect(previewBackdropFor(settingsOf({ ...createDefaultBrushDefinition(), previewBackdrop: "dusk" }))).toBe("dusk")
    })

    test("absent: plain for most, paint for an all-water mover, dusk for added light", () => {
        const base = createDefaultBrushDefinition()
        expect(previewBackdropFor(settingsOf(base))).toBe("plain")
        expect(previewBackdropFor(settingsOf({ ...base, dilution: 1, pull: 0.5 }))).toBe("paint")
        expect(previewBackdropFor(settingsOf({ ...base, blendMode: "add" }))).toBe("dusk")
    })

    test("a brush's own backdrop wins over its effect, either way", () => {
        const base = createDefaultBrushDefinition()
        expect(previewBackdropFor(settingsOf({ ...base, previewBackdrop: "paint" }))).toBe("paint")
        expect(previewBackdropFor(settingsOf({ ...base, dilution: 1, pull: 0.5, previewBackdrop: "plain" }))).toBe("plain")
    })

    test("Blender and Glow carry theirs in the recipe; a chip switch clears it", () => {
        expect(recipe("blender").previewBackdrop).toBe("paint")
        expect(recipe("glow").previewBackdrop).toBe("dusk")
        const pencil = categoryParams(BRUSH_CATEGORIES.find(c => c.id === "pencil")!)
        expect(Object.prototype.hasOwnProperty.call(pencil, "previewBackdrop")).toBe(true)
        expect(pencil.previewBackdrop).toBe(undefined)
    })
})

describeIf(isGPUAvailable(), "Backdrop: previews and thumbnails follow it", () => {
    const read = (tex: string) => { const rb = magerie.gpu!.readbackTexture(tex)!; magerie.gpu!.releaseTexture(tex); return rb }
    const gpu = () => magerie.gpu! as unknown as BrushGPU & typeof magerie.gpu

    test("a custom Pencil set to Paint previews on the colour bands; on Plain, on white", () => {
        const pencil = recipe("pencil")
        const W = 160, H = 110
        // The first band's column, far from where the zigzag starts.
        const x = Math.round(W * 0.28), y = 4
        const at = (rb: { data: Uint8Array; width: number }) => { const i = (y * rb.width + x) * 4; return [rb.data[i], rb.data[i + 1], rb.data[i + 2]] }
        const plain = at(read(generateAutoPreview(gpu(), W, H, settingsOf({ ...pencil, previewBackdrop: "plain" }))!))
        const paint = at(read(generateAutoPreview(gpu(), W, H, settingsOf({ ...pencil, previewBackdrop: "paint" }))!))
        expect(plain.join(",")).toBe("255,255,255")
        // The amber band: red well above blue.
        expect(paint[0] - paint[2]).toBeGreaterThan(60)
        // Left of the bands, the chosen dark ground (not white paper).
        const groundRb = read(generateAutoPreview(gpu(), W, H, settingsOf({ ...pencil, previewBackdrop: "paint" }))!)
        const g = (y * groundRb.width + 2) * 4
        expect(Math.max(groundRb.data[g], groundRb.data[g + 1], groundRb.data[g + 2])).toBeLessThan(24)
    })

    test("picking a backdrop regenerates the thumbnail (a new cache entry)", () => {
        const def = { ...recipe("pencil") }
        const preset = (b?: "plain" | "paint"): BrushPreset => ({ id: "node:bd", name: "Mine", definition: { ...def, previewBackdrop: b } } as unknown as BrushPreset)
        const a = getBrushThumbnail(gpu(), preset("plain"))
        const b = getBrushThumbnail(gpu(), preset("paint"))
        expect(a ? "plain rendered" : "none").toBe("plain rendered")
        expect(b ? "paint rendered" : "none").toBe("paint rendered")
        expect(a === b).toBe(false)
    })

    test("the picker draws a Plain thumbnail as a white mask, any other as a picture", () => {
        const def = { ...recipe("pencil") }
        const preset = (b: "plain" | "paint"): BrushPreset => ({ id: `node:look-${b}`, name: "Mine", definition: { ...def, previewBackdrop: b } } as unknown as BrushPreset)
        const plain = getBrushThumbnail(gpu(), preset("plain"))!
        const paint = getBrushThumbnail(gpu(), preset("paint"))!
        expect(JSON.stringify(brushThumbnailLook(plain))).toBe(JSON.stringify({ luminanceAsAlpha: true, tintColor: "#ffffff" }))
        expect(JSON.stringify(brushThumbnailLook(paint))).toBe("{}")
        // The picture is the scene: the band colour shows, not a mask's grey.
        const rb = read(paint)
        const x = Math.round(rb.width * 0.28), i = (2 * rb.width + x) * 4
        expect(rb.data[i] - rb.data[i + 2]).toBeGreaterThan(60)
    })

    test("baked Library thumbnails: Blender and Glow are pictures, Pencil a mask", () => {
        const presets = getMalBrushPresets(getMalSingleton()!)
        const look = (name: string) => {
            const p = presets.find(x => x.name === name)!
            const tex = resolvePickerBrushThumbnail(p)
            expect(tex ? `${name} resolved` : `${name} none`).toBe(`${name} resolved`)
            return brushThumbnailLook(tex!).luminanceAsAlpha ? "mask" : "picture"
        }
        expect(look("Pencil")).toBe("mask")
        expect(look("Blender")).toBe("picture")
        expect(look("Glow")).toBe("picture")
    })
})

// The Brush node's Backdrop row

const emptyRegistry = new CommandRegistry<{}>()
type ParamChange = Extract<NodeGraphAction, { type: "paramChange" }>

function Harness({ actions, params }: { actions: NodeGraphAction[]; params?: Record<string, unknown> }) {
    const initialGraph = useRef<Graph>({
        nodes: [createGraphNode({ type: "brush", x: 200, y: 100, id: "brush1", params: {
            ...createDefaultBrushDefinition(), shapeAssetPath: undefined, grainAssetPath: undefined, uiMode: "advanced", ...params,
        } })],
        connections: [],
    }).current
    const onAction = useCallback((a: NodeGraphAction) => { actions.push(a) }, [actions])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 800, height: 1200 }}>
                    <NodeGraph initialGraph={initialGraph} onAction={onAction} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

describe("Backdrop row in the Brush node", () => {
    test("the Shape section shows the swatches, the effect's default selected; a pick writes the brush", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(<Harness actions={actions} />)
        advanceFrames(2)
        click("brush-section-shape-brush1")
        advanceFrames(2)
        for (const b of ["plain", "paint", "dusk"]) {
            expectElement(`brush-backdrop-brush1-${b}`).toBeVisible()
            expectElement(`brush-backdrop-brush1-${b}`).toBeInsideOf("node-brush1")
        }
        expectElement("brush-backdrop-brush1").toMeetWCAG("AA")
        expect(auditLayout("brush-backdrop-brush1").filter(i => i.severity === "error").map(i => i.message)).toEqual([])

        actions.length = 0
        expect(click("brush-backdrop-brush1-paint")).toBe(true)
        flushAll()
        const writes = actions.filter((a): a is ParamChange => a.type === "paramChange" && a.paramKey === "previewBackdrop")
        expect(writes.map(w => w.value)).toEqual(["paint"])
    })

    test("the selected swatch is the brush's own backdrop, not the effect's; re-picking it writes nothing", () => {
        const actions: NodeGraphAction[] = []
        // An all-water mover would default to Paint; this one chose Plain.
        mountTestHarness(<Harness actions={actions} params={{ dilution: 1, pull: 0.5, previewBackdrop: "plain" }} />)
        advanceFrames(2)
        click("brush-section-shape-brush1")
        advanceFrames(2)
        expect(elementExists("brush-backdrop-brush1-plain-selected")).toBe(true)
        expect(elementExists("brush-backdrop-brush1-paint-selected")).toBe(false)
        // Liveness: the swatch takes the click (the paint one writes).
        actions.length = 0
        click("brush-backdrop-brush1-plain")
        flushAll()
        expect(actions.filter(a => a.type === "paramChange").length).toBe(0)
        click("brush-backdrop-brush1-paint")
        flushAll()
        expect(actions.filter(a => a.type === "paramChange").length).toBe(1)
    })

    test("absent: the effect's default is the one selected", () => {
        mountTestHarness(<Harness actions={[]} params={{ dilution: 1, pull: 0.5 }} />)
        advanceFrames(2)
        click("brush-section-shape-brush1")
        advanceFrames(2)
        expect(elementExists("brush-backdrop-brush1-paint-selected")).toBe(true)
    })
})
