// An off Switch shows against what it sits on. WCAG 1.4.11 asks 3:1 of the
// boundary that identifies a control; an off pill whose track matched the
// ground showed only its knob and did not read as a switch (2026-09-28: the
// off track was backgroundSecondary, 1.00:1 in the code settings panel and
// 1.34:1 on a node body).
//
// Every node type with a toggle or checkbox param is walked on a real board,
// each such param set off, and each off pill that draws is measured in device
// pixels (test-helpers/switchEdge). The Settings page, the Addons pane and
// the Flipbook gear popover have their own cases next to their other tests
// (settings-page, flipbook-node), and the Shader's settings panel in
// sl-uniform-controls.

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, screenshot } from "./framework"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/node-graph"
import { nodeRegistry } from "../src/nodes"
import { switchEdge } from "./test-helpers"

/** What the walk measured on 2026-09-28: 20 params on 19 node types. The
 *  floor: each of these that the build registers must still be reached and
 *  measured, so a walk cut short names what it lost instead of passing on a
 *  bare count. A new toggle only adds to what is measured; list it here. */
const MEASURED_2026_09_28 = [
    "noise.tile", "textImage.bold", "remap.clamp", "gate.auto", "mask.invert",
    "boolean.value", "transform.flipX", "transform.flipY", "threshold.smooth",
    "colorKey.invert", "tile.mirror", "dropShadow.shadowOnly", "innerShadow.shadowOnly",
    "innerGlow.glowOnly", "colorPalette.ignoreTransparent", "normalMap.flipY",
    "edgeDetect.overlay", "resize.lockAspect", "colorBalance.preserveLuminosity",
    "tonemap.linearize",
]

/** The Terminal node starts a shell when placed; not in a unit test. */
const SKIP = new Set(["terminal"])

function toggleKeys(type: string): string[] {
    const params = nodeRegistry.get(type as never)?.parameters ?? {}
    return Object.entries(params).filter(([, s]) => s.type === "toggle" || s.type === "checkbox").map(([k]) => k)
}

/** Mount the node with its toggles off; `y` moves it up the board so a
 *  switch low on a tall node lands inside the window. */
function mountOff(type: string, keys: string[], y = 60): boolean {
    let node
    try { node = createGraphNode({ type: type as never, x: 60, y, id: "p" }) } catch { return false }
    const params = { ...node.params } as Record<string, unknown>
    for (const k of keys) params[k] = false
    mountTestHarness(
        <View style={{ width: 1400, height: 1400 }}>
            <NodeGraph initialGraph={{ nodes: [{ ...node, params }], connections: [] } as unknown as Graph} />
        </View>,
    )
    magerie.setWindowSize(1400, 1400)
    flushAll()
    return true
}

describe("an off Switch shows against what it sits on (3:1)", () => {
    test("every node type's toggle and checkbox params, off, on the node body", () => {
        const measured: string[] = []
        const failures: string[] = []
        for (const def of nodeRegistry.getAll()) {
            const type = def.type as string
            if (SKIP.has(type)) continue
            const keys = toggleKeys(type)
            if (keys.length === 0 || !mountOff(type, keys)) continue
            for (const key of keys) {
                const id = `toggle-control-p-${key}-switch`
                // Params in a folded section, behind a condition or in a
                // custom body (Brush, Publish) do not draw on a fresh node.
                if (!magerie.findElementByTestId(id)) continue
                if (type === "transform" && key === "flipX") screenshot("switch-off-node-body")
                let m = switchEdge(id)
                if ("error" in m && m.error.endsWith("no framebuffer pixel")) {
                    // Below the window: bring the switch up to y 300 and read again.
                    const r = magerie.findElementByTestId(id)!.getScreenRect()
                    mountOff(type, keys, 60 - (r.y - 300))
                    m = switchEdge(id)
                    mountOff(type, keys)
                }
                if ("error" in m) { failures.push(`${type}.${key}: ${m.error}`); continue }
                measured.push(`${type}.${key}`)
                if (m.ratio < 3) failures.push(`${type}.${key}: ${m.ratio.toFixed(2)}:1 (edge ${JSON.stringify(m.edge)}, ground ${JSON.stringify(m.ground)})`)
            }
        }
        // Liveness: every switch measured before is measured still.
        const expected = MEASURED_2026_09_28
        console.log(`switch-off-track: measured ${measured.length} node switches (floor ${expected.length})`)
        expect(expected.filter(p => !measured.includes(p))).toEqual([])
        expect(failures).toEqual([])
    })
})
