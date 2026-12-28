// @census nodes
// Schema-driven collapsible parameter groups (NodeDefinition.parameterGroups).
//
// Splatter Circular is the reference node: 4 always-visible primary rows
// (count / radius / startAngle anchor aligned input ports) + 4 default-
// collapsed sections (Placement / Jitter / Stamps / Output). Noise, Scatter,
// and SDF Shape ride the same system and get a smoke test each.
//
// Contracts pinned here:
// - grouped rows are folded at spawn; primary rows stay visible
// - calculateNodeMinSize predicts the collapsed spawn height (header math)
// - click toggles a section; Alt-click solos it (accordion)
// - the modified dot appears when a folded param differs from its default
// - aligned ports follow their param rows or folded headers
// - validateParameterGroups warns on empty or non-contiguous groups

import React, { useCallback, useRef } from "react"
import {
    describe, test, expect, mountTestHarness, advanceFrames, click, clickAt,
    auditLayout, elementExists, expectElement, getPathBounds, getRect,
} from "./framework"
import { View } from "magerie-react"
import { NodeGraph } from "../src/node-graph"
import {
    createGraphNode,
    calculateNodeMinSize,
    type Graph,
    type NodeGraphAction,
} from "../src/node-graph"
import { getPortCenter } from "./node-graph-utils"
import { validateParameterGroups, nodeRegistry, type NodeDefinition } from "../src/nodes"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { isWindowsPlatform } from "../src/utils"

const emptyRegistry = new CommandRegistry<{}>()

function Harness({ nodeType, nodeId, params, graph }: {
    nodeType: string
    nodeId: string
    params?: Record<string, unknown>
    graph?: Graph
}) {
    const initialGraph = useRef<Graph>(graph ?? {
        nodes: [createGraphNode({ type: nodeType, x: 240, y: 20, id: nodeId, params })],
        connections: [],
    }).current
    const handleAction = useCallback((_action: NodeGraphAction) => {}, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View testID="harness-root" style={{ width: 1000, height: 1200 }}>
                    <NodeGraph initialGraph={initialGraph} onAction={handleAction} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function mountSplatter(params?: Record<string, unknown>): void {
    // Tall-node hit testing: default 800x600 clips the lower section headers
    // (DirectWrite text runs taller).
    magerie.setWindowSize(1000, 1200)
    mountTestHarness(<Harness nodeType="splatterCircular" nodeId="splat1" params={params} />)
    advanceFrames(2)
}

const SPLATTER_HEADERS = [
    "param-group-placement-splat1",
    "param-group-jitter-splat1",
    "param-group-stamps-splat1",
    "param-group-output-splat1",
]

function expectPortOnSlider(portId: string, trackId: string): void {
    const port = getRect(portId)
    const label = getRect(`${trackId}-label`)
    const track = getRect(trackId)
    const centerY = port.y + port.height / 2
    expect(centerY).toBeGreaterThanOrEqual(label.y)
    expect(centerY).toBeLessThanOrEqual(track.y + track.height)
}

describe("node parameter groups (collapsible sections)", () => {
    test("splatter spawns compact: primary rows visible, grouped rows folded", () => {
        mountSplatter()

        for (const h of SPLATTER_HEADERS) {
            if (!elementExists(h)) throw new Error(`missing section header ${h}`)
        }
        // Primary rows (count/radius/startAngle/seed anchor aligned ports)
        // are visible; Scale folds into Stamps so the node fits the window.
        for (const key of ["count", "radius", "startAngle", "seed"]) {
            if (!elementExists(`driven-value-splat1-${key}`)) {
                throw new Error(`primary param ${key} not visible at spawn`)
            }
        }
        // Grouped rows are folded away.
        if (elementExists("select-control-splat1-distribution-toggle")) throw new Error("Placement content visible at spawn")
        if (elementExists("driven-value-splat1-radialJitter")) throw new Error("Jitter content visible at spawn")
        if (elementExists("select-control-splat1-stampAlpha-toggle")) throw new Error("Stamps content visible at spawn")
        if (elementExists("select-control-splat1-blendMode-toggle")) throw new Error("Output content visible at spawn")
    })

    test("calculateNodeMinSize predicts the collapsed spawn height", () => {
        mountSplatter()

        const calc = calculateNodeMinSize("splatterCircular")
        const measured = getRect("node-splat1")
        // The old flat layout rendered ~26 rows (~1300px). Collapsed-by-default
        // must land in a sane range at all.
        expect(measured.height).toBeLessThan(760)
        // And the factory math must track the rendered body so a fresh node is
        // cursor-centered (same contract the brush node documents). CoreText
        // (Mac) is the tuned baseline; DirectWrite renders label text taller,
        // so Windows only bounds the drift downward.
        const drift = measured.height - calc.height
        if (isWindowsPlatform()) {
            expect(drift).toBeGreaterThan(-9)
            expect(drift).toBeLessThan(140)
        } else {
            expect(Math.abs(drift)).toBeLessThan(9)
        }
    })

    test("clicking a header expands the section; clicking again folds it", () => {
        mountSplatter()

        const collapsedHeight = getRect("node-splat1").height
        if (!click("param-group-jitter-splat1")) throw new Error("click on Jitter header failed")
        advanceFrames(2)

        if (!elementExists("driven-value-splat1-radialJitter")) throw new Error("first Jitter row missing after expand")
        if (!elementExists("driven-value-splat1-seed")) throw new Error("last Jitter row missing after expand")
        // Other sections stay folded.
        if (elementExists("select-control-splat1-distribution-toggle")) throw new Error("Placement expanded by Jitter click")
        const expandedHeight = getRect("node-splat1").height
        expect(expandedHeight).toBeGreaterThan(collapsedHeight + 100)

        if (!click("param-group-jitter-splat1")) throw new Error("second click on Jitter header failed")
        advanceFrames(2)
        if (elementExists("driven-value-splat1-radialJitter")) throw new Error("Jitter content still visible after fold")
        expect(Math.abs(getRect("node-splat1").height - collapsedHeight)).toBeLessThan(2)
    })

    test("rowWith pair renders side by side inside an expanded section", () => {
        mountSplatter()
        click("param-group-placement-splat1")
        advanceFrames(2)

        const cx = getRect("driven-value-splat1-offsetX")
        const cy = getRect("driven-value-splat1-offsetY")
        if (cx.width === 0 || cy.width === 0) throw new Error("Center X/Y rows missing after Placement expand")
        // Same row: vertically aligned, horizontally adjacent.
        expect(Math.abs(cx.y - cy.y)).toBeLessThan(2)
        expect(cy.x).toBeGreaterThan(cx.x)
    })

    test("alt-click solos a section (accordion)", () => {
        mountSplatter()

        click("param-group-jitter-splat1")
        advanceFrames(2)
        if (!elementExists("driven-value-splat1-radialJitter")) throw new Error("Jitter did not expand")

        const header = getRect("param-group-placement-splat1")
        clickAt(header.x + header.width / 2, header.y + header.height / 2, { modifiers: magerie.Modifier.Alt })
        advanceFrames(2)

        if (!elementExists("select-control-splat1-distribution-toggle")) throw new Error("Placement not expanded by alt-click")
        if (elementExists("driven-value-splat1-radialJitter")) throw new Error("Jitter still expanded after alt-click solo")
    })

    test("modified dot marks sections holding non-default values", () => {
        mountSplatter({ radialJitter: 0.5 })

        if (!elementExists("param-group-jitter-splat1-modified")) {
            throw new Error("Jitter header missing the modified dot (radialJitter=0.5 != default 0)")
        }
        if (elementExists("param-group-stamps-splat1-modified")) {
            throw new Error("Stamps header shows a modified dot with all-default values")
        }
    })

    test("no modified dots with all-default params", () => {
        mountSplatter()
        for (const h of SPLATTER_HEADERS) {
            if (elementExists(`${h}-modified`)) throw new Error(`${h} shows a modified dot at defaults`)
        }
    })

    // Every registered node, not just Splatter: a fresh node is by definition
    // unmodified, so no section header may carry the dot. Noise failed this
    // (its Output header compared the new node's aspect "square" against the
    // schema's legacy display default "stretch"). HEALTH_REPORT 2026-09-30 H2.
    test("no modified dots on a freshly created node of any registered type", () => {
        const withGroups = nodeRegistry.getAll().filter((def) =>
            Object.keys(def.parameterGroups ?? {}).length > 0)
        // Liveness: the sweep reaches the grouped nodes, Noise included.
        expect(withGroups.length).toBeGreaterThan(3)
        expect(withGroups.some((def) => def.type === "noise")).toBe(true)

        let headersSeen = 0
        const dotted: string[] = []
        for (const def of withGroups) {
            magerie.setWindowSize(1000, 1200)
            mountTestHarness(<Harness nodeType={def.type} nodeId="fresh1" />)
            advanceFrames(2)
            for (const group of Object.keys(def.parameterGroups ?? {})) {
                const id = `param-group-${group.toLowerCase().replace(/\s+/g, "-")}-fresh1`
                if (!elementExists(id)) continue
                headersSeen++
                if (elementExists(`${id}-modified`)) dotted.push(`${def.type}: ${group}`)
            }
        }
        expect(headersSeen).toBeGreaterThan(5)
        expect(dotted.join(", ")).toBe("")
    })

    test("aligned input ports sit on their rows and ignore section folding", () => {
        mountSplatter()

        const rowCenterY = (key: string): number => {
            const r = getRect(`driven-value-splat1-${key}`)
            if (r.width === 0) throw new Error(`row for ${key} not found`)
            return r.y + r.height / 2
        }
        const portY = (portId: string): number => {
            const c = getPortCenter("splat1", `splat1-${portId}`)
            if (!c) throw new Error(`port ${portId} not found`)
            return c.y
        }

        // Each aligned port lands on its own row (rows are ~38px apart; 20px
        // tolerance distinguishes neighbors while allowing the value-text
        // offset within the 2-row slider control).
        for (const [portId, param] of [["in-param-count", "count"], ["in-param-radius", "radius"], ["in-param-startAngle", "startAngle"]] as const) {
            expect(Math.abs(portY(portId) - rowCenterY(param))).toBeLessThan(20)
        }

        // Folding sections BELOW the primary rows must not move the ports.
        const before = portY("in-param-count")
        click("param-group-jitter-splat1")
        advanceFrames(2)
        expect(Math.abs(portY("in-param-count") - before)).toBeLessThan(1.5)
        click("param-group-jitter-splat1")
        advanceFrames(2)
        expect(Math.abs(portY("in-param-count") - before)).toBeLessThan(1.5)
    })

    test("Stamp's Rotation port and wire follow More as it opens and closes", () => {
        magerie.setWindowSize(1000, 1200)
        const number = createGraphNode({ type: "number", x: 40, y: 20, id: "num" })
        const stamp = createGraphNode({ type: "stamp", x: 470, y: 20, id: "st" })
        const rotationPort = "st-in-param-rotation"
        const graph: Graph = {
            nodes: [number, stamp],
            connections: [{ id: "rotation-wire", fromNodeId: number.id, fromPortId: number.outputs[0].id,
                toNodeId: stamp.id, toPortId: rotationPort }],
        }
        mountTestHarness(<Harness nodeType="stamp" nodeId="st" graph={graph} />)
        advanceFrames(2)

        const more = "param-group-more-st"
        const rotation = "driven-value-st-rotation"
        const port = `port-st-${rotationPort}`
        const expectWireAtPort = () => {
            expectElement(port).toBeVisible()
            const dot = getRect(port)
            const wire = getPathBounds("connection-rotation-wire")!
            // The source is above Stamp, so the bottom of the wire is its
            // target end plus the stroke width.
            expect(Math.abs(wire.y + wire.height - (dot.y + dot.height / 2))).toBeLessThanOrEqual(3)
        }

        expect(elementExists(rotation)).toBe(false)
        expectElement(more).toBeVisible()
        expectElement(more).toBeInsideOf("node-st")
        expectElement(`${more}-text`).toMeetWCAG("AA")
        expectElement(port).toBeAlignedWith(more, "centerY")
        expectWireAtPort()
        const foldedY = getRect(port).y

        click(more)
        advanceFrames(2)
        expectElement(rotation).toBeVisible()
        expectElement(rotation).toBeInsideOf("node-st")
        expectElement("param-track-st-rotation-label").toMeetWCAG("AA")
        expectPortOnSlider(port, "param-track-st-rotation")
        expect(getRect(port).y).toBeGreaterThan(foldedY)
        expectWireAtPort()

        click(more)
        advanceFrames(2)
        expect(elementExists(rotation)).toBe(false)
        expectElement(port).toBeAlignedWith(more, "centerY")
        expect(getRect(port).y).toBeCloseTo(foldedY, 0)
        expectWireAtPort()
        expect(auditLayout("harness-root").filter(issue => issue.severity === "error")).toEqual([])
    })

    test("a folded header gives multiple ports separate positions in row order", () => {
        const type = "test:grouped-ports"
        const slider = { type: "slider", default: 0, min: 0, max: 1, animatable: true }
        nodeRegistry.register({
            type,
            displayName: "Grouped ports",
            description: "Test node with wireable params",
            category: "GENERATORS",
            ports: { inputs: [], outputs: [] },
            parameters: {
                first: { ...slider, label: "First", group: "More" },
                second: { ...slider, label: "Second", group: "More" },
                third: { ...slider, label: "Third" },
            },
            parameterGroups: { More: { collapsed: true } },
            getDefaultParams: () => ({ first: 0, second: 0, third: 0 }),
            execute: async () => [],
        } as never)
        try {
            magerie.setWindowSize(1000, 1200)
            mountTestHarness(<Harness nodeType={type} nodeId="multi" />)
            advanceFrames(2)
            const header = "param-group-more-multi"
            const first = "port-multi-multi-in-param-first"
            const second = "port-multi-multi-in-param-second"
            const third = "port-multi-multi-in-param-third"
            expectElement(first).toBeVisible()
            expectElement(second).toBeVisible()
            const a = getRect(first)
            const b = getRect(second)
            const group = getRect(header)
            expect(a.y).toBeGreaterThanOrEqual(group.y)
            expect(a.y + a.height).toBeLessThanOrEqual(b.y)
            expect(b.y + b.height).toBeLessThanOrEqual(group.y + group.height)
            expectPortOnSlider(third, "param-track-multi-third")

            click(header)
            advanceFrames(2)
            expectPortOnSlider(first, "param-track-multi-first")
            expectPortOnSlider(second, "param-track-multi-second")
            expectPortOnSlider(third, "param-track-multi-third")
        } finally {
            nodeRegistry.unregister(type)
        }
    })

    test("swept nodes (noise / scatter / sdfShape) spawn folded", () => {
        const cases = [
            { type: "noise", id: "n1", headers: ["detail", "output"], hidden: "driven-value-n1-octaves", visible: "driven-value-n1-scale" },
            { type: "scatter", id: "sc1", headers: ["variation", "output"], hidden: "driven-value-sc1-scaleMin", visible: "driven-value-sc1-count" },
            { type: "sdfShape", id: "sd1", headers: ["appearance", "output"], hidden: "driven-value-sd1-edgeBand", visible: "driven-value-sd1-size" },
        ]
        for (const c of cases) {
            magerie.setWindowSize(1000, 1200)
            mountTestHarness(<Harness nodeType={c.type} nodeId={c.id} />)
            advanceFrames(2)
            for (const h of c.headers) {
                if (!elementExists(`param-group-${h}-${c.id}`)) {
                    throw new Error(`${c.type}: missing header param-group-${h}-${c.id}`)
                }
            }
            if (elementExists(c.hidden)) throw new Error(`${c.type}: grouped row ${c.hidden} visible at spawn`)
            if (!elementExists(c.visible)) throw new Error(`${c.type}: primary row ${c.visible} not visible at spawn`)
        }
    })
})

describe("parameterGroups authoring validation", () => {
    const baseDef = {
        displayName: "Test",
        description: "synthetic",
        category: "GENERATORS",
        getDefaultParams: () => ({}),
        execute: async () => [],
    }

    function warningsFrom(def: unknown): string[] {
        const captured: string[] = []
        const original = console.warn
        console.warn = (...args: unknown[]) => { captured.push(args.map(String).join(" ")) }
        try {
            validateParameterGroups(def as NodeDefinition)
        } finally {
            console.warn = original
        }
        return captured
    }

    test("warns on non-contiguous and empty groups", () => {
        const warnings = warningsFrom({
            ...baseDef,
            type: "test-pg-shape",
            ports: { inputs: [], outputs: [] },
            parameters: {
                a: { type: "slider", label: "A", default: 0, min: 0, max: 1, group: "G" },
                b: { type: "slider", label: "B", default: 0, min: 0, max: 1 },
                c: { type: "slider", label: "C", default: 0, min: 0, max: 1, group: "G" },
            },
            parameterGroups: { G: { collapsed: true }, Empty: { collapsed: true } },
        })
        if (!warnings.some(w => w.includes("not contiguous"))) {
            throw new Error(`expected contiguity warning, got: ${JSON.stringify(warnings)}`)
        }
        if (!warnings.some(w => w.includes("no parameters"))) {
            throw new Error(`expected empty-group warning, got: ${JSON.stringify(warnings)}`)
        }
    })

    test("shipped definitions with parameterGroups pass validation silently", () => {
        for (const type of ["splatterCircular", "noise", "scatter", "sdfShape", "stamp"]) {
            const def = nodeRegistry.get(type)
            if (!def) throw new Error(`definition ${type} not registered`)
            const warnings = warningsFrom(def)
            if (warnings.length > 0) {
                throw new Error(`${type} fails parameterGroups validation: ${JSON.stringify(warnings)}`)
            }
        }
    })
})
