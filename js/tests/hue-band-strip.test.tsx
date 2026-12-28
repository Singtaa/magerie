// Hue band strip for hslAdjust (#508).
//
// Pins:
//   1. The wrap math helper.
//   2. The strip renders above the targeting params for the hslAdjust
//      capability, with center/edge handles; range >= 180 (the default)
//      hides the edge handles + dim overlay (targeting off).
//   3. Handle drags write targetHue / targetRange through the normal param
//      onChange (interim stream + final), with hue wrapping at the seam.
//   4. Wired (non-curve) params render their handles read-only.
//
// Interaction tests mount NodeParameters STANDALONE (the curve-node test
// recipe: injected pointer coords don't survive the full board's world
// transform).

import React from "react"
import {
    describe, test, expect, mountTestHarness, elementExists, getElement,
    pointerSequence, advanceFrames,
} from "./framework"
import { NodeParameters, hueFracDistance } from "../src/node-graph/controls"

// 1. Wrap math

describe("hue band wrap math (#508)", () => {
    test("hueFracDistance wraps at the seam", () => {
        expect(hueFracDistance(0.1, 0.9)).toBeCloseTo(0.2, 9)
        expect(hueFracDistance(0.9, 0.1)).toBeCloseTo(0.2, 9)
        expect(hueFracDistance(0.25, 0.75)).toBeCloseTo(0.5, 9)
        expect(hueFracDistance(0.5, 0.5)).toBeCloseTo(0, 9)
    })
})

// 2-4. Strip in the params body

function mountHsl(params: Record<string, unknown>, connected?: Set<string>) {
    const changes: Array<{ key: string; value: number; interim: boolean }> = []
    mountTestHarness(
        <NodeParameters
            nodeId="h1"
            nodeType="hslAdjust"
            params={{
                hue: 0, saturation: 0, lightness: 0,
                targetHue: 0, targetRange: 180, targetFalloff: 0.5,
                ...params,
            }}
            connectedParamKeys={connected}
            onChange={(key, value, phase) => {
                changes.push({ key, value: value as number, interim: phase === "live" })
            }}
        />,
    )
    advanceFrames(2)
    return changes
}

describe("hue band strip UI (#508)", () => {
    test("renders with the center handle; default range 180 hides edges + dim", () => {
        mountHsl({})
        expect(elementExists("hue-band-h1")).toBe(true)
        expect(elementExists("hue-band-center-h1")).toBe(true)
        // Targeting off at the default range: no edge handles, no dim mask.
        expect(elementExists("hue-band-edge-0-h1")).toBe(false)
        expect(elementExists("hue-band-dim-h1")).toBe(false)
    })

    test("active targeting shows edges + dim mask", () => {
        mountHsl({ targetHue: 120, targetRange: 40 })
        expect(elementExists("hue-band-edge-0-h1")).toBe(true)
        expect(elementExists("hue-band-edge-1-h1")).toBe(true)
        expect(elementExists("hue-band-dim-h1")).toBe(true)
    })

    test("dragging the center handle writes targetHue (interim + final)", () => {
        const changes = mountHsl({ targetHue: 120, targetRange: 40 })
        const lane = getElement("hue-band-lane-h1")!.getScreenRect()
        // Center sits at 120/360 = 1/3. Drag to 50%.
        const y = lane.y + lane.height / 2
        pointerSequence([
            { type: "down", x: lane.x + lane.width / 3, y },
            { type: "move", x: lane.x + lane.width * 0.42, y },
            { type: "move", x: lane.x + lane.width * 0.5, y },
            { type: "up", x: lane.x + lane.width * 0.5, y },
        ])
        const hueChanges = changes.filter(c => c.key === "targetHue")
        expect(hueChanges.some(c => c.interim)).toBe(true)
        const final = hueChanges[hueChanges.length - 1]
        expect(final.interim).toBe(false)
        expect(Math.abs(final.value - 180) <= 8).toBe(true)
    })

    test("dragging an edge handle writes targetRange", () => {
        const changes = mountHsl({ targetHue: 180, targetRange: 40 })
        const lane = getElement("hue-band-lane-h1")!.getScreenRect()
        const y = lane.y + lane.height / 2
        // Right edge sits at (180+40)/360 ≈ 0.611. Drag out to 0.75 → range 90.
        pointerSequence([
            { type: "down", x: lane.x + lane.width * 0.611, y },
            { type: "move", x: lane.x + lane.width * 0.68, y },
            { type: "move", x: lane.x + lane.width * 0.75, y },
            { type: "up", x: lane.x + lane.width * 0.75, y },
        ])
        const rangeChanges = changes.filter(c => c.key === "targetRange")
        expect(rangeChanges.length > 0).toBe(true)
        const final = rangeChanges[rangeChanges.length - 1]
        expect(final.interim).toBe(false)
        expect(Math.abs(final.value - 90) <= 8).toBe(true)
    })

    test("center drag wraps across the seam", () => {
        const changes = mountHsl({ targetHue: 10, targetRange: 30 })
        const lane = getElement("hue-band-lane-h1")!.getScreenRect()
        const y = lane.y + lane.height / 2
        // Center at 10/360 ≈ 0.028; drag LEFT past the seam to 0.97 → ~349.
        pointerSequence([
            { type: "down", x: lane.x + lane.width * 0.03, y },
            { type: "move", x: lane.x + lane.width * 0.01, y },
            { type: "move", x: lane.x + lane.width * 0.97, y },
            { type: "up", x: lane.x + lane.width * 0.97, y },
        ])
        const final = changes.filter(c => c.key === "targetHue").pop()
        expect(final).toBeTruthy()
        expect(final!.value > 340).toBe(true)
    })

    test("a wired targetHue renders read-only (drag writes nothing)", () => {
        const changes = mountHsl(
            { targetHue: 120, targetRange: 40 },
            new Set(["targetHue"]),
        )
        const lane = getElement("hue-band-lane-h1")!.getScreenRect()
        const y = lane.y + lane.height / 2
        pointerSequence([
            { type: "down", x: lane.x + lane.width / 3, y },
            { type: "move", x: lane.x + lane.width * 0.5, y },
            { type: "up", x: lane.x + lane.width * 0.5, y },
        ])
        expect(changes.filter(c => c.key === "targetHue").length).toBe(0)
    })
})
