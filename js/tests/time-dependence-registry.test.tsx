// @census nodes
// Frame States P0 (#536): time-dependence comes from the registry, not
// literal type lists. The old pattern (`type === "time" || "renderer2d"`)
// silently missed curve/plot/smooth inside filter interiors - a Curve-driven
// param in a filter subgraph froze during playback. These pins hold the
// registry lookup to the capability flags so a future time-dependent type
// (Frame States, ...) is picked up with zero list edits.

import { describe, test, expect } from "./framework"
import { isTimeDependentType, isTimeDependentNode, subgraphHasTimeDependentNodes, getNodeRegistry } from "../src/nodes"

describe("time-dependence registry lookup (#536)", () => {
    test("capability-flagged types report time-dependent", () => {
        // The two the literal lists used to name...
        expect(isTimeDependentType("time")).toBe(true)
        expect(isTimeDependentType("renderer2d")).toBe(true)
        // ...and the ones they missed.
        expect(isTimeDependentType("curve")).toBe(true)
        expect(isTimeDependentType("plot")).toBe(true)
        expect(isTimeDependentType("smooth")).toBe(true)
    })

    test("static types and unknown types are not time-dependent", () => {
        expect(isTimeDependentType("image")).toBe(false)
        expect(isTimeDependentType("blend")).toBe(false)
        expect(isTimeDependentType("no-such-type")).toBe(false)
        // vectorFrame BECAME time-dependent in #538 (animated states), and
        // since #863 per node, only while animated, as Particles is.
        expect(isTimeDependentType("vectorFrame")).toBe(false)
        expect(isTimeDependentNode({ type: "vectorFrame", params: {} })).toBe(false)
        const twoStates = [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: {} }]
        expect(isTimeDependentNode({ type: "vectorFrame", params: { states: twoStates } })).toBe(true)
    })

    test("subgraph check matches any interior node by capability", () => {
        expect(subgraphHasTimeDependentNodes([{ type: "blur" }, { type: "curve" }])).toBe(true)
        expect(subgraphHasTimeDependentNodes([{ type: "blur" }, { type: "levels" }])).toBe(false)
        expect(subgraphHasTimeDependentNodes([])).toBe(false)
        expect(subgraphHasTimeDependentNodes(undefined)).toBe(false)
    })

    test("lookup agrees with every registered definition's capability flag", () => {
        for (const def of getNodeRegistry().getAll()) {
            expect(isTimeDependentType(def.type)).toBe(def.capabilities?.timeDependent === true)
        }
    })
})
