// Every node type's body, as placed (#922 M21). Five tests walk every type and
// none audited the body: a port label below AA (4a3b1f4e), signal ports below
// the body (d1114936), a missing export badge (41501df8), each found by a
// person.
//
// Per type, at its defaults and again with its toggles on:
// - auditLayout on the node finds no error (contrast included: labels AA);
// - every drawn port sits on the body's left or right edge, within its height;
// - an exportable primitive draws its export badge.
// A break by design is in BY_DESIGN, with its reason.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, auditLayout, click } from "./framework"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph"
import { nodeRegistry, isExportablePrimitive } from "../src/nodes"

/** The Terminal node starts a shell when placed; not in a unit test. */
const SKIP = new Set(["terminal"])

/** `type:check` -> why the body breaks that rule on purpose. */
const BY_DESIGN: Record<string, string> = {}

type Rect = { x: number; y: number; width: number; height: number }
const rectOf = (id: string): Rect | null => magerie.findElementByTestId(id)?.getScreenRect() ?? null
let portsChecked = 0

/** Every boolean param as placed: a custom body declares none in its
 *  schema. */
function toggleKeys(node: GraphNode): string[] {
    return Object.entries(node.params ?? {}).filter(([, v]) => typeof v === "boolean").map(([k]) => k)
}

function mount(placed: GraphNode, togglesOn: boolean): GraphNode {
    const node = { ...placed, params: { ...placed.params } as Record<string, unknown> }
    if (togglesOn) for (const k of toggleKeys(placed)) node.params[k] = true
    mountTestHarness(
        <View style={{ width: 1400, height: 1400 }}>
            <NodeGraph initialGraph={{ nodes: [node], connections: [] } as unknown as Graph} />
        </View>,
    )
    magerie.setWindowSize(1400, 1400)
    flushAll()
    return node
}

/** The rule breaks on this body, `type:check` keyed. */
function audit(type: string, node: GraphNode): string[] {
    const out: string[] = []
    const body = rectOf("node-p")
    if (!body) return ["body:no node-p"]
    for (const issue of auditLayout("node-p").filter(i => i.severity === "error")) {
        out.push(`audit:${issue.category}:${issue.testId ?? "?"}`)
    }
    const edge = (portId: string, x: number) => {
        const r = rectOf(`port-p-${portId}`)
        if (!r) return
        portsChecked++
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2
        // On the edge, or just outside it: picture bodies set ports 15 px out.
        if (Math.abs(cx - x) > r.width + 2) out.push(`port-edge:${portId}`)
        if (cy < body.y || cy > body.y + body.height) out.push(`port-height:${portId}`)
    }
    for (const p of node.inputs) edge(p.id, body.x)
    for (const p of node.outputs) edge(p.id, body.x + body.width)
    if (isExportablePrimitive(type) && !rectOf("node-export-badge-p")) {
        // An Image node draws it in its title pill, shown on selection.
        click("node-p")
        flushAll()
        if (!rectOf("node-export-badge-p")) out.push("export-badge")
    }
    return out
}

describe("every node type's body, as placed", () => {
    test("audits clean, ports on its edges, export badge where exportable", () => {
        const failures: string[] = []
        let audited = 0
        for (const def of nodeRegistry.getAll()) {
            const type = def.type as string
            if (SKIP.has(type)) continue
            let placed: GraphNode
            try { placed = createGraphNode({ type: type as never, x: 80, y: 80, id: "p" }) } catch { continue }
            for (const togglesOn of toggleKeys(placed).length > 0 ? [false, true] : [false]) {
                const node = mount(placed, togglesOn)
                audited++
                for (const check of audit(type, node)) {
                    if (BY_DESIGN[`${type}:${check}`]) continue
                    failures.push(`${type}${togglesOn ? " (toggles on)" : ""}: ${check}`)
                }
            }
        }
        expect(audited).toBeGreaterThan(100)
        expect(portsChecked).toBeGreaterThan(200)
        expect(failures).toEqual([])
    })
})
