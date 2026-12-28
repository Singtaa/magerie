// ActionBar UI - the bottom-center slot bar.
//
// Phase 1 renders filled node-group slots only (assigned via Cmd+#). Each chip
// shows its recall key (1..9,0) and the group's item count, and clicking it
// recalls the slot (mouse parity with the number keys). The bar is absent when
// no slots are filled.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, expectElement, auditLayout, click, hover, getText, primaryModifier, hoverAt } from "./framework"
import { NodeGraphWithProviders, getNodeGraphDebugState, getActionBarState, selectNodes, clearSelection, deleteSelected, isNodeSelected } from "./node-graph-utils"
import { DWELL_DEFAULT_MS } from "../src/tooltip"
import { InternalDragProvider, useInternalDrag, type InternalDragContextValue } from "../src/context"
import { ContextMenuProvider } from "../src/components"
import { createEmptyActionBar } from "../src/action-bar"
import { refToString } from "../src/assets"
import { ActionLog } from "../src/actions"
import type { Graph } from "../src/node-graph/types"

const CMD = primaryModifier()

/** Raise the bar: the pointer in its reveal zone at the window's bottom, just
 *  left of it (no slot hovered), past the dwell and the slide. */
function pointerNearBar(): void {
    const bar = magerie.findElementByTestId("action-bar")!.getScreenRect()
    const box = magerie.findElementByTestId("action-bar-container")!.getScreenRect()
    hoverAt(bar.x - 20, box.y + box.height - 8)
    flushAll()
    magerie.advanceTime(200)
    flushAll()
    magerie.advanceTime(300)
    advanceFrames(2)
}

/** Cmd+<digit> assigns the current selection to that key's slot. */
function assignSlotViaKey(digit: number): void {
    magerie.injectKey(String(digit), `Digit${digit}`, { modifiers: CMD })
    flushAll()
}

function createGraph(): Graph {
    return {
        nodes: [
            {
                id: "node-a", type: "noise", x: 50, y: 50, width: 160, height: 80, label: "A",
                inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }],
            },
            {
                id: "node-b", type: "filter", x: 300, y: 50, width: 160, height: 80, label: "B",
                inputs: [{ id: "in", name: "Input", type: "image" }], outputs: [{ id: "out", name: "Output", type: "image" }],
            },
        ],
        connections: [],
    }
}

describe("ActionBar UI - node-group chips", () => {
    // One rule, bound or not. The empty bar is there, down, until a rest at
    // the bottom raises it (the older "nothing bound, no bar" rule is gone;
    // action-bar-look pins the rise).
    test("with no slots filled the bar is there but down", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()
        expect(magerie.findElementByTestId("action-bar-container")).toBeDefined()
        expectElement("action-bar").not.toBeVisible()
    })

    test("assigning a node group shows a chip with the recall key and item count", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNodes(["node-a", "node-b"])
        assignSlotViaKey(1) // Cmd+1 -> slot 0 (key "1")
        pointerNearBar()

        expectElement("action-bar-container").toBeVisible()
        expectElement("action-bar-slot-0").toBeVisible()
        expect(getText("action-bar-slot-0-key")).toBe("1")
        expect(getText("action-bar-slot-0-count")).toBe("2")
    })

    test("a chip appears at the slot matching the assign key (Cmd+2 -> slot 1)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNodes(["node-a"])
        assignSlotViaKey(2)
        pointerNearBar()

        expectElement("action-bar-slot-1").toBeVisible()
        expect(getText("action-bar-slot-1-key")).toBe("2")
        expect(getText("action-bar-slot-1-count")).toBe("1")
        // Slot 0 keeps its place as an empty keycap (AB-10): no chip content.
        expectElement("action-bar-slot-0").toBeVisible()
        expect(magerie.findElementByTestId("action-bar-slot-0-count")).toBeUndefined()
    })

    test("clicking a chip recalls the slot (restores the selection)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNodes(["node-a", "node-b"])
        assignSlotViaKey(1)
        clearSelection()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([])

        pointerNearBar()
        click("action-bar-slot-0")
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds.sort()).toEqual(["node-a", "node-b"])
    })

    test("layout audit stays clean with a chip present", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()

        selectNodes(["node-a"])
        assignSlotViaKey(1)
        pointerNearBar()

        expectElement("action-bar-slot-0").toBeVisible()
        expect(auditLayout("action-bar", { checkContrast: false }).filter(i => i.severity === "error")).toHaveLength(0)
    })
})

// Color drag-and-drop onto the bar (#256 Phase 2C)
// The bar registers itself as an internal-drag drop zone, reveals empty slots
// while a color/brush drag is active, and assigns the dropped color to the slot
// under the cursor. Driven through the InternalDrag substrate via a probe (the
// swatch source is exercised in the live app; here we drive the context directly).

describe("ActionBar UI - color drag-and-drop", () => {
    /** The bar fades in (120 ms) once a drag reveals it. */
    function settleFade(): void {
        magerie.advanceTime(300)
        advanceFrames(2)
    }

    function mountWithDrag(graph: Graph): () => InternalDragContextValue {
        let ctx: InternalDragContextValue | null = null
        function Probe() {
            ctx = useInternalDrag()
            return null
        }
        mountTestHarness(
            <InternalDragProvider>
                <Probe />
                <NodeGraphWithProviders initialGraph={graph} />
            </InternalDragProvider>,
        )
        magerie.flushLayout()
        return () => ctx!
    }

    test("an active color drag reveals all 10 empty slots as drop targets", () => {
        const ctx = mountWithDrag(createGraph())
        // No filled slots and no drag: the bar is down.
        expectElement("action-bar").not.toBeVisible()

        ctx().startDrag({ kind: "color", color: { r: 0.1, g: 0.2, b: 0.3 } }, 0, 0)
        flushAll()
        settleFade()

        expectElement("action-bar-container").toBeVisible()
        expectElement("action-bar-slot-0").toBeVisible()
        expectElement("action-bar-slot-9").toBeVisible()
    })

    test("dropping a color over a slot assigns a color slot there", () => {
        const ctx = mountWithDrag(createGraph())
        ctx().startDrag({ kind: "color", color: { r: 0.1, g: 0.2, b: 0.3 } }, 0, 0)
        flushAll()
        settleFade()

        const rect = magerie.findElementByTestId("action-bar-slot-2")!.getScreenRect()
        ctx().notifyDrop(rect.x + rect.width / 2, rect.y + rect.height / 2)
        flushAll()

        const slots = getActionBarState().slots
        expect(slots[2]?.kind).toBe("color")
        expect(slots[2]?.color).toEqual({ r: 0.1, g: 0.2, b: 0.3 })
        // Drag ended → reveal collapsed, but the now-filled color slot remains.
        expectElement("action-bar-slot-2").toBeVisible()
    })

    test("dropping a brush over a slot assigns a brush slot there", () => {
        const ctx = mountWithDrag(createGraph())
        ctx().startDrag({ kind: "brush", presetId: "builtin:ink" }, 0, 0)
        flushAll()

        const rect = magerie.findElementByTestId("action-bar-slot-3")!.getScreenRect()
        ctx().notifyDrop(rect.x + rect.width / 2, rect.y + rect.height / 2)
        flushAll()

        const slots = getActionBarState().slots
        expect(slots[3]?.kind).toBe("brush")
        expect(slots[3]?.presetId).toBe("builtin:ink")
    })

    test("releasing off the bar leaves the slots unchanged", () => {
        const ctx = mountWithDrag(createGraph())
        ctx().startDrag({ kind: "color", color: { r: 1, g: 0, b: 0 } }, 0, 0)
        flushAll()
        // Drop far away from the bar → no zone catches it.
        expect(ctx().notifyDrop(5, 5)).toBe(false)
        flushAll()
        expect(getActionBarState().slots.every(s => s == null)).toBe(true)
    })

    test("dropping an Omni-Library brush (assetRef) over a slot stores the assetRef", () => {
        const ctx = mountWithDrag(createGraph())
        ctx().startDrag({ kind: "brush", assetRef: { kind: "mal", id: "charcoal" } }, 0, 0)
        flushAll()

        const rect = magerie.findElementByTestId("action-bar-slot-5")!.getScreenRect()
        ctx().notifyDrop(rect.x + rect.width / 2, rect.y + rect.height / 2)
        flushAll()

        const slots = getActionBarState().slots
        expect(slots[5]?.kind).toBe("brush")
        expect(slots[5]?.assetRef).toEqual({ kind: "mal", id: "charcoal" })
        expect(slots[5]?.presetId).toBeUndefined()
    })
})

// Omni drag-to-board (#259 Part A)
// An Omni Menu item dragged onto the board instantiates at the drop point. The
// Board registers as the substrate's bounds-less FALLBACK zone, so the Action
// Bar (a bounded zone) gets first crack: a brush dropped on the bar fills a
// slot, while a node dropped anywhere — including over the bar, which declines
// it — falls through to the board. The drag *gesture* (pointer capture on a
// View source) isn't unit-testable without an Omni gesture harness; here we
// drive the substrate directly to verify the drop-routing + instantiation.
describe("Omni drag-to-board (#259)", () => {
    function mountOmni(graph: Graph, initialActionBar?: import("../src/action-bar").ActionBarData): () => InternalDragContextValue {
        let ctx: InternalDragContextValue | null = null
        function Probe() {
            ctx = useInternalDrag()
            return null
        }
        mountTestHarness(
            <InternalDragProvider>
                <Probe />
                <NodeGraphWithProviders initialGraph={graph} initialActionBar={initialActionBar} />
            </InternalDragProvider>,
        )
        magerie.flushLayout()
        return () => ctx!
    }

    test("dragging an Omni node onto the board instantiates it at the drop point", () => {
        const ctx = mountOmni(createGraph())
        expect(getNodeGraphDebugState().selectedNodeIds).toHaveLength(0)

        ctx().startDrag({ kind: "omni", action: { type: "addNode", nodeType: "noise" } }, 0, 0)
        flushAll()
        // Drop on open board, off any bar.
        ctx().notifyDrop(220, 240)
        flushAll()

        // A new node was created + auto-selected; the originals are untouched.
        const sel = getNodeGraphDebugState().selectedNodeIds
        expect(sel).toHaveLength(1)
        expect(["node-a", "node-b"]).not.toContain(sel[0])
        // It dropped at the cursor: its on-screen center sits near the drop point.
        const rect = magerie.findElementByTestId(`node-${sel[0]}`)!.getScreenRect()
        expect(Math.abs(rect.x + rect.width / 2 - 220)).toBeLessThan(60)
        expect(Math.abs(rect.y + rect.height / 2 - 240)).toBeLessThan(60)
    })

    test("the board declines color and preset-only brush drops (no node spawned)", () => {
        const ctx = mountOmni(createGraph())

        // A color released on open board → declined (Color Drop owns colors;
        // the board only instantiates omni actions / assetRef brushes).
        ctx().startDrag({ kind: "color", color: { r: 0.2, g: 0.4, b: 0.6 } }, 0, 0)
        flushAll()
        ctx().notifyDrop(220, 240)
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toHaveLength(0)

        // A Brush-picker brush (presetId, no assetRef) released on the board →
        // declined; only an Omni-Library assetRef brush instantiates a node.
        ctx().startDrag({ kind: "brush", presetId: "builtin:ink" }, 0, 0)
        flushAll()
        ctx().notifyDrop(220, 240)
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toHaveLength(0)
    })

    test("an Omni node dropped over the Action Bar is declined and instantiates on the board behind it", () => {
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
        const ctx = mountOmni(createGraph(), bar)

        ctx().startDrag({ kind: "omni", action: { type: "addNode", nodeType: "noise" } }, 0, 0)
        flushAll()
        const slotRect = magerie.findElementByTestId("action-bar-slot-0")!.getScreenRect()
        ctx().notifyDrop(slotRect.x + slotRect.width / 2, slotRect.y + slotRect.height / 2)
        flushAll()

        // The bar declined the omni payload → the filled slot is unchanged…
        expect(getActionBarState().slots[0]?.kind).toBe("color")
        // …and the node was created on the board (fallback) instead.
        const sel = getNodeGraphDebugState().selectedNodeIds
        expect(sel).toHaveLength(1)
        expect(["node-a", "node-b"]).not.toContain(sel[0])
    })
})

// Brush chip thumbnail (#256 Phase 4c)
// A brush slot stores only a preset id; the chip resolves it to a GPU stroke
// thumbnail via the App-provided resolver. `magerie.gpu` is mocked in tests, so
// a fake resolver stands in for getBrushThumbnail. When nothing resolves (no
// resolver / unready preset) the chip shows a generic brush icon instead.

describe("ActionBar UI - brush chip thumbnail", () => {
    function brushBarAt(index: number, presetId: string) {
        const bar = createEmptyActionBar()
        bar.slots[index] = { kind: "brush", presetId }
        return bar
    }

    test("renders the resolved thumbnail image when a resolver returns a texture", () => {
        const resolve = (id: string) => (id === "builtin:ink" ? "fake-tex-id" : undefined)
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={brushBarAt(4, "builtin:ink")}
                resolveBrushThumbnail={resolve}
            />,
        )
        magerie.flushLayout()
        pointerNearBar()

        // Chip present at the seeded slot (index 4 → key "5"), showing the
        // thumbnail image and not the fallback icon.
        expectElement("action-bar-slot-4").toBeVisible()
        expect(getText("action-bar-slot-4-key")).toBe("5")
        expectElement("action-bar-slot-4-brush-thumb").toBeVisible()
        expect(magerie.findElementByTestId("action-bar-slot-4-brush-fallback")).toBeUndefined()
    })

    test("resolves an Omni-Library brush slot (assetRef) to a thumbnail", () => {
        // assetRef brushes have no presetId — the chip hands the ref to the
        // resolver as the second arg (#259). A fake resolver stands in for the
        // App's library resolution (real getBrushThumbnail needs a live gpu).
        const resolve = (presetId: string, assetRef?: { kind: string; id?: string }) =>
            (!presetId && assetRef?.kind === "mal" && assetRef.id === "charcoal" ? "fake-asset-tex" : undefined)
        const bar = createEmptyActionBar()
        bar.slots[6] = { kind: "brush", assetRef: { kind: "mal", id: "charcoal" } }
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={bar}
                resolveBrushThumbnail={resolve}
            />,
        )
        magerie.flushLayout()
        pointerNearBar()

        expectElement("action-bar-slot-6-brush-thumb").toBeVisible()
        expect(magerie.findElementByTestId("action-bar-slot-6-brush-fallback")).toBeUndefined()
    })

    test("falls back to the brush icon when the resolver yields no texture", () => {
        // A resolver that can't resolve the preset yet (e.g. a node brush whose
        // shape texture isn't ready) → fallback icon, no image.
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={brushBarAt(4, "node:missing")}
                resolveBrushThumbnail={() => undefined}
            />,
        )
        magerie.flushLayout()
        pointerNearBar()

        expectElement("action-bar-slot-4").toBeVisible()
        expectElement("action-bar-slot-4-brush-fallback").toBeVisible()
        expect(magerie.findElementByTestId("action-bar-slot-4-brush-thumb")).toBeUndefined()
    })

    test("falls back to the brush icon when no resolver is wired (standalone)", () => {
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={brushBarAt(0, "builtin:ink")}
            />,
        )
        magerie.flushLayout()
        pointerNearBar()

        expectElement("action-bar-slot-0-brush-fallback").toBeVisible()
        expect(magerie.findElementByTestId("action-bar-slot-0-brush-thumb")).toBeUndefined()
    })

    test("layout audit stays clean with a brush thumbnail chip present", () => {
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={brushBarAt(4, "builtin:ink")}
                resolveBrushThumbnail={() => "fake-tex-id"}
            />,
        )
        magerie.flushLayout()
        pointerNearBar()

        expectElement("action-bar-slot-4-brush-thumb").toBeVisible()
        expect(auditLayout("action-bar", { checkContrast: false }).filter(i => i.severity === "error")).toHaveLength(0)
    })
})

// Right-click → Clear (#256)
// The only way to empty a color/brush slot (Cmd+# only assigns node-group /
// lasso). Right-click a chip → a one-item "Clear" menu → the slot empties.
// Needs a ContextMenuProvider ancestor to surface the menu.

describe("ActionBar UI - clear slot (right-click)", () => {
    function colorBar(index: number) {
        const bar = createEmptyActionBar()
        bar.slots[index] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
        return bar
    }

    test("a colour slot's tooltip names its colour; the compact cell has no name line", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={colorBar(2)} />)
        magerie.flushLayout()
        pointerNearBar()
        expectElement("action-bar-slot-2-swatch").toBeVisible()
        expect(magerie.findElementByTestId("action-bar-slot-2-name")).toBeUndefined()
        hover("action-bar-slot-2")
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expectElement("tooltip").toBeVisible()
        expect(getText("tooltip-title")).toBe("Color #FF0000")
    })

    test("right-clicking a chip opens a Clear menu that empties the slot", () => {
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={colorBar(2)} />
            </ContextMenuProvider>,
        )
        magerie.flushLayout()
        pointerNearBar()
        expectElement("action-bar-slot-2").toBeVisible()

        // Right-click (button 2) the chip → the Clear menu opens.
        const rect = magerie.findElementByTestId("action-bar-slot-2")!.getScreenRect()
        magerie.injectClick(rect.x + rect.width / 2, rect.y + rect.height / 2, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)
        expectElement("context-menu").toBeVisible()

        // Select "Clear" (the only item): the slot empties, its swatch gone
        // and an empty cell in its place.
        expect(magerie.findElementByTestId("action-bar-slot-2-swatch")).toBeDefined()
        magerie.injectClickOnElement("context-menu-item-0")
        flushAll()
        expect(getActionBarState().slots[2]).toBe(null)
        expect(magerie.findElementByTestId("action-bar-slot-2-swatch")).toBeUndefined()
        expectElement("action-bar-slot-2-key").toBeVisible()
        expectElement("action-bar-slot-2-chip").toBeVisible()
    })

    test("left-clicking a chip still recalls and does not open the Clear menu", () => {
        // Guards against the right-click wiring stealing the normal recall press.
        let recalled: { r: number; g: number; b: number } | null = null
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders
                    initialGraph={createGraph()}
                    initialActionBar={colorBar(2)}
                    onRecallColor={(c) => { recalled = c }}
                />
            </ContextMenuProvider>,
        )
        magerie.flushLayout()

        pointerNearBar()
        click("action-bar-slot-2") // left-click (button 0)
        flushAll()
        expect(recalled).toEqual({ r: 1, g: 0, b: 0 })
        expect(magerie.findElementByTestId("context-menu")).toBeUndefined()
        // Slot is unchanged (recall doesn't clear).
        expect(getActionBarState().slots[2]?.kind).toBe("color")
    })
})

// Active-brush highlight (#256)
// The brush slot holding the active brush tool's current preset gets an accent
// ring. Driven by activeBrushPresetId (App-gated on a brush tool being active).

describe("ActionBar UI - active brush highlight", () => {
    function twoBrushBar() {
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "brush", presetId: "builtin:ink" }
        bar.slots[1] = { kind: "brush", presetId: "builtin:pencil" }
        return bar
    }

    test("rings the brush slot matching the active brush preset, not the others", () => {
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={twoBrushBar()}
                activeBrushPresetId="builtin:ink"
            />,
        )
        magerie.flushLayout()

        // Active brush gets a subtle accent background wash, drawn as an absolute
        // overlay behind the content (transparent center, so assert presence +
        // size rather than center visibility).
        expectElement("action-bar-slot-0-active").toHaveNonZeroSize()
        expect(magerie.findElementByTestId("action-bar-slot-1-active")).toBeUndefined()
    })

    test("no highlight when no brush tool is active (activeBrushPresetId undefined)", () => {
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={twoBrushBar()}
            />,
        )
        magerie.flushLayout()

        expect(magerie.findElementByTestId("action-bar-slot-0-active")).toBeUndefined()
        expect(magerie.findElementByTestId("action-bar-slot-1-active")).toBeUndefined()
    })

    // #259: an Omni-Library brush slot stores an assetRef (no presetId). Recall
    // installs the assetRef-derived id as the active preset (cross-library →
    // refToString), so the highlight gate must match on the assetRef too.
    test("rings an assetRef brush slot when it is the active brush", () => {
        const bar = createEmptyActionBar()
        const ref = { kind: "mal", id: "charcoal" } as const
        bar.slots[2] = { kind: "brush", assetRef: ref }
        mountTestHarness(
            <NodeGraphWithProviders
                initialGraph={createGraph()}
                initialActionBar={bar}
                activeBrushPresetId={refToString(ref)}
            />,
        )
        magerie.flushLayout()

        expectElement("action-bar-slot-2-active").toHaveNonZeroSize()
    })
})

// Trigger flash (#256)
// Recalling a slot (click or number key) flashes the whole chip bright white,
// fading out. Driven by recallActionBarSlot bumping a token, so it fires for
// both input paths. advanceFrames drives the rAF fade; flushAll alone does not.

describe("ActionBar UI - trigger flash", () => {
    test("recalling a slot fires the flash at peak brightness", () => {
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "color", color: { r: 0.2, g: 0.4, b: 0.6 } }
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={bar} />)
        magerie.flushLayout()

        // Flash overlay exists but is invisible at rest.
        expectElement("action-bar-slot-0-flash").toHaveStyle({ opacity: 0 })

        // Recall (left-click) fires the flash at peak brightness. The fade-out
        // runs on requestAnimationFrame, which the live render loop drives
        // (FireFrameCallbacks per frame) but the test harness does not — so we
        // assert the peak here and verify the fade live.
        pointerNearBar()
        click("action-bar-slot-0")
        flushAll()
        expectElement("action-bar-slot-0-flash").toHaveStyle({ opacity: 0.6 })
    })

    test("triggering one slot does not flash another", () => {
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
        bar.slots[1] = { kind: "color", color: { r: 0, g: 1, b: 0 } }
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={bar} />)
        magerie.flushLayout()

        pointerNearBar()
        click("action-bar-slot-0")
        flushAll()
        expectElement("action-bar-slot-0-flash").toHaveStyle({ opacity: 0.6 })
        expectElement("action-bar-slot-1-flash").toHaveStyle({ opacity: 0 })
    })
})

// Chips that tell the truth (audit stage 1, docs/ux/action-bar-audit.md)
// AB-3 live count, AB-4 a dead group dims and does not flash, AB-5 a portrait
// (the group's silhouette, the lasso's outline), AB-6 a tooltip, AB-11 a key
// digit that stays readable on any colour.
describe("ActionBar UI - chips tell the truth", () => {
    function threeNodeGraph(): Graph {
        const g = createGraph()
        g.nodes.push({
            id: "node-c", type: "noise", x: 50, y: 400, width: 160, height: 80, label: "C",
            inputs: [], outputs: [{ id: "out", name: "Output", type: "image" }],
        })
        return g
    }
    const countText = (i: number) => getText(`action-bar-slot-${i}-count`)

    // Groups are seeded rather than assigned: re-clicking a node the test
    // already selected does not reselect it alone, and this is about the chip.
    const groupBar = (...groups: string[][]) => {
        const bar = createEmptyActionBar()
        groups.forEach((ids, i) => { bar.slots[i] = { kind: "nodeGroup", nodeIds: ids, connectionIds: [], strokeIds: [] } })
        return bar
    }

    test("the count drops when a member is deleted (AB-3)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={groupBar(["node-a", "node-b"])} />)
        magerie.flushLayout()
        expect(countText(0)).toBe("2")

        selectNodes(["node-a"])
        deleteSelected()
        expect(magerie.findElementByTestId("node-node-a")).toBeUndefined()
        expect(magerie.findElementByTestId("node-node-b") !== undefined).toBe(true)
        expect(countText(0)).toBe("1")
    })

    test("a group whose members are all gone dims, and recalling it does not flash (AB-4)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={groupBar(["node-a"], ["node-b"])} />)
        magerie.flushLayout()
        selectNodes(["node-a"])
        deleteSelected()
        expect(magerie.findElementByTestId("node-node-a")).toBeUndefined()

        expectElement("action-bar-slot-0-chip").toHaveStyle({ opacity: 0.5 })
        expectElement("action-bar-slot-1-chip").toHaveStyle({ opacity: 1 })
        // Liveness: the recall key path fires the flash on the live group.
        magerie.injectKey("2", "Digit2")
        flushAll()
        expectElement("action-bar-slot-1-flash").toHaveStyle({ opacity: 0.6 })
        // The claim: the dead group's key does nothing, so nothing flashes.
        magerie.injectKey("1", "Digit1")
        flushAll()
        expectElement("action-bar-slot-0-flash").toHaveStyle({ opacity: 0 })
    })

    test("a group chip shows its silhouette, shaped like the group (AB-5)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={threeNodeGraph()} />)
        magerie.flushLayout()
        selectNodes(["node-a", "node-b"])   // side by side: a wide group
        assignSlotViaKey(1)
        selectNodes(["node-a", "node-c"])   // stacked: a tall group
        assignSlotViaKey(2)
        magerie.forceRender()

        const wide = magerie.getPathBounds("action-bar-slot-0-silhouette")
        const tall = magerie.getPathBounds("action-bar-slot-1-silhouette")
        expect(wide !== null && tall !== null).toBe(true)
        if (!wide || !tall) return
        expect(wide.width > wide.height).toBe(true)
        expect(tall.height > tall.width).toBe(true)
        expectElement("action-bar-slot-0-silhouette").toBeInsideOf("action-bar-slot-0")
    })

    test("a lasso chip shows the selection's outline (AB-5)", () => {
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "lasso", selection: { version: 1, ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 200, y: 100 }] }] } as never }
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={bar} />)
        magerie.flushLayout()
        magerie.forceRender()
        const b = magerie.getPathBounds("action-bar-slot-0-outline")
        expect(b !== null && b.width > b.height).toBe(true)
    })

    test("hovering a group chip names what it holds (AB-6)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()
        selectNodes(["node-a", "node-b"])
        assignSlotViaKey(1)
        pointerNearBar()
        hover("action-bar-slot-0")
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expectElement("tooltip").toBeVisible()
        expect(getText("tooltip-title")).toBe("2 nodes")
        expect(getText("tooltip-description")).toBe("A, B")
    })

    test("the key digit is readable on any colour slot: in the tile's corner, clear of the swatch (AB-11)", () => {
        // White, black and pure red: no single ink clears AA at 11 px on all
        // three (red tops out near 4.2:1), so the digit sits on the tile in
        // its corner, never on the colour.
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "color", color: { r: 1, g: 1, b: 1 } }
        bar.slots[1] = { kind: "color", color: { r: 0, g: 0, b: 0 } }
        bar.slots[2] = { kind: "color", color: { r: 1, g: 0, b: 0 } }
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={bar} />)
        magerie.flushLayout()
        pointerNearBar()
        for (const i of [0, 1, 2]) {
            expectElement(`action-bar-slot-${i}-key`).toBeInsideOf(`action-bar-slot-${i}-chip`)
            // The ground composited as drawn: the tile over the bar's glass.
            expectElement(`action-bar-slot-${i}-key`).toMeetWCAG("AA")
            const key = magerie.findElementByTestId(`action-bar-slot-${i}-key`)!.getScreenRect()
            const swatch = magerie.findElementByTestId(`action-bar-slot-${i}-swatch`)!.getScreenRect()
            const apart = key.x + key.width <= swatch.x || key.y + key.height <= swatch.y
            expect(`slot ${i} key ${apart ? "clear of" : "over"} the swatch`).toBe(`slot ${i} key clear of the swatch`)
        }
    })

    test("layout audit stays clean with every chip kind present", () => {
        const bar = createEmptyActionBar()
        bar.slots[0] = { kind: "nodeGroup", nodeIds: ["node-a", "node-b"], connectionIds: [], strokeIds: [] }
        bar.slots[1] = { kind: "lasso", selection: { version: 1, ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 80 }] }] } as never }
        bar.slots[2] = { kind: "color", color: { r: 0.9, g: 0.8, b: 0.1 } }
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={bar} />)
        magerie.flushLayout()
        pointerNearBar()
        for (const i of [0, 1, 2]) {
            expectElement(`action-bar-slot-${i}`).toBeVisible()
            expectElement(`action-bar-slot-${i}`).toBeInsideOf("action-bar")
        }
        expectElement("action-bar-slot-0-count").toBeInsideOf("action-bar-slot-0")
        expectElement("action-bar-slot-0-count").toMeetWCAG("AA", "action-bar-slot-0-badge")
        expect(auditLayout("action-bar").filter(i => i.severity === "error")).toHaveLength(0)
    })
})

// StarCraft verbs + undo (audit stage 2)
// AB-2 Shift+# adds to a slot, AB-1 Cmd+# with a brush tool stores the brush,
// AB-7 an assign pulses the chip, AB-8 every slot edit is one undo step.
describe("ActionBar UI - StarCraft verbs and undo", () => {
    const SHIFT = magerie.Modifier.Shift
    const slotIds = (i: number) => (getActionBarState().slots[i] as { nodeIds?: string[] } | null)?.nodeIds ?? null

    test("Shift+# adds the selection to a group instead of replacing it (AB-2)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()
        selectNodes(["node-a"])
        assignSlotViaKey(2)
        expect(slotIds(1)).toEqual(["node-a"])
        selectNodes(["node-b"])
        magerie.injectKey("2", "Digit2", { modifiers: SHIFT })
        flushAll()
        expect(slotIds(1)).toEqual(["node-a", "node-b"])
        // Shift+# on an empty slot just stores the selection.
        magerie.injectKey("4", "Digit4", { modifiers: SHIFT })
        flushAll()
        expect(slotIds(3)).toEqual(["node-b"])
    })

    test("Cmd+# with a brush tool active stores the active brush (AB-1)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} activeBrushPresetId="builtin:studio-pen" />)
        magerie.flushLayout()
        selectNodes(["node-a"])     // a node selection is there too: the brush tool wins
        assignSlotViaKey(3)
        expect(getActionBarState().slots[2]).toEqual({ kind: "brush", presetId: "builtin:studio-pen" })
    })

    test("a library brush is stored by its asset ref, so recall resolves it (AB-1)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} activeBrushPresetId="mal:soft-round" />)
        magerie.flushLayout()
        assignSlotViaKey(1)
        expect(getActionBarState().slots[0]).toEqual({ kind: "brush", assetRef: { kind: "mal", id: "soft-round" } })
    })

    test("an assign pulses the chip with an accent glow (AB-7)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()
        selectNodes(["node-a"])
        assignSlotViaKey(1)
        const glow = magerie.findElementByTestId("action-bar-slot-0-chip")?.getStyle?.("glow") as { radius?: number } | undefined
        expect((glow?.radius ?? 0) > 0).toBe(true)
        // A recall is the white flash, not the pulse.
        expectElement("action-bar-slot-0-flash").toHaveStyle({ opacity: 0 })
    })

    test("overwriting and clearing a slot are each one undo step (AB-8)", () => {
        const log = new ActionLog()
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={createGraph()} actionLog={log} />
            </ContextMenuProvider>,
        )
        magerie.flushLayout()
        selectNodes(["node-a"])
        assignSlotViaKey(1)
        selectNodes(["node-b"])
        assignSlotViaKey(1)                     // overwrite by mistake
        expect(slotIds(0)).toEqual(["node-b"])

        log.undo()
        flushAll()
        expect(slotIds(0)).toEqual(["node-a"])  // the group is back
        log.redo()
        flushAll()
        expect(slotIds(0)).toEqual(["node-b"])

        // Clear through the chip's right-click menu, then undo it.
        pointerNearBar()
        const rect = magerie.findElementByTestId("action-bar-slot-0")!.getScreenRect()
        magerie.injectClick(rect.x + rect.width / 2, rect.y + rect.height / 2, { button: 2 })
        magerie.flushLayout()
        advanceFrames(2)
        magerie.injectClickOnElement("context-menu-item-0")
        flushAll()
        expect(getActionBarState().slots[0]).toBe(null)
        log.undo()
        flushAll()
        expect(slotIds(0)).toEqual(["node-b"])
    })
})

// Fixed slots and zoom to fit (audit stage 3)
describe("ActionBar UI - fixed slots, framing", () => {
    const xOf = (id: string) => magerie.findElementByTestId(id)!.getScreenRect().x

    test("slots keep their places: filling slot 3 does not move slot 5 (AB-10)", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()
        selectNodes(["node-a"])
        assignSlotViaKey(1)
        assignSlotViaKey(5)
        pointerNearBar()
        // All ten cells draw: the empty ones as faint keycaps.
        for (let i = 0; i < 10; i++) expectElement(`action-bar-slot-${i}`).toBeVisible()
        expect(getText("action-bar-slot-9-key")).toBe("0")
        const before = xOf("action-bar-slot-4")

        selectNodes(["node-b"])
        assignSlotViaKey(3)
        magerie.flushLayout()
        expect(getActionBarState().slots[2] !== null).toBe(true)   // liveness: slot 3 filled
        expect(xOf("action-bar-slot-4")).toBe(before)
    })

    test("an empty bar stays down with nodes selected: no line about saving them", () => {
        // The AB-9 line "Cmd+1 saves this selection" is gone.
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} />)
        magerie.flushLayout()
        selectNodes(["node-a"])
        expect(isNodeSelected("node-a")).toBe(true)   // liveness: the selection is there
        expectElement("action-bar").not.toBeVisible()
        // Saving it still shows the slot.
        assignSlotViaKey(1)
        pointerNearBar()
        expectElement("action-bar-slot-0").toBeVisible()
    })

    test("pressing a lasso slot again zooms to fit the lasso (AB-13)", () => {
        const bar = createEmptyActionBar()
        // A lasso far bigger than the view: fitting it zooms OUT.
        bar.slots[0] = { kind: "lasso", selection: { version: 1, ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 3000 }, { x: 0, y: 3000 }] }] } as never }
        mountTestHarness(<NodeGraphWithProviders initialGraph={createGraph()} initialActionBar={bar} />)
        magerie.flushLayout()
        const scale0 = getNodeGraphDebugState().viewport.scale
        magerie.injectKey("1", "Digit1")   // restores the lasso
        flushAll()
        magerie.injectKey("1", "Digit1")   // again: frames it
        flushAll()
        const scale = getNodeGraphDebugState().viewport.scale
        expect(scale < scale0 * 0.5).toBe(true)
    })
})
