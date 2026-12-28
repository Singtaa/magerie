// Omni Menu Tests

import React from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    beforeEach,
    mountTestHarness,
    getElement,
    elementExists,
    pressKey,
    type,
    click,
    flushAll,
    getRect,
    auditLayout,
    moveTo,
    getText,
    pointerSequence,
    primaryModifier,
} from "./framework"
import { isWindowsPlatform } from "../src/utils"
import { createGraphNode, PILL_BELOW_GAP } from "../src/node-graph"
import { getDisplayName, getCategory } from "../src/document"
import type { NodeType } from "../src/document"
import { getNodeRegistry, NODE_FAMILIES } from "../src/nodes"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { groupAssetsBySource } from "../src/node-graph/OmniAssetsTab"
import type { AssetItem } from "../src/node-graph/OmniAssetsTab"
import { InternalDragProvider, useInternalDrag, type InternalDragContextValue } from "../src/context"
import { SIGNAL_PRESETS } from "../src/node-graph/signalPresets"
import { firstFreeSpot, groupClearOffset, spotBeside, SPAWN_STEP, BESIDE_GAP } from "../src/node-graph/spawnPlacement"
import { nodeTypesCompatibleWithWire } from "../src/node-graph/wireSearch"
import { dragPortTo, selectNode, getNodeGraphDebugState, openOmniFamilies } from "./node-graph-utils"
import { SettingsProvider } from "../src/settings"
import { fuzzyMatchWords, descriptionScore, scoreOmniEntry, highlightRuns, queryTokens, rankOmniEntries } from "../src/node-graph/omniSearch"

// Helper to open omni menu with Cmd+P
function openOmniMenu() {
    magerie.setFocusByTestId("node-graph")
    pressKey("p", "KeyP", primaryModifier())
}

/** Shift+Tab on the board: the Library panel (graph.openLibrary's key). */
function openLibrary() {
    magerie.setFocusByTestId("node-graph")
    flushAll()
    pressKey("Tab", "Tab", magerie.Modifier.Shift)
    expect(elementExists("omni-library-title")).toBe(true)
}

// Simple test graph
const createTestGraph = (): Graph => ({
    nodes: [
        {
            id: "noise-1",
            type: "noise",
            x: 100,
            y: 100,
            label: "Noise",
            inputs: [],
            outputs: [{ id: "noise-1-out-image", name: "Image", type: "image" }],
        },
    ],
    connections: [],
})

// Debug tests removed — TextInput escape, useState, and callback-close-parent
// are covered by text-input.test.tsx, state.test.tsx, and the OmniMenu Component tests

// Node Factory Tests

describe("Node Factory", () => {
    test("createGraphNode generates unique IDs", () => {
        const node1 = createGraphNode({ type: "blur", x: 0, y: 0 })
        const node2 = createGraphNode({ type: "blur", x: 0, y: 0 })

        expect(node1.id).not.toBe(node2.id)
    })

    test("createGraphNode uses display names for label", () => {
        const node = createGraphNode({ type: "colorAdjust", x: 0, y: 0 })

        expect(node.label).toBe("Brightness/Contrast")
    })

    test("createGraphNode accepts custom label", () => {
        const node = createGraphNode({ type: "blur", x: 0, y: 0, label: "Custom Label" })

        expect(node.label).toBe("Custom Label")
    })

    test("createGraphNode sets correct position", () => {
        const node = createGraphNode({ type: "noise", x: 150, y: 250 })

        expect(node.x).toBe(150)
        expect(node.y).toBe(250)
    })

    test("createGraphNode adds correct ports for filter node", () => {
        const node = createGraphNode({ type: "blur", x: 0, y: 0 })

        // 1 image input + the synthesized in-param-radius port (#465 K0:
        // blur.radius is animatable).
        expect(node.inputs.length).toBe(2)
        expect(node.outputs.length).toBe(1)
        expect(node.inputs[0].name).toBe("Image")
        expect(node.inputs[1].alignWithParam).toBe("radius")
        expect(node.outputs[0].name).toBe("Image")
    })

    test("createGraphNode adds correct ports for blend node", () => {
        const node = createGraphNode({ type: "blend", x: 0, y: 0 })

        // A + B + Mask + the synthesized in-param-opacity port (#456: opacity
        // is animatable so transition graphs can drive it with progress).
        expect(node.inputs.length).toBe(4)
        expect(node.outputs.length).toBe(1)
        expect(node.inputs[0].name).toBe("A")
        expect(node.inputs[1].name).toBe("B")
        expect(node.inputs[2].name).toBe("Mask")
        expect(node.inputs[3].alignWithParam).toBe("opacity")
    })

    test("createGraphNode adds correct ports for generator nodes", () => {
        const noise = createGraphNode({ type: "noise", x: 0, y: 0 })
        const gradient = createGraphNode({ type: "gradient", x: 0, y: 0 })

        // offset-x, offset-y, scale (hand-declared) + in-param-scaleY (#505)
        // + in-param-warp (#588, animatable so an animated warp can be driven)
        // + in-seed (the graph Seed)
        expect(noise.inputs.length).toBe(6)
        expect(noise.outputs.length).toBe(1)
        // gradient's inputs are all #505 param-driving ports (angle, centerX,
        // centerY) — no content inputs.
        expect(gradient.inputs.length).toBe(3)
        expect(gradient.inputs.every(p => p.id.includes("in-param-"))).toBe(true)
        expect(gradient.outputs.length).toBe(1)
    })

    test("node registry covers all node types", () => {
        const registry = getNodeRegistry()
        const allTypes = registry.getTypes() as NodeType[]

        for (const type of allTypes) {
            expect(registry.has(type)).toBe(true)
        }
    })

    test("port IDs are prefixed with node ID", () => {
        const node = createGraphNode({ type: "blur", x: 0, y: 0 })

        expect(node.inputs[0].id.startsWith(node.id)).toBe(true)
        expect(node.outputs[0].id.startsWith(node.id)).toBe(true)
    })
})

// OmniMenu Component Tests

describe("OmniMenu Component", () => {
    beforeEach(() => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)
    })

    test("Cmd+P opens the search: no tabs, no title", () => {
        expect(elementExists("omni-menu")).toBe(false)
        openOmniMenu()
        expect(elementExists("omni-menu")).toBe(true)
        expect(elementExists("omni-tab-nodes")).toBe(false)
        expect(elementExists("omni-tab-library")).toBe(false)
        expect(elementExists("omni-library-title")).toBe(false)
        expect(elementExists("omni-chips")).toBe(true)
        expect(elementExists("omni-search")).toBe(true)
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(elementExists("omni-item-noise")).toBe(true)
        expect(elementExists("omni-item-image")).toBe(true)
        expect(elementExists("omni-item-export")).toBe(true)
    })

    test("layout: omni-menu, search, chips all visible and well-formed when open", () => {
        openOmniMenu()
        expectElement("omni-menu").toBeVisible()
        expectElement("omni-menu").toHaveNonZeroSize()
        expectElement("omni-search").toBeVisible()
        expectElement("omni-search").toBeInsideOf("omni-menu")
        expectElement("omni-chips").toBeVisible()
        expectElement("omni-chips").toBeInsideOf("omni-menu")
        // The search row is the card's top: nothing above it.
        expect(getRect("omni-search").y - getRect("omni-menu").y).toBeLessThan(40)
        const layoutIssues = auditLayout("omni-menu").filter(i => i.severity === "error")
        expect(layoutIssues).toHaveLength(0)
    })

    test("Tab key opens omni menu on nodes tab", () => {
        expect(elementExists("omni-menu")).toBe(false)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)
        expect(elementExists("omni-item-blur")).toBe(true)
    })

    test("blank Image node spawns at the fixed definition default (240x240)", () => {
        // A menu-created Image node briefly auto-sized to half its canvas
        // resolution (512 for a 1024 canvas), which made new Image nodes
        // dominate the board. It now opens at the fixed definition default —
        // the same 240x240 the drag-an-output-port-out flow creates.
        // Shift+Alt+F remains available for the real-size view.
        const actions: NodeGraphAction[] = []
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={createTestGraph()} onAction={(a) => actions.push(a)} />
        )

        openOmniMenu()
        flushAll()
        click("omni-item-image")
        flushAll()

        const added = actions.find(
            (a): a is Extract<NodeGraphAction, { type: "addNode" }> =>
                a.type === "addNode" && a.node.type === "image"
        )
        expect(added).toBeTruthy()
        expect(added!.node.width).toBe(240)
        expect(added!.node.height).toBe(240)
    })

    test("Tab reopens omni menu after creating a node via click", () => {
        // 1. Open omni menu via Tab
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)

        // 2. Click a node item to create it (dismisses the menu).
        //    Use a node near the top of the INPUT category so it's guaranteed
        //    visible in the 400px-tall ScrollView without needing to filter first.
        click("omni-item-image")
        expect(elementExists("omni-menu")).toBe(false)

        // 3. Press Tab again — should reopen the menu
        pressKey("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)
    })

    test("Tab reopens omni menu after creating a node via Enter", () => {
        // 1. Open omni menu via Tab
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)

        // 2. Press Enter to select highlighted item (dismisses the menu)
        magerie.setFocusByTestId("omni-search")
        flushAll()
        pressKey("Enter", "Enter")
        expect(elementExists("omni-menu")).toBe(false)

        // 3. Press Tab again — should reopen the menu
        pressKey("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)
    })

    test("Tab reopens omni menu without explicit flush after dismiss", () => {
        // No flushAll between click and Tab — React hasn't reconciled yet.
        // Guards against regressions where the open guard reads React state
        // instead of the synchronous omniOpenRef (which would be stale).
        // 1. Open omni menu
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab")
        expect(elementExists("omni-menu")).toBe(true)

        // 2. Click item — raw pointer events without explicit flushAll
        const el = magerie.findElementByTestId("omni-item-blur")
        const rect = el!.getScreenRect()
        const cx = rect.x + rect.width / 2
        const cy = rect.y + rect.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy, button: 0 },
            { type: "up", x: cx, y: cy, button: 0 },
        ], { flush: "none" })
        // NO flushAll here — simulate real app where React may not have flushed yet

        // 3. Immediately press Tab (raw inject, no flush before)
        magerie.injectKey("Tab", "Tab")
        flushAll()

        // Omni menu should be open again
        expect(elementExists("omni-menu")).toBe(true)
    })

    test("menu closes when Escape is pressed", () => {
        openOmniMenu()
        expect(elementExists("omni-menu")).toBe(true)

        const focused = magerie.setFocusByTestId("omni-search")
        expect(focused).toBe(true)
        flushAll()
        pressKey("Escape", "Escape")
        expect(elementExists("omni-menu")).toBe(false)
    })

    test("typing filters node types", () => {
        openOmniMenu()
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(elementExists("omni-item-noise")).toBe(true)

        // Filter by typing "blur"
        type("omni-search", "blur")
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(elementExists("omni-item-noise")).toBe(false)
    })

    test("clicking node item adds the node and selects it alone", () => {
        const actions: NodeGraphAction[] = []
        mountTestHarness(
            <NodeGraphTestWrapper initialGraph={createTestGraph()} onAction={(a) => actions.push(a)} />
        )
        selectNode("noise-1")
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["noise-1"])

        openOmniMenu()
        type("omni-search", "blur")
        expect(elementExists("omni-item-blur")).toBe(true)
        click("omni-item-blur")
        flushAll()
        expect(elementExists("omni-menu")).toBe(false)

        const added = actions.filter(
            (a): a is Extract<NodeGraphAction, { type: "addNode" }> => a.type === "addNode"
        )
        expect(added.map(a => a.node.type)).toEqual(["blur"])
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([added[0].node.id])
    })

    test("Enter key selects highlighted item", () => {
        openOmniMenu()
        magerie.setFocusByTestId("omni-search")
        flushAll()
        pressKey("Enter", "Enter")
        expect(elementExists("omni-menu")).toBe(false)
    })

    test("arrow keys navigate items", () => {
        openOmniMenu()
        magerie.setFocusByTestId("omni-search")
        flushAll()
        pressKey("ArrowDown", "ArrowDown")
        expect(elementExists("omni-menu")).toBe(true)
    })

    test("a search result's family tag reads on its row, the highlighted one too (#922 H8)", () => {
        openOmniMenu()
        type("omni-search", "flood")
        const tagged = getNodeRegistry().getAll()
            .map(def => `omni-item-family-${def.type}`)
            .filter(id => elementExists(id))
        // Liveness: the tags render only while searching, and the first
        // result is the highlighted row.
        expect(tagged.length).toBeGreaterThan(1)
        for (const id of tagged) {
            expectElement(id).toBeVisible()
            expectElement(id).toMeetWCAG("AA")
        }
    })

    test("filter is case-insensitive", () => {
        openOmniMenu()
        type("omni-search", "BLUR")
        expect(elementExists("omni-item-blur")).toBe(true)
    })

    test("empty search result shows message", () => {
        openOmniMenu()
        type("omni-search", "xyznotanodetype")
        expect(elementExists("omni-item-blur")).toBe(false)
        expect(elementExists("omni-item-noise")).toBe(false)
    })

    test("fuzzy search matches non-contiguous characters", () => {
        openOmniMenu()
        // "cladj" maps to C_olor_ _L_ _Adj_ust — substring would fail, fuzzy
        // matches because every query char appears in order.
        type("omni-search", "cladj")
        expect(elementExists("omni-item-colorAdjust")).toBe(true)
        expect(elementExists("omni-item-blur")).toBe(false)
        expect(elementExists("omni-item-noise")).toBe(false)
    })

    test("fuzzy search is case-insensitive with mixed-case query", () => {
        openOmniMenu()
        type("omni-search", "ClAdJ")
        expect(elementExists("omni-item-colorAdjust")).toBe(true)
    })

    test("colorKey is reachable by its display name (control)", () => {
        openOmniMenu()
        type("omni-search", "colorkey")
        expect(elementExists("omni-item-colorKey")).toBe(true)
    })

    test("searchAliases surface a node the query does not name", () => {
        // "Color Key" is the industry term; a painter types what they want to
        // do. "transparent" does not fuzzy-match the displayName "Color Key"
        // at all (target is shorter than the query), so only an alias can hit.
        openOmniMenu()
        type("omni-search", "transparent")
        expect(elementExists("omni-item-colorKey")).toBe(true)
    })

    test("searchAliases work for a multi-word query", () => {
        openOmniMenu()
        type("omni-search", "remove background")
        expect(elementExists("omni-item-colorKey")).toBe(true)
    })

    test("a displayName match outranks an alias match for the same query", () => {
        // "matte" is a Color Key alias, but Material Blend matches it by name.
        // Aliases score at a discount precisely so they cannot displace a real
        // name hit.
        openOmniMenu()
        type("omni-search", "matte")
        expect(elementExists("omni-item-colorKey")).toBe(true)
        if (elementExists("omni-item-materialBlend")) {
            expect(getRect("omni-item-materialBlend").y).toBeLessThan(getRect("omni-item-colorKey").y)
        }
    })

    test("aliases do not widen the net for unrelated queries", () => {
        openOmniMenu()
        type("omni-search", "xyznotanodetype")
        expect(elementExists("omni-item-colorKey")).toBe(false)
    })

    test("best match is ranked first within its category", () => {
        // Query "bl" matches Blur and Color Balance, both in FILTERS. Blur
        // (start-of-string) should rank above Color Balance (middle match).
        openOmniMenu()
        type("omni-search", "bl")
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(elementExists("omni-item-colorBalance")).toBe(true)
        const blurY = getRect("omni-item-blur").y
        const colorBalanceY = getRect("omni-item-colorBalance").y
        expect(blurY).toBeLessThan(colorBalanceY)
    })

    test("Ctrl+Tab no longer leaves the search for the Library", () => {
        openOmniMenu()
        expect(elementExists("omni-item-blur")).toBe(true)
        magerie.setFocusByTestId("omni-search")
        flushAll()
        pressKey("Tab", "Tab", magerie.Modifier.Ctrl)
        expect(elementExists("omni-menu")).toBe(true)
        expect(elementExists("omni-library-title")).toBe(false)
        expect(elementExists("omni-kind-all")).toBe(false)
        expect(elementExists("omni-chips")).toBe(true)
    })

    test("the arrows still move the highlight when the search input has lost focus", () => {
        openOmniMenu()
        magerie.setFocusByTestId("omni-search")
        flushAll()
        expect(elementExists("omni-item-blur")).toBe(true)

        // "Click off somewhere on the omni menu": a chip is non-input chrome.
        // Every non-input spot in the menu is non-focusable except the
        // focusable `omni-menu` container, so pointer-down focus lands there,
        // NOT on the search input. All is already the chip.
        click("omni-chip-all")
        flushAll()
        expect(magerie.getFocusedTestId()).toBe("omni-menu")
        expect(getText("omni-debug-highlight")).toBe("0")

        // The container's key handler takes them.
        pressKey("ArrowDown", "ArrowDown")
        expect(getText("omni-debug-highlight")).toBe("1")
    })

    test("handled keys don't double-fire while the search input is focused", () => {
        openOmniMenu()
        magerie.setFocusByTestId("omni-search")
        flushAll()

        // Fresh menu: highlight starts at index 0.
        expect(getElement("omni-debug-highlight").getText()).toBe("0")

        // handleKeyDown is bound to BOTH the search input and the omni-menu
        // container, and key events bubble. Each handled branch calls
        // stopPropagation so the input's handler doesn't also fire via the
        // container — without it, one ArrowDown would advance the highlight by
        // two. Assert exactly one step.
        pressKey("ArrowDown", "ArrowDown")
        expect(getElement("omni-debug-highlight").getText()).toBe("1")
    })

})

// Double-Click Trigger Tests

describe("Double-Click Trigger", () => {
    test("double-click on canvas opens nodes tab", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)

        // Menu should not exist
        expect(elementExists("omni-menu")).toBe(false)

        // The sole noise node is at (100,100) with width=200 and now a
        // tall in-body preview, so it occupies ~[100,300] × [100,~500].
        // Click well outside that bounding box so the canvas receives the
        // double-click instead of the node body.
        pointerSequence([
            { type: "down", x: 500, y: 500, button: 0 },
            { type: "up", x: 500, y: 500, button: 0 },
        ])
        // Second click within 300ms and 10px triggers double-click
        pointerSequence([
            { type: "down", x: 500, y: 500, button: 0 },
            { type: "up", x: 500, y: 500, button: 0 },
        ])

        // Menu should appear
        expect(elementExists("omni-menu")).toBe(true)
        // Should be on nodes tab
        expect(elementExists("omni-item-blur")).toBe(true)
    })
})

// Node Type Coverage Tests

describe("Node Type Coverage", () => {
    test("all node types have display names", () => {
        const allTypes = getNodeRegistry().getTypes() as NodeType[]

        for (const type of allTypes) {
            expect(getDisplayName(type)).toBeTruthy()
        }
    })

    test("all node types have categories", () => {
        const allTypes = getNodeRegistry().getTypes() as NodeType[]

        for (const type of allTypes) {
            expect(getCategory(type)).toBeTruthy()
        }
    })
})

// Omni Menu Completeness — all registered node types appear and are selectable

describe("Omni Menu Completeness", () => {
    beforeEach(() => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)
    })

    test("every user-selectable node type appears in the omni menu", () => {
        openOmniMenu()

        expect(elementExists("omni-menu")).toBe(true)

        // The OmniMenu hides nodes marked `internal: true` and
        // `placeholder: true` (a disabled addon's stand-in node, #372).
        const userSelectableTypes = getNodeRegistry().getAll()
            .filter(d => !d.internal && !d.placeholder)
            .map(d => d.type)
        expect(userSelectableTypes.length).toBeGreaterThan(30)
        // A folded family lists its nodes once open.
        openOmniFamilies()

        const missing: string[] = []
        for (const nodeType of userSelectableTypes) {
            if (!elementExists(`omni-item-${nodeType}`)) {
                missing.push(nodeType)
            }
        }

        if (missing.length > 0) {
            throw new Error(`Missing node types in omni menu: ${missing.join(", ")}`)
        }
    })

    test("internal-only node types do NOT appear in the omni menu", () => {
        openOmniMenu()

        expect(elementExists("omni-menu")).toBe(true)

        // Any node marked `internal: true` should be filtered out of the menu.
        // (No internal node types currently — this guards against regressions.)
        const internalTypes = getNodeRegistry().getAll()
            .filter(d => d.internal)
            .map(d => d.type)

        for (const nodeType of internalTypes) {
            expect(elementExists(`omni-item-${nodeType}`)).toBe(false)
        }
    })

    test("every registered node type has a display name", () => {
        const registry = getNodeRegistry()
        for (const def of registry.getAll()) {
            const displayName = getDisplayName(def.type as NodeType)
            expect(typeof displayName).toBe("string")
            expect(displayName.length).toBeGreaterThan(0)
        }
    })

    test("all categories are represented", () => {
        const registry = getNodeRegistry()
        const categories = new Set<string>()
        for (const def of registry.getAll()) {
            categories.add(def.category)
        }

        // Should have all expected categories
        expect(categories.has("INPUT")).toBe(true)
        expect(categories.has("GENERATORS")).toBe(true)
        expect(categories.has("FILTERS")).toBe(true)
        expect(categories.has("BLEND")).toBe(true)
        expect(categories.has("OUTPUT")).toBe(true)
    })

    test("clicking a generator node creates a node", () => {
        // Test adding a generator node (different category from "clicking node item adds the node"
        // which tests a filter). Full node creation is tested in node-types.test.tsx.
        openOmniMenu()

        type("omni-search", "Noise")
        click("omni-item-noise")

        expect(elementExists("omni-menu")).toBe(false)
    })
})


// Backdrop Blur + Dynamic Height Rendering Tests

describe("OmniMenu Rendering", () => {
    beforeEach(() => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)
    })

    test("container and search row remain visible after filtering", () => {
        openOmniMenu()
        expect(elementExists("omni-menu")).toBe(true)

        // Type "d" to filter to ~6 results (content shrinks below maxHeight)
        type("omni-search", "d")

        // The menu should still exist
        expect(elementExists("omni-menu")).toBe(true)

        // Check that the search row is visible via hit testing at its expected position
        const menuElem = getElement("omni-menu")
        const menuRect = menuElem.getScreenRect()

        // The menu should have meaningful height (not collapsed) — covers both
        // moderate result count (~6 for "d") and height expectations
        expect(menuRect.height).toBeGreaterThan(100)

        // The search input should be hit-testable — query its actual rect
        // rather than a magic offset, since the tab bar above renders at a
        // platform-dependent height (DirectWrite vs CoreText line metrics
        // shift the search row's screen y by a few px).
        const searchRect = getElement("omni-search").getScreenRect()
        const searchHit = magerie.hitTestAt(
            searchRect.x + searchRect.width / 2,
            searchRect.y + searchRect.height / 2,
        )
        // Should hit something in the search area (not null/empty)
        expect(searchHit).not.toBe(null)

        // Force GPU render before pixel readback
        magerie.forceRender()

        // Read pixel at center of menu - should not be fully transparent
        const pixel = magerie.readPixel(
            Math.round(menuRect.x + menuRect.width / 2),
            Math.round(menuRect.y + menuRect.height / 2)
        )
        expect(pixel.a).toBeGreaterThan(0)
    })
})

// Library Tab — In Document source (Phase 2, end-to-end wiring)

describe("Library panel: In Document source", () => {
    const imageNode = (id: string, label: string, exported: boolean) => ({
        id,
        type: "image",
        x: 100,
        y: 100,
        label,
        exported,
        inputs: [{ id: `${id}-in-image`, name: "Image", type: "image" as const }],
        outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" as const }],
        params: { assetRef: "", canvasWidth: 512, canvasHeight: 512 },
    })

    test("exported in-doc assets appear under In Document; non-exported don't", () => {
        const graph = {
            nodes: [
                imageNode("img-exp", "My Texture", true),
                imageNode("img-hidden", "Scratch", false),
            ],
            connections: [],
        } as unknown as Graph
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)

        openLibrary()

        // The exported image surfaces as an In Document (embedded) tile;
        // the non-exported one is gated out by scanAssets.
        expect(elementExists("omni-asset-image-doc-img-exp")).toBe(true)
        expect(elementExists("omni-asset-image-doc-img-hidden")).toBe(false)
    })
})

// Library Tab — source grouping (Phase 1)

describe("Library source grouping", () => {
    const malItem = (id: string, label: string): AssetItem => ({
        ref: { kind: "mal", id },
        type: "brush",
        label,
        thumbnailBlobId: null,
    })
    const userItem = (id: string, label: string): AssetItem => ({
        ref: { kind: "userLib", libId: "lib1", id },
        type: "brush",
        label,
        thumbnailBlobId: null,
    })
    const docItem = (id: string, label: string): AssetItem => ({
        ref: { kind: "embedded", id },
        type: "brush",
        label,
        thumbnailBlobId: null,
    })

    test("groups by source, User Library before Magerie Library", () => {
        const groups = groupAssetsBySource([
            malItem("m1", "Charcoal"),
            userItem("u1", "Inker"),
            malItem("m2", "Pencil"),
        ])
        expect(groups.length).toBe(2)
        expect(groups[0].source).toBe("userLib")
        expect(groups[0].label).toBe("User Library")
        expect(groups[1].source).toBe("mal")
        expect(groups[1].label).toBe("Magerie Library")
    })

    test("In Document leads, then User Library, then Magerie Library", () => {
        const groups = groupAssetsBySource([
            malItem("m1", "Charcoal"),
            docItem("d1", "Sketch"),
            userItem("u1", "Inker"),
        ])
        expect(groups.map(g => g.source).join(",")).toBe("doc,userLib,mal")
        expect(groups[0].label).toBe("In Document")
    })

    test("preserves within-section input order", () => {
        const groups = groupAssetsBySource([
            malItem("m1", "A"),
            malItem("m2", "B"),
            userItem("u1", "C"),
        ])
        const mal = groups.find(g => g.source === "mal")
        expect(mal !== undefined).toBe(true)
        expect(mal!.items.map(i => i.label).join("|")).toBe("A|B")
    })

    test("flattened groups give the keyboard-nav order (userLib first)", () => {
        const flat = groupAssetsBySource([
            malItem("m1", "A"),
            userItem("u1", "B"),
            malItem("m2", "C"),
        ]).flatMap(g => g.items)
        expect(flat.map(i => i.label).join("|")).toBe("B|A|C")
    })

    test("omits empty sources", () => {
        const groups = groupAssetsBySource([malItem("m1", "A")])
        expect(groups.length).toBe(1)
        expect(groups[0].source).toBe("mal")
    })

    test("returns empty for no items", () => {
        expect(groupAssetsBySource([]).length).toBe(0)
    })
})

// Hide-on-drag (#259)
// When an item is dragged out of the menu onto the board, the menu hides (via
// opacity, not unmount — unmounting would kill the drag's pointer capture) so
// it doesn't block the drop target. It restores if the drag cancels.
describe("OmniMenu - hides while dragging an item (#259)", () => {
    function omniOpacity(): number {
        const el = magerie.findElementByTestId("omni-menu") as
            { getOpacity?: () => number; getStyle?: (k: string) => unknown } | undefined
        return el?.getOpacity?.() ?? (el?.getStyle?.("opacity") as number) ?? 1
    }

    test("menu goes transparent during a drag and restores when it cancels", () => {
        let ctx: InternalDragContextValue | null = null
        function Probe() { ctx = useInternalDrag(); return null }
        mountTestHarness(
            <InternalDragProvider>
                <Probe />
                <NodeGraphTestWrapper initialGraph={createTestGraph()} />
            </InternalDragProvider>,
        )
        openOmniMenu()
        flushAll()
        expectElement("omni-menu").toBeVisible()
        expect(omniOpacity()).toBe(1)

        // The menu is only open during an omni drag, so any active internal drag
        // means "an item is being dragged out" → hide it.
        ctx!.startDrag({ kind: "omni", action: { type: "addNode", nodeType: "noise" }, label: "Noise" }, 100, 100)
        flushAll()
        expect(omniOpacity()).toBe(0)

        ctx!.endDrag()
        flushAll()
        expect(omniOpacity()).toBe(1)
    })
})

// Hovering a Nodes-view item moves the keyboard highlight onto it, which also
// bumps the label fontWeight 400 -> 500. On Windows, Segoe UI has no static
// 500 weight, so DirectWrite materializes a visibly heavier face and the
// label bolds + reflows on every hover. The pin: the rendered line width of
// the label (getSegmentRects, which a color change cannot move but a weight
// change must) stays put across hover on Windows.
describe("OmniMenu hover must not change label weight (#598)", () => {
    test("hovering a Nodes item keeps its rendered text width (Windows)", () => {
        const graph = createTestGraph()
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)
        openOmniMenu()

        magerie.forceRender()

        // Pick a row that is not already highlighted (index 0 carries the
        // highlight background on open) and sits inside the window, so the
        // raw pointer move below can actually hit it.
        const candidates = ["brush", "color", "number", "text", "noise"]
        let itemId: string | null = null
        for (const id of candidates) {
            const el = magerie.findElementByTestId(`omni-item-${id}`) as any
            if (!el) continue
            const r = el.getScreenRect()
            const bg = el.getStyle("backgroundColor") as string | null
            const highlighted = !!bg && bg !== "#00000000"
            console.log(`OMNI-HOVER-WEIGHT candidate ${id} rect=${JSON.stringify(r)} bg=${bg}`)
            if (!highlighted && r.y > 0 && r.y + r.height < 580) { itemId = id; break }
        }
        expect(itemId).toBeTruthy()
        const row = magerie.findElementByTestId(`omni-item-${itemId}`) as any
        const label = magerie.findElementByTestId(`omni-item-label-${itemId}`) as any
        expect(label).toBeTruthy()

        const text = label.getText()
        const fontSize = label.getFontSize?.() ?? (label.getStyle("fontSize") as number)
        const weightBefore = label.getFontWeight?.() ?? (label.getStyle("fontWeight") as number) ?? 400
        const highlightBefore = (magerie.findElementByTestId("omni-debug-highlight") as any).getText()

        // Instrument self-check: the engine's measure must respond to weight
        // at all, or an equal-width assert below would pass vacuously.
        const measure = (w: number) => magerie.measureText(text, { fontSize, fontWeight: w })!.width
        console.log(`OMNI-HOVER-WEIGHT probe 400=${measure(400)} 500=${measure(500)} 600=${measure(600)} 700=${measure(700)}`)
        expect(Math.abs(measure(700) - measure(400))).toBeGreaterThan(0.5)

        // Real pointer move onto the row (the highlight follows onPointerMove;
        // injectHoverOnElement does not dispatch one).
        const rect = row.getScreenRect()
        moveTo(rect.x + rect.width / 2, rect.y + rect.height / 2)

        // Liveness gate: the move really moved the highlight onto the row.
        const highlightAfter = (magerie.findElementByTestId("omni-debug-highlight") as any).getText()
        expect(highlightAfter === highlightBefore).toBe(false)
        const bgNow = row.getStyle("backgroundColor") as string | null
        expect(!!bgNow && bgNow !== "#00000000").toBe(true)

        const weightAfter = label.getFontWeight?.() ?? (label.getStyle("fontWeight") as number) ?? 400
        console.log(`OMNI-HOVER-WEIGHT item=${itemId} weightBefore=${weightBefore} weightAfter=${weightAfter} `
            + `renderedBefore=${measure(weightBefore)} renderedAfter=${measure(weightAfter)}`)

        if (isWindowsPlatform()) {
            // Whatever weight the highlight style applies, it must not change
            // the rendered advances: equal measured width = same glyphs.
            expect(Math.abs(measure(weightAfter) - measure(weightBefore))).toBeLessThan(0.5)
        }
    })
})

// Shortcut editing was moved to Settings > Keyboard Shortcuts.
// Omni menu shortcuts are now read-only display.

// Omni search (docs/ux/omni-menu-audit.md, stage 1: F3, F4, F5, F6, F9, F18)

describe("Omni search ranking (omniSearch)", () => {
    test("words match in any order (F4)", () => {
        expect(fuzzyMatchWords(queryTokens("map grad"), "Gradient Map")).not.toBe(null)
        expect(fuzzyMatchWords(queryTokens("grad map"), "Gradient Map")).not.toBe(null)
        expect(fuzzyMatchWords(queryTokens("map xyz"), "Gradient Map")).toBe(null)
    })

    test("one word is exactly the old single-pass match", () => {
        const m = fuzzyMatchWords(["blur"], "Slope Blur")
        expect(m !== null && m.score > 0).toBe(true)
    })

    test("a description matches only on a word prefix of 3+ letters (F5)", () => {
        const d = "Applies Gaussian blur to soften an image"
        expect(descriptionScore(["gaus"], d) > 0).toBe(true)
        expect(descriptionScore(["aussian"], d)).toBe(0)   // mid-word: no
        expect(descriptionScore(["ga"], d)).toBe(0)        // too short: no
        expect(descriptionScore(["gaus", "zzz"], d)).toBe(0)
    })

    test("a name hit outranks an alias hit, which outranks a description hit", () => {
        const byName = scoreOmniEntry("soft", { displayName: "Soft Light" })!
        const byAlias = scoreOmniEntry("soft", { displayName: "Blur", searchAliases: ["soften"] })!
        const byDesc = scoreOmniEntry("soft", { displayName: "Blur", description: "Softens edges" })!
        expect(byName.score).toBeGreaterThan(byAlias.score)
        expect(byAlias.score).toBeGreaterThan(byDesc.score)
        // Only a name hit carries highlight indices.
        expect(byName.nameIndices.length).toBeGreaterThan(0)
        expect(byAlias.nameIndices).toHaveLength(0)
    })

    // Over every entry the menu searches (OmniMenu's getAllItems: listed
    // nodes plus the signal presets), so a collision with any name or alias
    // shows up here.
    function rankedIds(query: string): string[] {
        const nodes = getNodeRegistry().getAll().filter(def => !def.internal && !def.placeholder).map(def => ({
            id: def.type as string,
            displayName: def.displayName,
            searchAliases: def.searchAliases ?? [],
            description: def.description,
        }))
        const presets = SIGNAL_PRESETS.map(p => ({
            id: `preset:${p.id}`,
            displayName: p.displayName,
            searchAliases: p.searchAliases,
            description: p.description,
        }))
        return rankOmniEntries(query, [...nodes, ...presets], item => item).map(r => r.item.id)
    }

    test("footage-on-black words rank Color Key first (unmultiply aliases)", () => {
        for (const query of ["remove black", "black background", "unmultiply", "unmult", "luma key"]) {
            const ids = rankedIds(query)
            expect(ids.length).toBeGreaterThan(0)
            expect(`${query}: ${ids[0]}`).toBe(`${query}: colorKey`)
        }
    })

    test("the unmultiply aliases do not outrank the nodes those words name", () => {
        const cases: [string, string][] = [["premultiply", "premultiplyAlpha"], ["multiply", "blend"], ["luminance", "luminance"], ["background", "solidColor"]]
        for (const [query, owner] of cases) {
            const ids = rankedIds(query)
            // Liveness: the owner is found at all, then it leads Color Key.
            expect(`${query}: ${ids.includes(owner)}`).toBe(`${query}: true`)
            const keyAt = ids.indexOf("colorKey")
            if (keyAt >= 0) expect(`${query}: ${ids.indexOf(owner) < keyAt}`).toBe(`${query}: true`)
        }
    })

    test("highlightRuns groups consecutive matched letters (F6)", () => {
        expect(highlightRuns("Gradient Map", [0, 1, 2, 3, 9, 10, 11])).toEqual([
            { text: "Grad", matched: true },
            { text: "ient ", matched: false },
            { text: "Map", matched: true },
        ])
        expect(highlightRuns("Blur", [])).toEqual([{ text: "Blur", matched: false }])
    })
})

describe("Omni search in the menu", () => {
    beforeEach(() => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={createTestGraph()} />)
    })

    test("painter words find the Image node, first (F3)", () => {
        for (const word of ["paint", "canvas", "sketch", "layer"]) {
            openOmniMenu()
            type("omni-search", word)
            expect(elementExists("omni-item-image")).toBe(true)
            // First row of the results: nothing sits above it.
            const imageY = getRect("omni-item-image").y
            for (const other of ["videoMonitor", "flipbook", "multiBlend"]) {
                if (elementExists(`omni-item-${other}`)) expect(imageY).toBeLessThan(getRect(`omni-item-${other}`).y)
            }
            pressKey("Escape", "Escape")
        }
    })

    test("reversed word order finds the node (F4)", () => {
        openOmniMenu()
        type("omni-search", "map grad")
        expect(elementExists("omni-item-gradientMap")).toBe(true)
    })

    test("a word from the description finds the node (F5)", () => {
        openOmniMenu()
        type("omni-search", "gaus")
        expect(elementExists("omni-item-blur")).toBe(true)
    })

    test("a highlighted label still reads as the whole name (F6)", () => {
        openOmniMenu()
        type("omni-search", "grad")
        expect(getText("omni-item-label-gradientMap")).toBe("Gradient Map")
    })

    test("keyboard moves keep the highlighted row inside the list (F9)", () => {
        openOmniMenu()
        magerie.setFocusByTestId("omni-search")
        flushAll()
        for (let i = 0; i < 14; i++) pressKey("ArrowDown", "ArrowDown")
        flushAll()
        // Liveness: the highlight really moved 14 rows.
        expect(getText("omni-debug-highlight")).toBe("14")
        const list = getRect("omni-list")
        const rowId = highlightedRowTestId()
        const row = getRect(rowId)
        expect(row.y).toBeGreaterThanOrEqual(list.y)
        expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 0.5)
        // Visible, not just inside the list: the card clips the list.
        const card = getRect("omni-menu")
        expect(row.y + row.height).toBeLessThanOrEqual(card.y + card.height + 0.5)
    })

    test("wrapping to the last row scrolls it fully into view (F9)", () => {
        openOmniMenu()
        magerie.setFocusByTestId("omni-search")
        flushAll()
        pressKey("ArrowUp", "ArrowUp")   // row 0 wraps to the last row
        flushAll()
        expect(getText("omni-debug-highlight")).not.toBe("0")
        const list = getRect("omni-list")
        const row = getRect(highlightedRowTestId())
        expect(row.y).toBeGreaterThanOrEqual(list.y)
        expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 0.5)
        // Visible, not just inside the list: the card clips the list.
        const card = getRect("omni-menu")
        expect(row.y + row.height).toBeLessThanOrEqual(card.y + card.height + 0.5)
    })
})

/** testID of the highlighted Nodes row: every rendered row, in screen order,
 *  indexed by the menu's debug highlight. */
function highlightedRowTestId(): string {
    const index = Number(getText("omni-debug-highlight"))
    const ids = [
        ...getNodeRegistry().getAll().map(def => `omni-item-${def.type}`),
        ...SIGNAL_PRESETS.map(p => `omni-item-preset:${p.id}`),
        // An empty search folds a family into one row.
        ...NODE_FAMILIES.map(f => `omni-family-${f.id}`),
    ]
    const rows = ids.filter(id => elementExists(id)).map(id => ({ id, y: getRect(id).y }))
    rows.sort((a, b) => a.y - b.y)
    return rows[index].id
}

describe("Omni search lists Library items (no Library tab)", () => {
    const exportedImage = (id: string, label: string) => ({
        id, type: "image", x: 100, y: 100, label, exported: true,
        inputs: [{ id: `${id}-in-image`, name: "Image", type: "image" as const }],
        outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" as const }],
        params: { assetRef: "", canvasWidth: 64, canvasHeight: 64 },
    })

    test("a typed name lists the Library item, named, kind beside it; Enter adds it", () => {
        const actions: NodeGraphAction[] = []
        const graph = { nodes: [exportedImage("img-z", "Zanzibar")], connections: [] } as unknown as Graph
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => { actions.push(a) }} />)
        openOmniMenu()
        type("omni-search", "zanzibar")
        const row = "omni-library-image-doc-img-z"
        expect(elementExists("omni-library-header")).toBe(true)
        expect(getText(`${row}-label`)).toBe("Zanzibar")
        expect(getText(`${row}-kind`)).toBe("Image")
        expectElement(row).toBeVisible()
        expectElement(row).toBeInsideOf("omni-list")
        expectElement(`${row}-label`).toMeetWCAG("AA")
        expect(auditLayout("omni-menu").filter(i => i.severity === "error")).toHaveLength(0)
        // The only match: highlighted, and the footer says where it is from.
        expect(getText("omni-debug-highlight")).toBe("0")
        expect(getText("omni-footer-text")).toBe("Image from In Document")
        const before = actions.length
        magerie.setFocusByTestId("omni-search")
        flushAll()
        pressKey("Enter", "Enter")
        flushAll()
        expect(elementExists("omni-menu")).toBe(false)
        expect(actions.length).toBeGreaterThan(before)
    })

    test("the Library group comes after the nodes", () => {
        const graph = { nodes: [exportedImage("img-b", "Blur Study")], connections: [] } as unknown as Graph
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)
        openOmniMenu()
        type("omni-search", "blur")
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(elementExists("omni-library-image-doc-img-b")).toBe(true)
        expect(getRect("omni-library-header").y).toBeGreaterThan(getRect("omni-item-blur").y)
        // The top row is still the node.
        expect(getText("omni-debug-highlight")).toBe("0")
    })

    test("an empty search, a chip or no match: no Library group", () => {
        const graph = { nodes: [exportedImage("img-m", "Moss")], connections: [] } as unknown as Graph
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} />)
        openOmniMenu()
        // Liveness: the node list is up.
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(elementExists("omni-library-header")).toBe(false)
        type("omni-search", "moss")
        expect(elementExists("omni-library-image-doc-img-m")).toBe(true)
        // A category chip narrows to nodes.
        click("omni-chip-INPUT")
        expect(elementExists("omni-library-header")).toBe(false)
        click("omni-chip-all")
        type("omni-search", "xyznotanodetype")
        expect(elementExists("omni-empty")).toBe(true)
        expect(elementExists("omni-library-header")).toBe(false)
    })
})

// Omni placement and memory (docs/ux/omni-menu-audit.md, stage 2: F7, F17, F2)

describe("Omni spawn placement (firstFreeSpot)", () => {
    const node = { x: 0, y: 0, width: 200, height: 100 }
    const wide = { x: -5000, y: -5000, width: 10000, height: 10000 }

    test("a free spot is kept", () => {
        expect(firstFreeSpot(node, [{ x: 500, y: 500, width: 200, height: 100 }], wide)).toEqual({ x: 0, y: 0 })
    })

    test("a taken spot steps down-right until clear", () => {
        const spot = firstFreeSpot(node, [{ x: 0, y: 0, width: 200, height: 100 }], wide)
        expect(spot.x).toBe(spot.y)
        expect(spot.x).toBeGreaterThan(0)
        expect(spot.x % SPAWN_STEP).toBe(0)
        // Clear of the occupant on at least one axis.
        expect(spot.x >= 200 || spot.y >= 100).toBe(true)
    })

    test("beside a selection: right of it, tops aligned, stepping down past a node there", () => {
        const sel = { x: 0, y: 0, width: 200, height: 100 }
        expect(spotBeside(sel, node, [sel], wide)).toEqual({ x: 200 + BESIDE_GAP, y: 0 })
        const spot = spotBeside(sel, node, [sel, { x: 200 + BESIDE_GAP, y: 0, width: 200, height: 100 }], wide)
        expect(spot?.x).toBe(200 + BESIDE_GAP)
        expect((spot?.y ?? 0) >= 100 && (spot?.y ?? 0) % SPAWN_STEP === 0).toBe(true)
    })

    test("beside a selection: nothing when the spot is off the view", () => {
        const sel = { x: 0, y: 0, width: 200, height: 100 }
        expect(spotBeside(sel, node, [sel], { x: -1000, y: -1000, width: 1100, height: 2000 })).toBe(null)
    })
})

describe("Omni adds land where you are, and never on a node (F7, F17)", () => {
    let added: GraphNodeLike[] = []
    type GraphNodeLike = { id: string; type: string; x: number; y: number; width?: number; height?: number }

    beforeEach(() => {
        added = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={createTestGraph()} onAction={(a: NodeGraphAction) => {
            if (a.type === "addNode") added.push(a.node as GraphNodeLike)
        }} />)
    })

    function addViaTab(query: string) {
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab")
        type("omni-search", query)
        pressKey("Enter", "Enter")
        flushAll()
    }

    test("Tab adds at the pointer when it is over the board (F7)", () => {
        moveTo(620, 420)
        addViaTab("sharpen")
        expect(added).toHaveLength(1)
        const n = added[0]
        const cx = n.x + (n.width ?? 0) / 2
        const cy = n.y + (n.height ?? 0) / 2
        const world = getNodeGraphViewport()
        expect(Math.abs(cx - (620 - world.x) / world.scale)).toBeLessThan(2)
        expect(Math.abs(cy - (420 - world.y) / world.scale)).toBeLessThan(2)
    })

    // A node's panel is chrome on the board: an add there would land under it.
    test("Tab over a node's panel adds at the view centre, not at the pointer (F7)", () => {
        const frame = {
            id: "vf1", type: "vectorFrame", x: 100, y: 100, label: "vf1",
            inputs: [], outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
            width: 300, height: 300, params: { width: 300, height: 300 },
        }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [frame], connections: [] } as Graph} onAction={(a: NodeGraphAction) => {
            if (a.type === "addNode") added.push(a.node as GraphNodeLike)
        }} />)
        // The last add's centre is at this screen point.
        const landsAt = (x: number, y: number) => {
            const n = added[added.length - 1]
            const world = getNodeGraphViewport()
            return Math.abs(n.x + (n.width ?? 0) / 2 - (x - world.x) / world.scale) < 2
                && Math.abs(n.y + (n.height ?? 0) / 2 - (y - world.y) / world.scale) < 2
        }
        // Liveness: on the bare board of this same mount the add follows the pointer.
        moveTo(1100, 700)
        addViaTab("sharpen")
        expect(added).toHaveLength(1)
        expect(landsAt(1100, 700)).toBe(true)
        // Nothing selected: an add selects itself, and with a selection a
        // keyboard add goes beside it (usability pass item 14).
        const bare = getRect("node-graph")
        const bx = bare.x + bare.width / 2, by = bare.y + 40
        pointerSequence([{ type: "down", x: bx, y: by, button: 0 }, { type: "up", x: bx, y: by, button: 0 }])
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([])

        click("vector-frame-tab-options-vf1")
        const r = getRect("vector-frame-popover-vf1")
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        moveTo(x, y)
        // Liveness: the pointer is on the panel.
        expect(magerie.hitTestPath(x, y).includes("vector-frame-popover-vf1")).toBe(true)
        addViaTab("sharpen")
        expect(added).toHaveLength(2)
        // At the view centre, which is clear: not at the pointer, nor a step
        // from it.
        const board = getRect("node-graph")
        expect(landsAt(board.x + board.width / 2, board.y + board.height / 2)).toBe(true)
    })

    test("two Tab adds in a row do not stack (F17)", () => {
        moveTo(620, 420)
        addViaTab("sharpen")
        addViaTab("sharpen")
        expect(added).toHaveLength(2)
        const [a, b] = added
        // Sized, or the overlap test below would pass for free.
        expect((a.width ?? 0) > 0 && (a.height ?? 0) > 0).toBe(true)
        const overlap = a.x < b.x + (b.width ?? 0) && b.x < a.x + (a.width ?? 0)
            && a.y < b.y + (b.height ?? 0) && b.y < a.y + (a.height ?? 0)
        expect(overlap).toBe(false)
    })

    // The name tag under a node is part of it: an add just below a node, clear
    // of its body, landed on its name.
    test("Tab just below a node adds clear of its name tag", () => {
        const src = createGraphNode({ type: "noise", x: 100, y: 100, id: "src" })
        const srcRight = 100 + (src.width ?? 0)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [src], connections: [] } as Graph} onAction={(a: NodeGraphAction) => {
            if (a.type === "addNode") added.push(a.node as GraphNodeLike)
        }} />)
        // A first add on bare board gives the size, then a click there clears
        // the selection it takes (a selection sends the next add beside it).
        const board = getRect("node-graph")
        moveTo(board.x + board.width - 150, board.y + board.height - 150)
        addViaTab("sharpen")
        expect(added).toHaveLength(1)
        const { width: w = 0, height: h = 0 } = added[0]
        expect(w > 0 && h > 0).toBe(true)
        const bx = board.x + board.width / 2, by = board.y + 40
        pointerSequence([{ type: "down", x: bx, y: by, button: 0 }, { type: "up", x: bx, y: by, button: 0 }])
        flushAll()
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([])
        // The name tag, in world px.
        const vp = getNodeGraphViewport()
        const pill = getRect("node-title-pill-src")
        const tag = { x: (pill.x - vp.x) / vp.scale, y: (pill.y - vp.y) / vp.scale, width: pill.width / vp.scale, height: pill.height / vp.scale }
        // The body as drawn, and its tag the band's gap under it.
        const body = getRect("node-src")
        const bottom = (body.y + body.height - vp.y) / vp.scale
        expect(Math.abs(tag.y - bottom - PILL_BELOW_GAP) < 1, `tag top ${tag.y}, body bottom ${bottom}`).toBe(true)
        // Asked spot: 14 px under the body, clear of it by more than the gap.
        const askX = 100, askY = bottom + 14
        moveTo((askX + w / 2) * vp.scale + vp.x, (askY + h / 2) * vp.scale + vp.y)
        addViaTab("sharpen")
        expect(added).toHaveLength(2)
        const n = added[1]
        const overlaps = n.x < tag.x + tag.width && tag.x < n.x + w && n.y < tag.y + tag.height && tag.y < n.y + h
        expect(overlaps, `the add at (${n.x}, ${n.y}) lies on the name tag at (${tag.x}, ${tag.y})`).toBe(false)
        expect(n.x < srcRight && 100 < n.x + w && n.y < bottom && 100 < n.y + h, "and not on the node").toBe(false)
    })

    test("with a node selected, Tab adds right of it, clear of the nodes there", () => {
        // Usability pass: Tab > Levels > Enter
        // landed at the pointer, over a Monitor and a Flipbook's ports, and
        // had to be moved before it could be wired. With a node selected the
        // add sits right of it, where its wire goes; a node already there
        // pushes it down.
        const box = { width: 200, height: 120, inputs: [], outputs: [] }
        const graph = {
            nodes: [
                { id: "src", type: "noise", label: "Noise", x: 100, y: 100, ...box },
                { id: "block", type: "noise", label: "Noise", x: 340, y: 100, ...box },
            ],
            connections: [],
        } as unknown as Graph
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => {
            if (a.type === "addNode") added.push(a.node as GraphNodeLike)
        }} />)
        expect(selectNode("src")).toBe(true)
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual(["src"])
        // The pointer on bare board well away from both: F7 alone lands the add here.
        const board = getRect("node-graph")
        moveTo(board.x + board.width - 150, board.y + board.height - 150)
        addViaTab("sharpen")
        expect(added).toHaveLength(1)
        const n = added[0]
        // Sized, or the overlap checks would pass for free.
        expect((n.width ?? 0) > 0 && (n.height ?? 0) > 0).toBe(true)
        const right = n.x - (100 + 200)
        expect(right > 0 && right <= 120, `left edge ${right} px right of the selected node`).toBe(true)
        expect(n.y >= 100, `top ${n.y}, the selected node's at 100`).toBe(true)
        const overlaps = (o: { x: number; y: number }) => n.x < o.x + 200 && o.x < n.x + (n.width ?? 0)
            && n.y < o.y + 120 && o.y < n.y + (n.height ?? 0)
        expect(overlaps({ x: 100, y: 100 }) || overlaps({ x: 340, y: 100 })).toBe(false)
    })
})

function getNodeGraphViewport(): { x: number; y: number; scale: number } {
    return JSON.parse(getText("debug-viewport")) as { x: number; y: number; scale: number }
}

describe("Omni recents (F2)", () => {
    test("the node just added leads a Recent group on the next empty search", () => {
        mountTestHarness(<SettingsProvider><NodeGraphTestWrapper initialGraph={createTestGraph()} /></SettingsProvider>)
        openOmniMenu()
        type("omni-search", "posterize")
        pressKey("Enter", "Enter")
        flushAll()
        openOmniMenu()
        expect(elementExists("omni-recent-posterize")).toBe(true)
        expect(getText("omni-recent-label-posterize")).toBe("Posterize")
        // First row of the list, above the first category.
        expect(getRect("omni-recent-posterize").y).toBeLessThan(getRect("omni-item-image").y)
        // A search hides the Recent group.
        type("omni-search", "blur")
        expect(elementExists("omni-recent-posterize")).toBe(false)
    })
})

// Omni card (docs/ux/omni-menu-audit.md, stage 3: F5, F10, F11, F14, F15, F16)

describe("Omni card", () => {
    const exportedImage = (id: string, label: string) => ({
        id, type: "image", x: 100, y: 100, label, exported: true,
        inputs: [{ id: `${id}-in-image`, name: "Image", type: "image" as const }],
        outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" as const }],
        params: { assetRef: "", canvasWidth: 64, canvasHeight: 64 },
    })
    const graphWithAsset = () => ({ nodes: [exportedImage("img-a", "Moss")], connections: [] } as unknown as Graph)

    test("the card keeps one height through results, no results and the Library (F16)", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={createTestGraph()} />)
        openOmniMenu()
        const full = getRect("omni-menu").height
        type("omni-search", "xyznotanodetype")
        expect(elementExists("omni-empty")).toBe(true)
        expect(getRect("omni-menu").height).toBe(full)
        pressKey("Escape", "Escape")
        expect(elementExists("omni-menu")).toBe(false)
        openLibrary()
        expect(elementExists("omni-kind-all")).toBe(true)
        expect(getRect("omni-menu").height).toBe(full)
        expect(auditLayout("omni-menu").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("the footer says what the highlighted node does (F5)", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={createTestGraph()} />)
        openOmniMenu()
        type("omni-search", "blur")
        const blur = getNodeRegistry().get("blur")!
        expect(getText("omni-footer-text")).toBe(blur.description)
        expectElement("omni-footer-text").toBeVisible()
        expectElement("omni-footer-text").toBeInsideOf("omni-menu")
        expectElement("omni-footer-text").toMeetWCAG("AA")
        // It follows the highlight.
        magerie.setFocusByTestId("omni-search")
        flushAll()
        pressKey("ArrowDown", "ArrowDown")
        expect(getText("omni-debug-highlight")).toBe("1")
        expect(getText("omni-footer-text") === blur.description).toBe(false)
    })

    test("the footer names a Library asset's kind and source (F5)", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graphWithAsset()} />)
        openLibrary()
        expect(elementExists("omni-asset-image-doc-img-a")).toBe(true)
        expect(getText("omni-footer-text")).toBe("Image from In Document")
    })

    test("Shift+Tab opens the Library panel, named, with its kind chips (F11)", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graphWithAsset()} />)
        openLibrary()
        expect(elementExists("omni-menu")).toBe(true)
        expect(getText("omni-library-title")).toBe("Library")
        expectElement("omni-library-title").toBeVisible()
        expectElement("omni-library-title").toBeInsideOf("omni-menu")
        expectElement("omni-library-title").toMeetWCAG("AA")
        expect(elementExists("omni-kind-all")).toBe(true)
        // The node chips are the search's.
        expect(elementExists("omni-chips")).toBe(false)
        expect(elementExists("omni-asset-image-doc-img-a")).toBe(true)
        expect(auditLayout("omni-menu").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("kind chips narrow the Library (F11)", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graphWithAsset()} />)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab", magerie.Modifier.Shift)
        expect(elementExists("omni-asset-image-doc-img-a")).toBe(true)
        click("omni-kind-brush")
        expect(elementExists("omni-asset-image-doc-img-a")).toBe(false)
        click("omni-kind-image")
        expect(elementExists("omni-asset-image-doc-img-a")).toBe(true)
    })

    test("closing the menu gives focus back to the board (F14)", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={createTestGraph()} />)
        openOmniMenu()
        flushAll()
        expect(elementExists("omni-menu")).toBe(true)
        pressKey("Escape", "Escape")
        flushAll()
        expect(elementExists("omni-menu")).toBe(false)
        expect(magerie.getFocusedTestId?.()).toBe("node-graph")
    })
})

// Alt-released wire opens a filtered, wiring search (audit stage 4: F1)

// A double-click is a point the user chose, as a drop is: what it adds lands
// there, centred on it, even beside nodes. The bug: at the top left of
// the board a double-clicked Frame landed far down-right, off the view; the
// add stepped down-right through every node in its way (F17's keyboard rule).
describe("A double-click add lands where you double-clicked", () => {
    type Added = { type: string; x: number; y: number; width?: number; height?: number }
    const views = [
        { name: "unpanned", vp: { x: 0, y: 0, scale: 1 } },
        { name: "panned to the board's top left", vp: { x: 1500, y: 900, scale: 1 } },
        { name: "zoomed out, panned", vp: { x: 300, y: 200, scale: 0.5 } },
        { name: "zoomed in, panned", vp: { x: -400, y: -300, scale: 2 } },
    ]
    const points: [string, number, number][] = [["top left", 90, 90], ["off centre", 900, 260]]

    for (const { name, vp } of views) {
        for (const [where, sx, sy] of points) {
            test(`a Frame, ${name}, ${where}`, () => {
                const added: Added[] = []
                const wx = (sx - vp.x) / vp.scale
                const wy = (sy - vp.y) / vp.scale
                // Nodes down-right and down-left of the point, clear of it,
                // inside the Frame's box once it is centred there.
                const near = [
                    createGraphNode({ type: "blur", x: wx + 60 / vp.scale + 20, y: wy + 40 / vp.scale + 20 }),
                    createGraphNode({ type: "sharpen", x: wx - 260, y: wy + 120 }),
                ]
                mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: near, connections: [] } as Graph} initialViewport={vp}
                    onAction={(a: NodeGraphAction) => { if (a.type === "addNode") added.push(a.node as Added) }} />)
                flushAll()
                for (let i = 0; i < 2; i++) {
                    pointerSequence([
                        { type: "down", x: sx, y: sy, button: 0 },
                        { type: "up", x: sx, y: sy, button: 0 },
                    ])
                }
                expect(elementExists("omni-menu")).toBe(true)
                type("omni-search", "Frame")
                click("omni-item-vectorFrame")
                flushAll()
                expect(added).toHaveLength(1)
                const f = added[0]
                expect(f.type).toBe("vectorFrame")
                const w = f.width ?? 0, h = f.height ?? 0
                // Liveness: centred on the point, it covers a node, so a
                // step clear would move it.
                const covers = near.some(n => wx - w / 2 < n.x + (n.width ?? 0) && n.x < wx + w / 2 && wy - h / 2 < n.y + (n.height ?? 0) && n.y < wy + h / 2)
                expect(covers).toBe(true)
                expect([Math.round(f.x + w / 2), Math.round(f.y + h / 2)]).toEqual([Math.round(wx), Math.round(wy)])
            })
        }
    }
})

describe("Wire search: which nodes a wire can go to (F1)", () => {
    test("an image output lists nodes that take an image", () => {
        const fits = nodeTypesCompatibleWithWire({ portType: "image", sourceIsOutput: true })
        expect(fits.has("blur")).toBe(true)
        expect(fits.has("gradientMap")).toBe(true)
        expect(fits.has("noise")).toBe(false)     // a generator takes no image
    })

    test("a Character (a Skeleton's output) lists Scene and the Skeleton (its Skeleton input), and no other node with a mesh input (port review B5)", () => {
        const fits = nodeTypesCompatibleWithWire({ portType: "skeleton", sourceIsOutput: true })
        expect(fits.has("scene")).toBe(true)
        expect([...fits].filter(t => t !== "scene").sort()).toEqual(["skeleton"])
        // Liveness: a mesh output still lists Bake and the Skeleton's Mesh inputs.
        const mesh = nodeTypesCompatibleWithWire({ portType: "mesh", sourceIsOutput: true })
        expect([mesh.has("bake"), mesh.has("skeleton"), mesh.has("scene")]).toEqual([true, true, true])
    })

    test("dragged back from a mesh input: a Scene's and Bake's both list Skeleton, by its Mesh output (port review B5, docs/design/3d-skeleton-mesh-ports.md)", () => {
        expect(nodeTypesCompatibleWithWire({ portType: "mesh", sourceIsOutput: false, nodeType: "scene" }).has("skeleton")).toBe(true)
        const bake = nodeTypesCompatibleWithWire({ portType: "mesh", sourceIsOutput: false, nodeType: "bake" })
        expect([bake.has("skeleton"), bake.has("mesh")]).toEqual([true, true])
    })

    test("a number input lists nodes that feed a number", () => {
        const fits = nodeTypesCompatibleWithWire({ portType: "number", sourceIsOutput: false })
        expect(fits.has("number")).toBe(true)
        expect(fits.has("blur")).toBe(false)      // outputs an image, not a number
    })
})

describe("Wire search in the board (F1)", () => {
    let actions: NodeGraphAction[] = []
    beforeEach(() => {
        actions = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={createTestGraph()} onAction={(a: NodeGraphAction) => { actions.push(a) }} />)
    })

    function altReleaseWireFromNoise() {
        expect(dragPortTo("noise-1", "noise-1-out-image", 640, 420)).toBe(true)
        pointerSequence([{ type: "up", x: 640, y: 420, modifiers: magerie.Modifier.Alt }])
    }

    test("Alt+release opens the menu filtered to the wire, default first", () => {
        altReleaseWireFromNoise()
        expect(elementExists("omni-menu")).toBe(true)
        expect(getText("omni-wire-label")).toBe("Nodes that take an image")
        expect(elementExists("omni-library-title")).toBe(false)
        // Every category the wire reaches: no chips.
        expect(elementExists("omni-chips")).toBe(false)
        // The image default (an Image node) leads, highlighted.
        expect(elementExists("omni-default-image")).toBe(true)
        expect(getText("omni-debug-highlight")).toBe("0")
        expect(getRect("omni-default-image").y).toBeLessThan(getRect("omni-item-sharpen").y)
        // Nothing that cannot take an image.
        expect(elementExists("omni-item-noise")).toBe(false)
        expect(elementExists("omni-item-number")).toBe(false)
        // Nothing was spawned yet.
        expect(actions.some(a => a.type === "addNodeWithConnection")).toBe(false)
    })

    test("Tab and Shift+Tab on a wire's search change nothing: no chips, no Library", () => {
        altReleaseWireFromNoise()
        type("omni-search", "blur")
        expect(elementExists("omni-item-blur")).toBe(true)
        pressKey("Tab", "Tab")
        pressKey("Tab", "Tab", magerie.Modifier.Shift)
        expect(elementExists("omni-menu")).toBe(true)
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(getText("omni-wire-label")).toBe("Nodes that take an image")
        expect(elementExists("omni-kind-all")).toBe(false)
    })

    test("the chosen node is added wired to the port", () => {
        altReleaseWireFromNoise()
        type("omni-search", "blur")
        pressKey("Enter", "Enter")
        flushAll()
        expect(elementExists("omni-menu")).toBe(false)
        const add = actions.find(a => a.type === "addNodeWithConnection") as Extract<NodeGraphAction, { type: "addNodeWithConnection" }> | undefined
        expect(add !== undefined).toBe(true)
        expect(add!.node.type).toBe("blur")
        expect(add!.connection.fromNodeId).toBe("noise-1")
        expect(add!.connection.fromPortId).toBe("noise-1-out-image")
        expect(add!.connection.toNodeId).toBe(add!.node.id)
    })

    test("a plain release still spawns the default, with no menu", () => {
        expect(dragPortTo("noise-1", "noise-1-out-image", 640, 420)).toBe(true)
        pointerSequence([{ type: "up", x: 640, y: 420 }])
        const add = actions.find(a => a.type === "addNodeWithConnection") as Extract<NodeGraphAction, { type: "addNodeWithConnection" }> | undefined
        expect(add !== undefined).toBe(true)
        expect(add!.node.type).toBe("image")
        expect(elementExists("omni-menu")).toBe(false)
    })
})

// Node descriptions are user copy now: the Omni footer shows them (stage 5)

describe("Node descriptions read as one footer line", () => {
    test("every node in the menu has a short description with no em dash", () => {
        const problems: string[] = []
        const defs = getNodeRegistry().getAll().filter(def => !def.internal && !def.placeholder)
        expect(defs.length).toBeGreaterThan(50)   // liveness: the registry is populated
        for (const def of defs) {
            const d = def.description ?? ""
            if (d.trim().length === 0) problems.push(`${def.type}: empty`)
            if (d.includes("—")) problems.push(`${def.type}: em dash`)
            // The footer is one line in a 560 px card; longer text ellipsizes.
            if (d.length > 90) problems.push(`${def.type}: ${d.length} chars`)
        }
        expect(problems.join("; ")).toBe("")
    })
})

// F17 for Library adds: a click-add steps clear too, as one group

// The step clear stays on the board you see: a step whose centre would leave
// the view is not taken, and with no clear spot in view the add keeps the
// pointer's spot (a big Frame beside dense content walked off the view).
describe("Omni spawn placement stays in view", () => {
    const view = { x: 0, y: 0, width: 800, height: 600 }
    const node = { x: 100, y: 100, width: 200, height: 100 }

    test("a clear spot in view is still found by stepping", () => {
        const spot = firstFreeSpot(node, [{ x: 100, y: 100, width: 200, height: 100 }], view)
        expect(spot.x).toBe(spot.y)
        expect(spot.x).toBeGreaterThan(100)
        expect(spot.x + 100 <= 800 && spot.y + 50 <= 600).toBe(true)
    })

    test("with no clear spot in view, the asked spot is kept", () => {
        expect(firstFreeSpot(node, [{ x: 0, y: 0, width: 4000, height: 4000 }], view)).toEqual({ x: 100, y: 100 })
    })

    test("a clear spot whose centre is past the view's edge is not taken", () => {
        const near = { x: 600, y: 500, width: 200, height: 100 }
        // The first clear step is (728, 628): its centre (828, 678) is off
        // the 800 x 600 view.
        expect(firstFreeSpot(near, [{ ...near }], view)).toEqual({ x: 600, y: 500 })
    })

    test("a group keeps its place when it can't step clear in view", () => {
        const brush = { x: 100, y: 100, width: 200, height: 300 }
        const shape = { x: -120, y: 100, width: 200, height: 200 }
        expect(groupClearOffset([brush, shape], [{ x: -1000, y: -1000, width: 6000, height: 6000 }], view)).toEqual({ dx: 0, dy: 0 })
    })

    test("a Tab add of a Frame beside dense content stays on the view, zoomed out and panned", () => {
        const vp = { x: 200, y: 150, scale: 0.5 }
        const px = 420, py = 330
        const wx = (px - vp.x) / vp.scale, wy = (py - vp.y) / vp.scale
        // A wall of nodes all round the pointer, a hole at the pointer itself.
        const wall = []
        for (let gx = -1600; gx <= 4000; gx += 230) {
            for (let gy = -1200; gy <= 3000; gy += 170) {
                if (Math.abs(gx) < 300 && Math.abs(gy) < 250) continue
                wall.push(createGraphNode({ type: "blur", x: wx + gx, y: wy + gy }))
            }
        }
        const added: { type: string; x: number; y: number; width?: number; height?: number }[] = []
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: wall, connections: [] } as Graph} initialViewport={vp}
            onAction={(a: NodeGraphAction) => { if (a.type === "addNode") added.push(a.node as typeof added[number]) }} />)
        flushAll()
        moveTo(px, py)
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab")
        type("omni-search", "Frame")
        click("omni-item-vectorFrame")
        flushAll()
        expect(added).toHaveLength(1)
        const f = added[0]
        // No spot in view clears the wall, so it keeps the pointer's: centred on it.
        expect([Math.round(f.x + (f.width ?? 0) / 2), Math.round(f.y + (f.height ?? 0) / 2)]).toEqual([Math.round(wx), Math.round(wy)])
    })
})

describe("Library click-adds step clear of existing nodes (F17)", () => {
    test("a group moves as one, keeping its own layout", () => {
        const brush = { x: 0, y: 0, width: 200, height: 300 }
        const shape = { x: -220, y: 0, width: 200, height: 200 }
        const wide = { x: -5000, y: -5000, width: 10000, height: 10000 }
        const { dx, dy } = groupClearOffset([brush, shape], [{ x: 0, y: 0, width: 200, height: 300 }], wide)
        expect(dx).toBe(dy)
        expect(dx).toBeGreaterThan(0)
        expect(groupClearOffset([brush, shape], [], wide)).toEqual({ dx: 0, dy: 0 })
    })

    test("adding the same Library asset twice does not stack it", () => {
        const exported = {
            id: "img-lib", type: "image", x: -2000, y: -2000, label: "Moss", exported: true,
            inputs: [{ id: "img-lib-in-image", name: "Image", type: "image" as const }],
            outputs: [{ id: "img-lib-out-image", name: "Image", type: "image" as const }],
            params: { assetRef: "", canvasWidth: 64, canvasHeight: 64 },
        }
        const added: { x: number; y: number; width?: number; height?: number }[] = []
        mountTestHarness(<NodeGraphTestWrapper
            initialGraph={{ nodes: [exported], connections: [] } as unknown as Graph}
            onAction={(a: NodeGraphAction) => { if (a.type === "addNodes") added.push(...(a.nodes as typeof added)) }}
        />)
        for (let i = 0; i < 2; i++) {
            openLibrary()
            magerie.setFocusByTestId("omni-search")
            flushAll()
            expect(elementExists("omni-asset-image-doc-img-lib")).toBe(true)
            pressKey("Enter", "Enter")
            flushAll()
        }
        expect(added).toHaveLength(2)
        const [a, b] = added
        const overlap = a.x < b.x + (b.width ?? 0) && b.x < a.x + (a.width ?? 0)
            && a.y < b.y + (b.height ?? 0) && b.y < a.y + (a.height ?? 0)
        expect(overlap).toBe(false)
    })
})
