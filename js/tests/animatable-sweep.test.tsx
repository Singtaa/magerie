// #505 animatable sweep: K0 adoption across generators + filters.
//
// The registry synthesizes an `in-param-<key>` input port for every
// slider/number param with `animatable: true` (registry.ts,
// withAnimatableParamPorts); the native scheduler merges a wired value over
// the static param (MergeParamDrivingInputs). This suite pins, for every
// swept param:
//   1. the definition carries the flag,
//   2. the registered node exposes the synthesized aligned port,
//   3. the swept controls stay in their authored top-level rows.
// It also pins the two structural moves made for the sweep: splatterCircular
// phaseOffset left its Placement group, and remap's bounds left their
// rowWith pairs (two aligned ports on one shared row would overlap).

import { describe, test, expect } from "./framework"
import { nodeRegistry } from "../src/nodes"

const SWEPT: Record<string, string[]> = {
    // filters
    transform: ["translateX", "translateY", "scale", "rotation"],
    hslAdjust: ["hue", "saturation", "lightness"],
    threshold: ["threshold"],
    dropShadow: ["offsetX", "offsetY", "blur", "opacity"],
    innerGlow: ["blur", "opacity", "choke"],
    innerShadow: ["blur", "opacity", "choke"],
    tonemap: ["exposure"],
    levels: ["inputBlack", "inputWhite", "gamma", "outputBlack", "outputWhite"],
    tile: ["offsetX", "offsetY"],
    histogramScan: ["position", "contrast"],
    histogramRange: ["position", "range"],
    directionalWarp: ["angle", "intensity"],
    warp: ["strength"],
    slopeBlur: ["intensity"],
    multiDirectionalWarp: ["intensity", "angleOffset"],
    nonUniformBlur: ["maxRadius", "intensity"],
    // #509: hue/saturation moved to the collapsed Legacy group (drive them
    // on HSL Adjust), so only brightness/contrast stay animatable here.
    colorAdjust: ["brightness", "contrast"],
    posterize: ["levels"],
    sharpen: ["amount"],
    curvature: ["intensity"],
    edgeDetect: ["threshold"],
    distance: ["threshold", "maxDistance"],
    // generators
    gradient: ["angle", "centerX", "centerY"],
    pattern: ["scale", "angle", "thickness"],
    scatter: ["count", "positionJitter"],
    textImage: ["fontSize"],
    remap: ["inputMin", "inputMax", "outputMin", "outputMax"],
    time: ["speed"],
    smooth: ["factor"],
    noise: ["scaleY"],
    sdfShape: ["angle"],
    splatterCircular: ["phaseOffset"],
}

describe("animatable sweep (#505)", () => {
    test("every swept param is flagged, synthesizes its port, and stays ungrouped", () => {
        for (const [type, keys] of Object.entries(SWEPT)) {
            const def = nodeRegistry.get(type)
            expect(def).toBeTruthy()
            if (!def) continue
            for (const key of keys) {
                const schema = def.parameters[key] as {
                    type?: string
                    animatable?: boolean
                    group?: string
                } | undefined
                expect(schema).toBeTruthy()
                if (!schema) continue
                // 1. flag present on a numeric param type
                expect(`${type}.${key}:${schema.animatable}`).toBe(`${type}.${key}:true`)
                expect(schema.type === "slider" || schema.type === "number").toBe(true)
                // 3. these swept controls stay visible at spawn.
                const grouped = schema.group !== undefined
                    && def.parameterGroups?.[schema.group as string] !== undefined
                expect(`${type}.${key}:grouped=${grouped}`).toBe(`${type}.${key}:grouped=false`)
                // 2. synthesized (or pre-existing hand-declared) aligned port
                const aligned = def.ports.inputs.find(p => p.alignWithParam === key)
                expect(`${type}.${key}:port=${aligned ? "yes" : "MISSING"}`).toBe(`${type}.${key}:port=yes`)
                expect(aligned?.type).toBe("number")
            }
        }
    })

    test("splatterCircular phaseOffset left the Placement group and sits above the first group", () => {
        const def = nodeRegistry.get("splatterCircular")
        expect(def).toBeTruthy()
        if (!def) return
        const keys = Object.keys(def.parameters)
        const phaseIdx = keys.indexOf("phaseOffset")
        // First param carrying a collapsible-group tag
        const firstGrouped = keys.findIndex(k => {
            const g = (def.parameters[k] as { group?: string }).group
            return g !== undefined && def.parameterGroups?.[g] !== undefined
        })
        expect(phaseIdx >= 0).toBe(true)
        expect(firstGrouped >= 0).toBe(true)
        expect(phaseIdx < firstGrouped).toBe(true)
        expect(def.ports.inputs.some(p => p.id === "in-param-phaseOffset")).toBe(true)
    })

    test("remap bounds are un-paired (no rowWith) so each aligned port gets its own row Y", () => {
        const def = nodeRegistry.get("remap")
        expect(def).toBeTruthy()
        if (!def) return
        for (const key of ["inputMin", "inputMax", "outputMin", "outputMax"]) {
            const schema = def.parameters[key] as { rowWith?: string }
            expect(`${key}:rowWith=${schema.rowWith ?? "none"}`).toBe(`${key}:rowWith=none`)
        }
    })

    test("visibleWhen-gated swept params pass their gate to the synthesized port", () => {
        // A hidden param row must never anchor a dangling port dot; the
        // registry copies the schema's visibleWhen onto the port.
        const cases: Array<[string, string]> = [
            ["sdfShape", "angle"],       // pie/arc/ring only
            ["pattern", "angle"],        // stripes only
            ["scatter", "count"],        // layout-gated
        ]
        for (const [type, key] of cases) {
            const def = nodeRegistry.get(type)
            const port = def?.ports.inputs.find(p => p.alignWithParam === key)
            const schema = def?.parameters[key] as { visibleWhen?: unknown } | undefined
            expect(port).toBeTruthy()
            if (schema?.visibleWhen) {
                expect((port as { visibleWhen?: unknown }).visibleWhen).toBeTruthy()
            }
        }
    })
})
