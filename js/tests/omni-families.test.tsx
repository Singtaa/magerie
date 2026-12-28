// Node families and category chips in the Omni menu, for a fast growing node
// count. A family (NODE_FAMILIES) folds its nodes into one row on an empty
// search, opens in place, and tags its nodes in search; chips narrow the list
// to one category; adds rank near ties.

import React from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    beforeEach,
    mountTestHarness,
    elementExists,
    pressKey,
    type,
    click,
    flushAll,
    getRect,
    getText,
    auditLayout,
    hover,
    clearInput,
    primaryModifier,
} from "./framework"
import { getNodeRegistry, NODE_FAMILIES } from "../src/nodes"
import type { NodeDefinition } from "../src/nodes"
import type { Graph } from "../src/node-graph/types"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { openOmniFamilies } from "./node-graph-utils"
import { SettingsProvider } from "../src/settings"
import { rankOmniEntries, usageBoost, USE_BOOST_MAX, scoreOmniEntry } from "../src/node-graph/omniSearch"
import { createMCPContext } from "../src/mcp"
import type { MCPAppRefs } from "../src/mcp/types"

const SHIFT = magerie.Modifier.Shift

function openOmniMenu() {
    magerie.setFocusByTestId("node-graph")
    pressKey("p", "KeyP", primaryModifier())
}

const emptyGraph = (): Graph => ({ nodes: [], connections: [] })

/** The menu's nodes: registered, not internal, not a stand-in. */
function menuDefs(): NodeDefinition[] {
    return getNodeRegistry().getAll().filter(d => !d.internal && !d.placeholder)
}

const FLOOD_MEMBERS = ["floodFill", "floodFillToBBoxSize", "floodFillToGradient", "floodFillToPosition", "floodFillToRandomColor", "floodFillToRandomGrayscale"]

describe("Node families: the one list", () => {
    test("every family a node names is listed, in the node's own category", () => {
        const byId = new Map<string, { category: string }>(NODE_FAMILIES.map(f => [f.id, f]))
        const withFamily = menuDefs().filter(d => d.family)
        // Liveness: the sweep has nodes to check.
        expect(withFamily.length).toBeGreaterThan(40)
        for (const def of withFamily) {
            const family = byId.get(def.family!)
            expect(family !== undefined, `${def.type}: family ${def.family} is not in NODE_FAMILIES`).toBe(true)
            expect(family!.category, `${def.type}: family ${def.family}'s category`).toBe(def.category)
        }
    })

    test("a family with nodes has at least two, and no two families share a name", () => {
        const labels = NODE_FAMILIES.map(f => f.label)
        expect(new Set(labels).size).toBe(labels.length)
        for (const f of NODE_FAMILIES) {
            const members = menuDefs().filter(d => d.family === f.id).length
            // Creature has its parts only in a build with them (src/core/mesh/parts/README.md).
            if (members === 0) continue
            expect(members >= 2, `family ${f.id} has ${members} node: a one-node family is a name with nothing to fold`).toBe(true)
        }
    })

    test("the registry refuses a family outside the list or in another category", () => {
        const blur = getNodeRegistry().get("blur")!
        const wrongCategory = { ...blur, type: "familyProbeA", family: "creature" } as unknown as NodeDefinition
        const unknown = { ...blur, type: "familyProbeB", family: "notAFamily" } as unknown as NodeDefinition
        expect(() => getNodeRegistry().register(wrongCategory)).toThrow("category 3D, not FILTERS")
        expect(() => getNodeRegistry().register(unknown)).toThrow("not in NODE_FAMILIES")
        // Refused before it was stored: nothing leaks into later suites.
        expect(getNodeRegistry().get("familyProbeA" as never)).toBeUndefined()
        expect(getNodeRegistry().get("familyProbeB" as never)).toBeUndefined()
    })

    test("the agent catalog carries the family, and a keyword finds a family's nodes", () => {
        const refs = {
            getGraph: () => emptyGraph(), getDocumentName: () => "t.mage", getFilePath: () => null, getIsDirty: () => false,
            dispatchAction: () => {}, getBridge: () => null, pipeline: { getNodeOutput: () => null, execute: () => {} },
            undo: () => {}, redo: () => {}, getCanUndo: () => false, getCanRedo: () => false,
        } as unknown as MCPAppRefs
        const ctx = createMCPContext(refs)
        expect(ctx.searchNodes().find(e => e.type === "levels")?.family).toBe("Adjustments")
        expect(ctx.searchNodes().find(e => e.type === "image")?.family).toBeUndefined()
        const found = ctx.searchNodes("adjustments").map(e => e.type)
        expect(found).toContain("levels")
        expect(found).toContain("curves")
    })
})

describe("Omni families: an empty search folds them", () => {
    beforeEach(() => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={emptyGraph()} />)
        openOmniMenu()
    })

    test("a family is one row with its count; a press opens it in place and a second closes it", () => {
        expect(elementExists("omni-family-floodFill")).toBe(true)
        expect(getText("omni-family-floodFill-label")).toBe("Flood Fill")
        expect(getText("omni-family-floodFill-count")).toBe(String(FLOOD_MEMBERS.length))
        for (const t of FLOOD_MEMBERS) expect(elementExists(`omni-item-${t}`), `${t} folded`).toBe(false)

        click("omni-chip-FILTERS")
        click("omni-family-floodFill")
        for (const t of FLOOD_MEMBERS) expect(elementExists(`omni-item-${t}`), `${t} listed`).toBe(true)
        // The nodes sit in from the family row, and under it.
        const family = getRect("omni-family-floodFill-label")
        const first = getRect("omni-item-label-floodFill")
        expect(first.x).toBeGreaterThan(family.x + 8)
        expect(first.y).toBeGreaterThan(family.y)

        click("omni-family-floodFill")
        for (const t of FLOOD_MEMBERS) expect(elementExists(`omni-item-${t}`), `${t} folded again`).toBe(false)
    })

    test("a family row stands as tall as a node row, and reads", () => {
        click("omni-chip-FILTERS")
        const family = getRect("omni-family-warp")
        const node = getRect("omni-item-sharpen")
        expect(Math.abs(family.height - node.height), `family ${family.height} vs node ${node.height}`).toBeLessThan(0.5)
        expectElement("omni-family-warp-label").toBeVisible()
        expectElement("omni-family-warp-label").toMeetWCAG("AA")
        expectElement("omni-family-warp-count").toMeetWCAG("AA")
        expectElement("omni-family-warp").toBeInsideOf("omni-menu")
        expect(auditLayout("omni-menu").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("keys: Right opens the highlighted family, Left closes it from one of its nodes, Enter toggles", () => {
        click("omni-chip-FILTERS")
        hover("omni-family-floodFill")
        magerie.setFocusByTestId("omni-search")
        flushAll()
        const familyIndex = getText("omni-debug-highlight")
        pressKey("ArrowRight", "ArrowRight")
        expect(elementExists("omni-item-floodFillToGradient")).toBe(true)
        pressKey("ArrowDown", "ArrowDown")
        expect(getText("omni-debug-highlight")).toBe(String(Number(familyIndex) + 1))
        pressKey("ArrowLeft", "ArrowLeft")
        expect(elementExists("omni-item-floodFillToGradient")).toBe(false)
        expect(getText("omni-debug-highlight")).toBe(familyIndex)
        pressKey("Enter", "Enter")
        expect(elementExists("omni-item-floodFillToGradient")).toBe(true)
        // Enter on a family opens it; the menu stays.
        expect(elementExists("omni-menu")).toBe(true)
    })

    test("every menu node is one press away: open each family and its nodes are listed", () => {
        openOmniFamilies()
        const missing = menuDefs().map(d => d.type).filter(t => !elementExists(`omni-item-${t}`))
        expect(missing, `not listed: ${missing.join(", ")}`).toHaveLength(0)
    })

    test("a node row that was in an open family lines up with the others once a search lists it", () => {
        // The engine resets a dropped paddingLeft to 0, not to a
        // paddingHorizontal value: the row lost its inset.
        click("omni-chip-FILTERS")
        click("omni-family-floodFill")
        click("omni-chip-all")
        type("omni-search", "gray")
        const member = getRect("omni-item-label-floodFillToRandomGrayscale")
        const loose = getRect("omni-item-label-luminance")
        expect(Math.abs(member.x - loose.x), `member at ${member.x}, Luminance at ${loose.x}`).toBeLessThan(0.5)
    })
})

describe("Omni chips: one category", () => {
    beforeEach(() => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={emptyGraph()} />)
        openOmniMenu()
    })

    test("a chip lists one category, search included; All lists every one", () => {
        expectElement("omni-chips").toBeVisible()
        expectElement("omni-chips").toBeInsideOf("omni-menu")
        expectElement("omni-chip-FILTERS").toMeetWCAG("AA")
        expect(elementExists("omni-item-image")).toBe(true)
        click("omni-chip-FILTERS")
        expect(elementExists("omni-item-image")).toBe(false)
        expect(elementExists("omni-family-warp")).toBe(true)
        type("omni-search", "noise")
        expect(elementExists("omni-item-noise")).toBe(false)
        clearInput("omni-search")
        type("omni-search", "sharp")
        expect(elementExists("omni-item-sharpen")).toBe(true)
        click("omni-chip-all")
        clearInput("omni-search")
        type("omni-search", "noise")
        expect(elementExists("omni-item-noise")).toBe(true)
    })

    // What each chip shows, told apart by one node of its own category.
    const showsChip = (chip: "all" | "INPUT" | "GENERATORS" | "OUTPUT") => {
        const image = elementExists("omni-item-image"), noise = elementExists("omni-item-noise")
        const monitor = elementExists("omni-item-videoMonitor")
        if (chip === "all") return image && noise && monitor
        if (chip === "INPUT") return image && !noise && !monitor
        if (chip === "GENERATORS") return !image && noise && !monitor
        return !image && !noise && monitor
    }

    test("Tab steps the chips, Shift+Tab steps back, both wrap", () => {
        magerie.setFocusByTestId("omni-search")
        flushAll()
        expect(showsChip("all")).toBe(true)
        pressKey("Tab", "Tab")
        expect(showsChip("INPUT")).toBe(true)
        pressKey("Tab", "Tab")
        expect(showsChip("GENERATORS")).toBe(true)
        pressKey("Tab", "Tab", SHIFT)
        pressKey("Tab", "Tab", SHIFT)
        expect(showsChip("all")).toBe(true)
        // Back past All wraps to the last chip.
        pressKey("Tab", "Tab", SHIFT)
        expect(showsChip("OUTPUT")).toBe(true)
        pressKey("Tab", "Tab")
        expect(showsChip("all")).toBe(true)
        // Still the node chips throughout.
        expect(elementExists("omni-chips")).toBe(true)
    })

    test("with a search typed, Tab steps the chips over the matches", () => {
        magerie.setFocusByTestId("omni-search")
        flushAll()
        type("omni-search", "blur")
        expect(elementExists("omni-item-blur")).toBe(true)
        pressKey("Tab", "Tab")
        expect(elementExists("omni-item-blur")).toBe(false)
        pressKey("Tab", "Tab")
        pressKey("Tab", "Tab")
        // Filters: the search kept its text.
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(getText("omni-search")).toBe("blur")
    })

    test("in the Library panel, Tab steps its kind chips", () => {
        const image = {
            id: "img-k", type: "image", x: 100, y: 100, label: "Kiwi", exported: true,
            inputs: [{ id: "img-k-in-image", name: "Image", type: "image" as const }],
            outputs: [{ id: "img-k-out-image", name: "Image", type: "image" as const }],
            params: { assetRef: "", canvasWidth: 64, canvasHeight: 64 },
        }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={{ nodes: [image], connections: [] } as unknown as Graph} />)
        // Shift+Tab on the board: the Library panel.
        magerie.setFocusByTestId("node-graph")
        flushAll()
        pressKey("Tab", "Tab", SHIFT)
        magerie.setFocusByTestId("omni-search")
        flushAll()
        const tile = "omni-asset-image-doc-img-k"
        expect(elementExists(tile)).toBe(true)
        pressKey("Tab", "Tab")
        // Brushes: no image tile.
        expect(elementExists("omni-kind-brush")).toBe(true)
        expect(elementExists(tile)).toBe(false)
        pressKey("Tab", "Tab")
        // Images.
        expect(elementExists(tile)).toBe(true)
        pressKey("Tab", "Tab", SHIFT)
        expect(elementExists(tile)).toBe(false)
    })

    test("Tab the OS's way reaches the menu and steps a chip", () => {
        magerie.setFocusByTestId("omni-search")
        flushAll()
        expect(elementExists("omni-chips")).toBe(true)
        expect(magerie._sendOSKeyForTests("Tab", 0)).toBe(true)
        flushAll()
        expect(elementExists("omni-chips")).toBe(true)
        expect(showsChip("INPUT")).toBe(true)
    })
})

describe("Omni search: flat, tagged by family", () => {
    beforeEach(() => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={emptyGraph()} />)
        openOmniMenu()
    })

    test("a family's nodes list flat, each tagged with the family; a loose node has no tag", () => {
        type("omni-search", "flood")
        expect(elementExists("omni-family-floodFill")).toBe(false)
        for (const t of FLOOD_MEMBERS) {
            expect(elementExists(`omni-item-${t}`), `${t} listed`).toBe(true)
            expect(getText(`omni-item-family-${t}`)).toBe("Flood Fill")
        }
        expectElement("omni-item-family-floodFill").toMeetWCAG("AA")
        clearInput("omni-search")
        type("omni-search", "sharpen")
        expect(elementExists("omni-item-sharpen")).toBe(true)
        expect(elementExists("omni-item-family-sharpen")).toBe(false)
    })

    test("a family's name finds its nodes", () => {
        type("omni-search", "adjustments")
        for (const t of ["levels", "curves", "gradientMap", "hslAdjust"]) expect(elementExists(`omni-item-${t}`), t).toBe(true)
        clearInput("omni-search")
        type("omni-search", "channels")
        expect(elementExists("omni-item-channelShuffle")).toBe(true)
    })

    test("nodes that share a name are told apart by their family tags", () => {
        const byName = new Map<string, NodeDefinition[]>()
        for (const d of menuDefs()) byName.set(d.displayName, [...(byName.get(d.displayName) ?? []), d])
        const shared = [...byName.values()].filter(defs => defs.length > 1)
        // Liveness: the image filter and the mesh modifier are both Bevel.
        expect(shared.some(defs => defs.some(d => d.type === "bevel") && defs.some(d => d.type === "meshBevel"))).toBe(true)
        const label = new Map<string, string>(NODE_FAMILIES.map(f => [f.id, f.label]))
        for (const defs of shared) {
            const tags = defs.map(d => (d.family ? label.get(d.family) : undefined) ?? "")
            const types = defs.map(d => d.type).join(", ")
            expect(tags.every(t => t !== ""), `${defs[0].displayName} (${types}): every node of the name has a family tag`).toBe(true)
            expect(new Set(tags).size, `${defs[0].displayName} (${types}): the tags differ`).toBe(defs.length)
        }
        type("omni-search", "bevel")
        expect(getText("omni-item-family-bevel")).toBe("Shadow & Glow")
        expect(getText("omni-item-family-meshBevel")).toBe("Modifiers")
        expectElement("omni-item-family-meshBevel").toBeVisible()
        expectElement("omni-item-family-meshBevel").toMeetWCAG("AA")
        clearInput("omni-search")
        type("omni-search", "normal")
        expect(getText("omni-item-family-meshNormals")).toBe("Modifiers")
        expect(getText("omni-item-family-normalMap")).toBe("Height & Normal")
    })

    test("a family's name ranks under a node named for it", () => {
        // "blur" names Blur, and is also Non-Uniform Blur's family.
        const blur = scoreOmniEntry("blur", { displayName: "Blur", family: "Blur" })!
        const slope = scoreOmniEntry("blur", { displayName: "Curvature", family: "Blur" })!
        expect(blur.score).toBeGreaterThan(slope.score)
        expect(slope.nameIndices).toEqual([])
    })
})

describe("Omni ranking by use", () => {
    test("the boost is capped, and orders a tie but not a clearly better name", () => {
        expect(usageBoost(0)).toBe(1)
        expect(usageBoost(1)).toBeGreaterThan(1)
        expect(usageBoost(1000)).toBeCloseTo(1 + USE_BOOST_MAX, 6)
        const items = [{ displayName: "Flood Fill to Position" }, { displayName: "Flood Fill to Random Color" }]
        const uses = new Map([[items[1], 3]])
        // A tie: the used one leads.
        expect(rankOmniEntries("flood fill to", items, i => i, i => uses.get(i) ?? 0)[0].item).toBe(items[1])
        // A clear name win stands: "pos" names Position.
        expect(rankOmniEntries("flood fill to pos", items, i => i, i => (i === items[1] ? 1000 : 0))[0].item).toBe(items[0])
    })

    test("a name typed out in full leads, however much a longer one is used", () => {
        const items = [{ displayName: "Image Exporter" }, { displayName: "Image" }]
        const heavy = (i: { displayName: string }) => (i === items[0] ? 1000 : 0)
        // Liveness: a part of the name still goes to the used one.
        expect(rankOmniEntries("ima", items, i => i, heavy)[0].item).toBe(items[0])
        expect(rankOmniEntries("image", items, i => i, heavy).map(r => r.item)).toEqual([items[1], items[0]])
        expect(rankOmniEntries("Image Exporter", items, i => i)[0].item).toBe(items[0])
    })

    test("a node added from the menu leads its near ties the next time", () => {
        mountTestHarness(<SettingsProvider><NodeGraphTestWrapper initialGraph={emptyGraph()} /></SettingsProvider>)
        openOmniMenu()
        type("omni-search", "flood fill to")
        const tops = () => FLOOD_MEMBERS.slice(1).map(t => ({ t, y: getRect(`omni-item-${t}`).y })).sort((a, b) => a.y - b.y)
        const before = tops()
        // Liveness: the pick is not first already.
        expect(before[0].t).not.toBe("floodFillToRandomGrayscale")
        click("omni-item-floodFillToRandomGrayscale")
        flushAll()
        openOmniMenu()
        type("omni-search", "flood fill to")
        expect(tops()[0].t).toBe("floodFillToRandomGrayscale")
    })
})
