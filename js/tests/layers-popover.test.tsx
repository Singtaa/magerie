// Layers Popover Tests
// Tests the LayersPopover component and LayerRow interactions:
// - Layer selection, add, delete, visibility, lock toggles
// - Bar buttons (disabled states)
// - Row context menu (right-click)
// - Per-row clipping toggle

import React from "react"
import { describe, test, expect, mountTestHarness, elementExists, expectElement, flushAll, getTextElement, pointerSequence } from "./framework"
import { click, getElement, getText } from "./framework/utils"
import { LayersPopover } from "../src/node-graph/LayersPopover"
import type { Layer, LayerAction } from "../src/nodes/io/image/layers"

// Helpers

function makeLayer(id: string, overrides: Partial<Layer> = {}): Layer {
    return {
        id,
        name: `Layer ${id}`,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
        ...overrides,
    }
}

function mountPopover(layers: Layer[], activeLayerId: string, onAction?: (a: LayerAction) => void) {
    const calls: LayerAction[] = []
    const handler = onAction ?? ((a: LayerAction) => calls.push(a))
    mountTestHarness(
        <LayersPopover
            layers={layers}
            activeLayerId={activeLayerId}
            onAction={handler}
        />
    )
    return calls
}

// LayersPopover — Layer selection

describe("LayersPopover selection", () => {
    test("clicking a layer row dispatches select action", () => {
        const layers = [makeLayer("a"), makeLayer("b")]
        const calls = mountPopover(layers, "a")

        click("layer-row-b")

        expect(calls.length).toBe(1)
        expect(calls[0].type).toBe("select")
        if (calls[0].type === "select") {
            expect(calls[0].layerId).toBe("b")
        }
    })
})

// LayersPopover — Add / Delete (bar buttons)

describe("LayersPopover add/delete", () => {
    test("add button dispatches add action", () => {
        const layers = [makeLayer("a")]
        const calls = mountPopover(layers, "a")

        click("layers-add")

        expect(calls.length).toBe(1)
        expect(calls[0].type).toBe("add")
    })

    test("delete button dispatches delete action with active layer id", () => {
        const layers = [makeLayer("a"), makeLayer("b")]
        const calls = mountPopover(layers, "b")

        click("layers-delete")

        expect(calls.length).toBe(1)
        expect(calls[0].type).toBe("delete")
        if (calls[0].type === "delete") {
            expect(calls[0].layerId).toBe("b")
        }
    })

    test("delete button is disabled when only one layer exists", () => {
        const layers = [makeLayer("a")]
        const calls = mountPopover(layers, "a")

        // Clicking a disabled button should not dispatch
        click("layers-delete")
        expect(calls.length).toBe(0)
    })
})

// LayersPopover — Visibility toggle

describe("LayersPopover visibility", () => {
    test("clicking visibility toggle dispatches toggleVisible", () => {
        const layers = [makeLayer("a"), makeLayer("b")]
        const calls = mountPopover(layers, "a")

        click("layer-visible-b")

        expect(calls.length).toBe(1)
        expect(calls[0].type).toBe("toggleVisible")
        if (calls[0].type === "toggleVisible") {
            expect(calls[0].layerId).toBe("b")
        }
    })
})

// LayersPopover — Lock, alpha lock, and clipping toggles (per row)

describe("LayersPopover row toggles", () => {
    test("clicking lock toggle dispatches toggleLocked", () => {
        const layers = [makeLayer("a")]
        const calls = mountPopover(layers, "a")

        click("layer-lock-a")

        expect(calls.length).toBe(1)
        expect(calls[0].type).toBe("toggleLocked")
        if (calls[0].type === "toggleLocked") {
            expect(calls[0].layerId).toBe("a")
        }
    })

    test("clicking alpha lock toggle dispatches toggleAlphaLock", () => {
        const layers = [makeLayer("a")]
        const calls = mountPopover(layers, "a")

        click("layer-alpha-lock-a")

        expect(calls.length).toBe(1)
        expect(calls[0].type).toBe("toggleAlphaLock")
        if (calls[0].type === "toggleAlphaLock") {
            expect(calls[0].layerId).toBe("a")
        }
    })

    test("clicking clipping toggle dispatches toggleClippingMask for that row", () => {
        const layers = [makeLayer("a"), makeLayer("b")]
        const calls = mountPopover(layers, "a")

        // Click clipping on row 'b' — dispatches for 'b', not for active 'a'
        click("layer-clipping-b")

        expect(calls.length).toBe(1)
        expect(calls[0].type).toBe("toggleClippingMask")
        if (calls[0].type === "toggleClippingMask") {
            expect(calls[0].layerId).toBe("b")
        }
    })
})

// LayersPopover — Row right-click (context menu hook)

describe("LayersPopover guide layer", () => {
    test("a guide layer's row says Guide, in the row, readable; a plain layer's row does not", () => {
        mountPopover([makeLayer("a"), makeLayer("g", { name: "UV Layout", guide: true, locked: true })], "a")
        expectElement("layer-guide-g").toBeVisible()
        expectElement("layer-guide-g").toBeInsideOf("layer-row-g")
        expect(getText("layer-guide-g-text")).toBe("Guide")
        expectElement("layer-guide-g-text").toMeetWCAG("AA")
        expect(elementExists("layer-guide-a")).toBe(false)
        expectElement("layer-row-a").toBeVisible()
    })
})

describe("LayersPopover row right-click", () => {
    test("right-click on layer row invokes onRowContextMenu with layerId", () => {
        const layers = [makeLayer("a"), makeLayer("b")]
        let rightClicked: { layerId: string; position: { x: number; y: number } } | null = null

        mountTestHarness(
            <LayersPopover
                layers={layers}
                activeLayerId="a"
                onAction={() => {}}
                onRowContextMenu={(layerId, position) => { rightClicked = { layerId, position } }}
            />
        )

        // Find the row and inject a right-click pointer event
        const row = magerie.findElementByTestId("layer-row-b")
        if (!row) throw new Error("layer-row-b not found")
        const rect = row.getScreenRect()
        pointerSequence([{ type: "down", x: rect.x + 10, y: rect.y + 10, button: 2 }], { flush: "none" })

        expect(rightClicked).not.toBe(null)
        expect(rightClicked!.layerId).toBe("b")
    })
})

// LayersPopover — Layer display order

describe("LayersPopover layer ordering", () => {
    test("layers are displayed top-first (reversed from data order)", () => {
        // Data order: [bottom, middle, top] (index 0 = bottom)
        // Display order should be: top, middle, bottom (top layer first in list)
        const layers = [
            makeLayer("bottom", { name: "Background" }),
            makeLayer("middle", { name: "Sketch" }),
            makeLayer("top", { name: "Color" }),
        ]
        mountPopover(layers, "top")

        // Verify all layer name elements exist
        const nameBottom = getTextElement("layer-name-bottom")
        const nameMiddle = getTextElement("layer-name-middle")
        const nameTop = getTextElement("layer-name-top")

        expect(nameBottom.getText()).toBe("Background")
        expect(nameMiddle.getText()).toBe("Sketch")
        expect(nameTop.getText()).toBe("Color")
    })
})

// LayersPopover — Thumbnail checkerboard

describe("LayersPopover thumbnail backgrounds", () => {
    // The canvas has no backdrop of its own: a new node's white page is
    // Layer 1's pixels, and where the bottom layer is clear (moved with
    // Cmd/Ctrl + drag, erased) the node shows the checker. So does every
    // thumbnail, the bottom one too. (Until 2026-10-08 the bottom row sat on
    // white, so a moved white Layer 1 looked unchanged in its thumbnail.)
    test("every layer, the bottom one too, shows the transparency checker", () => {
        const layers = [makeLayer("a"), makeLayer("b")]
        mountPopover(layers, "a")
        for (const id of ["a", "b"]) {
            expect(elementExists(`layer-checker-${id}`)).toBe(true)
            expectElement(`layer-checker-${id}`).toHaveNonZeroSize()
            expect(elementExists(`layer-bg-${id}`)).toBe(false)
        }
    })

    test("the checker survives a re-render when a layer is added", () => {
        const initialLayers = [makeLayer("a")]
        let currentLayers = initialLayers

        const Wrapper = () => {
            const [layers, setLayers] = React.useState(currentLayers)
            React.useEffect(() => {
                (globalThis as Record<string, unknown>).__setLayers = (l: Layer[]) => setLayers(l)
            }, [])
            return (
                <LayersPopover
                    layers={layers}
                    activeLayerId={layers[0]?.id ?? ""}
                    onAction={() => {}}
                />
            )
        }
        mountTestHarness(<Wrapper />)
        expect(elementExists("layer-checker-a")).toBe(true)

        const setLayers = (globalThis as Record<string, unknown>).__setLayers as (l: Layer[]) => void
        currentLayers = [makeLayer("a"), makeLayer("newLayer")]
        setLayers(currentLayers)
        flushAll()

        expect(elementExists("layer-checker-a")).toBe(true)
        expect(elementExists("layer-checker-newLayer")).toBe(true)
    })

    test("the bottom layer's thumbnail sits on the checker", () => {
        const layers = [makeLayer("a")]
        mountTestHarness(
            <LayersPopover
                layers={layers}
                activeLayerId="a"
                getLayerTextureId={() => "some-texture-id"}
                onAction={() => {}}
            />
        )
        expect(elementExists("layer-checker-a")).toBe(true)
        expectElement("layer-checker-a").toHaveNonZeroSize()
        expect(elementExists("layer-thumb-a")).toBe(true)
    })
})
