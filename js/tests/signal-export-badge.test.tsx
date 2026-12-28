// The Export toggle on the two signal primitives (docs/signal-design.md).
//
// Found on the v2 branch: the signal nodes did not respect the existing
// subgraph workflow. The inputs and outputs of a subgraph need to have their
// Export toggled on. The cause was one line - the generic node's badge gate
// was a hardcoded TYPE LIST rather than the capability predicate that every
// other part of the export path already uses. So Clip Media and Signal, which
// ARE exportable primitives, rendered with no toggle behind their ports: the
// Speech Gate preset worked only because it sets `exported` in code, and
// nobody could build a signal subgraph by hand at all.
//
// The rule this file pins: a node type that declares getExportablePortInfo
// shows the Export badge, full stop. A future domain registering its own
// primitive gets the toggle without editing node-graph code, which is the same
// promise exportedPrimitives.ts makes in its header.

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames, elementExists, getText, getRect, click, pressKey, type, primaryModifier } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { openOmniFamilies } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"
import { signalGraphInterface } from "../src/video"
import { isExportablePrimitive, getNodeRegistry } from "../src/nodes"
import { reconcileSubgraphSlots } from "../src/board"
import { isValidSignalSubgraph } from "../src/video"
import { buildSpeechGateSubgraph } from "../src/node-graph/signalPresets"
import { resolveSignalGraphs } from "../src/app"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode } from "../src/graph-model"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"

registerUiIcons()
registerAppIcons()

/** Mount a board of nodes and let it settle. */
function mountBoard(nodes: GraphNode[], connections: Graph["connections"] = []): void {
    mountTestHarness(
        <SettingsProvider>
            <ThemeProvider>
                <NodeGraphTestWrapper initialGraph={{ nodes, connections } as Graph} />
            </ThemeProvider>
        </SettingsProvider>
    )
    advanceFrames(3)
}

function link(a: GraphNode, aPort: string, b: GraphNode, bPort: string) {
    return {
        id: `c-${a.id}-${b.id}`,
        fromNodeId: a.id, fromPortId: `${a.id}-${aPort}`,
        toNodeId: b.id, toPortId: `${b.id}-${bPort}`,
    }
}

describe("signal primitives: the Export toggle", () => {
    test("every exportable primitive that renders as a generic node shows the badge", () => {
        // The claim in its general form, so a new primitive cannot be added
        // without its toggle. Image and Text are excluded because they render
        // through their own components with their own title pill - the badge is
        // there, just not on this code path.
        const ownPill = new Set(["image", "text"])
        const generic = getNodeRegistry().getAll()
            .map(d => d.type)
            .filter(t => isExportablePrimitive(t) && !ownPill.has(t))
        // Liveness: if the registry ever stops reporting these, an empty list
        // would make the loop below pass while asserting nothing.
        expect(generic.includes("number")).toBe(true)
        expect(generic.includes("clipMedia")).toBe(true)
        expect(generic.includes("signal")).toBe(true)

        const nodes = generic.map((t, i) => createGraphNode({ type: t, x: 60 + i * 240, y: 80 }))
        mountBoard(nodes)
        for (const n of nodes) {
            expect({ type: n.type, badge: elementExists(`node-export-badge-${n.id}`) })
                .toEqual({ type: n.type, badge: true })
        }
    })

    test("Clip Media exported and wired as a source reads 'in', the way a Number does", () => {
        // Classification is by CONNECTION, not by type: output wired and input
        // free means this node is where a value enters the subgraph.
        const media = createGraphNode({ type: "clipMedia", x: 60, y: 80 })
        media.exported = true
        const level = createGraphNode({ type: "audioLevel", x: 320, y: 80 })
        mountBoard([media, level], [link(media, "out-media", level, "in-video")])

        expect(elementExists(`node-export-badge-${media.id}`)).toBe(true)
        expect(getText(`node-export-role-${media.id}`)).toBe("in")
    })

    test("Signal exported and wired as a sink reads 'out', and names the channel", () => {
        const level = createGraphNode({ type: "audioLevel", x: 60, y: 80 })
        const out = createGraphNode({ type: "signal", x: 320, y: 80, label: "Narration" })
        out.exported = true
        mountBoard([level, out], [link(level, "out-signal", out, "in-signal")])

        expect(elementExists(`node-export-badge-${out.id}`)).toBe(true)
        expect(getText(`node-export-role-${out.id}`)).toBe("out")
    })

    test("NOT exported: the badge is still there to click, and there is no role label", () => {
        // The toggle has to be reachable in the OFF state or it cannot be
        // turned on - which was the whole bug.
        const media = createGraphNode({ type: "clipMedia", x: 60, y: 80 })
        const out = createGraphNode({ type: "signal", x: 320, y: 80 })
        mountBoard([media, out])
        for (const n of [media, out]) {
            expect(elementExists(`node-export-badge-${n.id}`)).toBe(true)
            expect(elementExists(`node-export-role-${n.id}`)).toBe(false)
        }
    })
})

describe("signal subgraph: the hand-built path", () => {
    // The path a person takes. Build the Speech Gate's interior by hand, toggle
    // Export on the two primitives by CLICKING THEIR BADGES, and require that
    // what comes out is a subgraph the timeline will accept - then un-toggle and
    // require it to go inert. No `exported = true` in code anywhere here: if the
    // badge is not reachable and does not write, this suite cannot pass.

    /** Interior: Clip Media -> Audio Level -> Gate -> Smooth -> Signal.
     *
     *  Laid out in TWO ROWS, not one, because these badges get CLICKED and a
     *  click that lands off-window hits nothing. The Mac test window is 1280x800
     *  (MagerieWindowController.mm); the Windows one is 813x635 - 800x600 plus
     *  the custom chrome WM_NCCALCSIZE promotes into the client area
     *  (WinMain.cpp). One row of five put the Signal node at world x=880, so its
     *  badge landed at screen x=1000: fine on Mac, 187px past the right edge
     *  here, and both click tests failed with the toggle simply never firing.
     *  Wiring is what makes this a chain, so the second row costs nothing. */
    function interior(channelName: string) {
        const media = createGraphNode({ type: "clipMedia", x: 0, y: 120, label: "Clip Audio" })
        const level = createGraphNode({ type: "audioLevel", x: 220, y: 120 })
        const gate = createGraphNode({ type: "gate", x: 440, y: 120 })
        const smooth = createGraphNode({ type: "smooth", x: 0, y: 320, params: { value: 0, factor: 0.35 } })
        const out = createGraphNode({ type: "signal", x: 220, y: 320, label: channelName })
        const nodes = [media, level, gate, smooth, out]
        const connections = [
            link(media, "out-media", level, "in-video"),
            link(level, "out-signal", gate, "in-signal"),
            link(gate, "out-signal", smooth, "in-signal"),
            link(smooth, "out-signal", out, "in-signal"),
        ]
        return { media, out, nodes, connections }
    }

    test("toggle Export on Clip Media and Signal by CLICKING, and the wrapper gets a video in and a signal out", () => {
        const { media, out, nodes, connections } = interior("Narration")
        const seen: NodeGraphAction[] = []
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper
                        initialGraph={{ nodes, connections } as Graph}
                        onAction={a => seen.push(a)}
                    />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)

        // Nothing exported yet: reconcile gives a wrapper with NO ports, which
        // is exactly the state the preset's own bug produced before it started
        // setting the flag - and is why this is worth asserting first.
        expect(reconcileSubgraphSlots({ nodes, connections }, { portSlots: [], assetSlots: [] }).portSlots.length).toBe(0)

        // Liveness: both badges are on screen at the moment we click them. An
        // off-window click hits nothing, and the toggle count below would then
        // read 1 with no hint as to why - which is exactly how this failed on
        // Windows before the two-row layout above.
        const viewport = getRect("node-graph")
        for (const id of [media.id, out.id]) {
            const b = getRect(`node-export-badge-${id}`)
            const onScreen = b.x >= 0 && b.y >= 0
                && b.x + b.width <= viewport.width && b.y + b.height <= viewport.height
            expect({ id, onScreen }).toEqual({ id, onScreen: true })
        }

        // THE TWO CLICKS. This is the whole gesture that was asked for.
        click(`node-export-badge-${media.id}`)
        advanceFrames(2)
        click(`node-export-badge-${out.id}`)
        advanceFrames(2)

        const toggles = seen.filter(a => a.type === "setNodeExported")
        expect(toggles.length).toBe(2)
        expect(toggles.every(a => (a as { exported: boolean }).exported === true)).toBe(true)
        expect(new Set(toggles.flatMap(a => (a as { nodeIds: string[] }).nodeIds)))
            .toEqual(new Set([media.id, out.id]))

        // Both badges now read their role, the way a Number's does.
        expect(getText(`node-export-role-${media.id}`)).toBe("in")
        expect(getText(`node-export-role-${out.id}`)).toBe("out")

        // The wrapper the exit would build.
        const exported = nodes.map(n =>
            (n.id === media.id || n.id === out.id) ? { ...n, exported: true } : n)
        const slots = reconcileSubgraphSlots({ nodes: exported, connections },
            { portSlots: [], assetSlots: [] }).portSlots
        expect(slots.length).toBe(2)
        expect(slots.some(s => s.direction === "input" && s.type === "video")).toBe(true)
        const outSlot = slots.find(s => s.direction === "output" && s.type === "signal")
        expect(outSlot?.label).toBe("Narration")

        // And the timeline will take it: this is the predicate the Alt-drop
        // hit-test gates on, so true here means the drag can bind.
        expect(isValidSignalSubgraph(slots)).toBe(true)
        const wrapper = createGraphNode({ type: "subgraph", x: 0, y: 0, label: "Speech Gate",
            params: { portSlots: slots, assetSlots: [] } })
        const iface = signalGraphInterface(wrapper)
        expect(iface?.name).toBe("Narration")
        expect(iface?.inNodeId).toBe(media.id)
        expect(iface?.outNodeId).toBe(out.id)
    })

    test("un-toggle Export on the Signal node: the port disappears and a bound clip goes inert", () => {
        const { media, out, nodes, connections } = interior("Narration")
        const exported = nodes.map(n =>
            (n.id === media.id || n.id === out.id) ? { ...n, exported: true } : n)
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper initialGraph={{ nodes: exported, connections } as Graph} />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)
        // Liveness: it is exported right now, so the click below turns it OFF
        // rather than passing for free against a node that never was.
        expect(getText(`node-export-role-${out.id}`)).toBe("out")

        click(`node-export-badge-${out.id}`)
        advanceFrames(2)
        expect(elementExists(`node-export-role-${out.id}`)).toBe(false)

        // The wrapper loses its signal output, exactly as a Number would.
        const afterNodes = exported.map(n => (n.id === out.id ? { ...n, exported: undefined } : n))
        const slots = reconcileSubgraphSlots({ nodes: afterNodes, connections },
            { portSlots: [], assetSlots: [] }).portSlots
        expect(slots.some(s => s.direction === "output" && s.type === "signal")).toBe(false)

        // So a clip still carrying the ref resolves to nothing: the binding is
        // inert, not wrong. resolveSignalGraphs simply omits it.
        const wrapper = createGraphNode({ type: "subgraph", x: 0, y: 0, label: "Speech Gate",
            params: { portSlots: slots, assetSlots: [] } })
        expect(isValidSignalSubgraph(slots)).toBe(false)
        expect(signalGraphInterface(wrapper)).toBe(null)
        const timeline = { id: "vt1", type: "videoTimeline", params: { tracks: [
            { clips: [{ id: "narration", signalGraph: { ref: wrapper.id } }] },
        ] } }
        expect(resolveSignalGraphs(timeline, id => (id === wrapper.id ? wrapper : undefined), () => "cg1"))
            .toEqual({})
    })

    test("the shipped preset is indistinguishable from the hand-built one", () => {
        // What the preset did in code must be what the user would have done by
        // hand. Compare the PORT SLOTS, which is the whole observable interface.
        const { media, out, nodes, connections } = interior("Narration")
        const exported = nodes.map(n =>
            (n.id === media.id || n.id === out.id) ? { ...n, exported: true } : n)
        const handBuilt = reconcileSubgraphSlots({ nodes: exported, connections },
            { portSlots: [], assetSlots: [] }).portSlots

        const preset = buildSpeechGateSubgraph(0, 0)
        const presetSlots = (preset.params as { portSlots: Array<{ label: string; type: string; direction: string }> }).portSlots

        const shape = (s: Array<{ label: string; type: string; direction: string }>) =>
            s.map(x => ({ label: x.label, type: x.type, direction: x.direction }))
        expect(shape(presetSlots)).toEqual(shape(handBuilt))

        // And the preset's two primitives carry `exported` - the flag the badge
        // writes - so opening it shows two lit badges and not a mystery.
        const inner = (preset.subgraph as { nodes?: Array<{ type: string; exported?: boolean }> } | undefined)?.nodes ?? []
        const lit = inner.filter(n => (n as { exported?: boolean }).exported === true)
        expect(lit.length).toBe(2)
        expect(new Set(lit.map(n => n.type))).toEqual(new Set(["clipMedia", "signal"]))
        // Every one of them renders a badge, so "lit" is something a user sees.
        expect(lit.every(n => isExportablePrimitive(n.type))).toBe(true)
    })
})

describe("signal primitives: reachable from the Omni menu", () => {
    // A toggle nobody can reach is the bug this file exists for; a node nobody
    // can ADD is the same bug one step earlier. Both primitives have to sit in
    // the menu beside Number and Color, found the same way.
    function openMenu(): void {
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper initialGraph={{ nodes: [], connections: [] } as Graph} />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)
        magerie.setFocusByTestId("node-graph")
        pressKey("p", "KeyP", primaryModifier())
        advanceFrames(3)
    }

    test("both appear in the node list, the way Number and Color do", () => {
        openMenu()
        expect(elementExists("omni-menu")).toBe(true)
        // Number and Color are the reference: if the menu were empty or the
        // harness never opened it, these would fail first and say so.
        expect(elementExists("omni-item-number")).toBe(true)
        expect(elementExists("omni-item-color")).toBe(true)
        expect(elementExists("omni-item-signal")).toBe(true)
        // Clip Media sits in the Video family: one row that opens in place.
        expect(elementExists("omni-family-video")).toBe(true)
        openOmniFamilies()
        expect(elementExists("omni-item-clipMedia")).toBe(true)
    })

    test("search finds them by name and by alias", () => {
        for (const [query, id] of [["clip", "clipMedia"], ["Clip Media", "clipMedia"], ["narration", "signal"], ["channel", "signal"]] as const) {
            openMenu()
            type("omni-search", query)
            advanceFrames(3)
            expect({ query, found: elementExists(`omni-item-${id}`) }).toEqual({ query, found: true })
        }
    })
})
