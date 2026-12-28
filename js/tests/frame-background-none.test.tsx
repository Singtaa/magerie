// A Frame's background can be None (hero-video prep, 5 Oct).
//
// The Color tab's picker had no alpha, so a Frame could only render on an
// opaque background: on a Video Timeline lane its shapes arrived as a white
// square over the footage below. The shared ColorPickerPanel now takes an
// optional None swatch (Figma's "remove fill"); the Frame passes it, stores
// "transparent" (which the raster already draws as no fill, pinned in
// vector-frame-raster), and the pill swatch shows the red no-colour strike.

import React from "react"
import { describe, test, expect, mountTestHarness, mountWithProviders, flushAll, click, elementExists, expectElement, auditLayout } from "./framework"
import { NodeGraphWithProviders, selectNode } from "./node-graph-utils"
import { ColorPickerPanel, AppOverlayProvider } from "../src/components"
import { isTransparentColor } from "../src/node-graph/frame/VectorFrameNode"
import type { NodeGraphAction, Graph } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"

function frame(bg?: string): GraphNode {
    return {
        id: "vf1", type: "vectorFrame", x: 100, y: 100, label: "Disk",
        inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        width: 300, height: 300, params: { width: 300, height: 300, ...(bg ? { backgroundColor: bg } : {}) },
    }
}

function bgWrites(log: NodeGraphAction[]) {
    return log.filter(a => a.type === "paramChange" && a.paramKey === "backgroundColor") as Array<{ value: unknown; interim?: boolean }>
}

function mount(bg: string | undefined, log: NodeGraphAction[]) {
    const graph: Graph = { nodes: [frame(bg)], connections: [], annotations: { strokes: [], paths: [] } }
    magerie.setWindowSize?.(1000, 800)
    mountTestHarness(
        <AppOverlayProvider>
            <NodeGraphWithProviders initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" />
        </AppOverlayProvider>,
    )
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
}

describe("isTransparentColor", () => {
    test("zero alpha in the forms the app writes; anything opaque is not", () => {
        for (const c of ["transparent", "Transparent", "#fff0", "#ffffff00", " #12345600 "]) expect(isTransparentColor(c)).toBe(true)
        for (const c of ["#ffffff", "#fff", "#ffffffff", "#ffffff80", "red"]) expect(isTransparentColor(c)).toBe(false)
    })
})

describe("ColorPickerPanel None swatch", () => {
    test("absent unless the caller offers it", () => {
        mountWithProviders(<ColorPickerPanel testID="cp" color="#336699" onChangeEnd={() => {}} onClose={() => {}} />)
        flushAll()
        expect(elementExists("cp-none")).toBe(false)
    })

    test("offered: pressing it calls onNone, and the row shows with no recents", () => {
        let nones = 0
        mountWithProviders(<ColorPickerPanel testID="cp" color="#336699" onChangeEnd={() => {}} onClose={() => {}} onNone={() => { nones++ }} />)
        flushAll()
        expectElement("cp-none").toBeVisible()
        expectElement("cp-none").toBeInsideOf("cp-recents")
        click("cp-none")
        expect(nones).toBe(1)
    })
})

describe("Frame Color tab: None background", () => {
    test("None stores transparent (one committed write) and the pill swatch shows the strike", () => {
        const log: NodeGraphAction[] = []
        mount(undefined, log)
        expect(elementExists("vector-frame-color-none-vf1")).toBe(false)
        click("vector-frame-tab-color-vf1")
        flushAll()
        expectElement("vector-frame-color-picker-vf1-none").toBeVisible()
        expect(auditLayout("vector-frame-color-picker-vf1").filter(i => i.severity === "error")).toHaveLength(0)
        click("vector-frame-color-picker-vf1-none")
        flushAll()
        const w = bgWrites(log)
        expect(w.length).toBe(1)
        expect(w[0].value).toBe("transparent")
        expect(w[0].interim).toBe(false)
        expectElement("vector-frame-color-none-vf1").toBeInsideOf("vector-frame-tab-color-vf1")
    })

    test("from no background, picking a colour writes an opaque hex", () => {
        const log: NodeGraphAction[] = []
        mount("transparent", log)
        expectElement("vector-frame-color-none-vf1").toHaveNonZeroSize()
        click("vector-frame-tab-color-vf1")
        flushAll()
        expect(elementExists("vector-frame-color-picker-vf1-none")).toBe(true)
        click("vector-frame-color-picker-vf1-hsv-sv-area")
        flushAll()
        const w = bgWrites(log)
        expect(w.length > 0).toBe(true)
        const last = String(w[w.length - 1].value)
        expect(/^#[0-9a-f]{6}$/i.test(last)).toBe(true)
        expect(isTransparentColor(last)).toBe(false)
    })
})
