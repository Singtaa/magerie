// #569's `deprecated` parameter flag, honoured consistently (review round).
//
// A deprecated param keeps its entry in `parameters` so saved documents and
// the script API still accept the key, but never renders a control. Three
// independent passes decide whether a param row exists:
//
//   NodeParameters.isVisible        - what actually renders
//   calculateNodeMinSize            - the node's spawn height
//   usePortPositions                - where an aligned port's diamond sits
//
// Only the first read the flag, so every newly created Blur node - one of the
// most-used nodes in the app - spawned with a select row's worth of empty
// space below the Radius slider. The port-alignment half is latent today
// (Blur's only aligned param is declared above `quality`), but any definition
// that puts a deprecated param above an animatable one would misplace the
// port diamond until the first measured layout.

import { describe, test, expect } from "./framework"
import { calculateNodeMinSize, isParamRowRendered } from "../src/node-graph"
import { blurNode } from "../src/nodes"
import type { ParameterSchema } from "../src/nodes"

describe("deprecated params are hidden by every visibility pass (#569)", () => {
    test("the shared predicate rejects a deprecated schema", () => {
        const schema = blurNode.parameters!.quality as ParameterSchema
        // Liveness: this really is the deprecated one, so a rename in the
        // definition cannot quietly turn this suite into a no-op.
        expect((schema as { deprecated?: boolean }).deprecated).toBe(true)
        expect(isParamRowRendered("quality", schema, {})).toBe(false)

        // ...and a live sibling still passes, so the predicate is not just
        // returning false for everything.
        expect(isParamRowRendered("radius", blurNode.parameters!.radius as ParameterSchema, {})).toBe(true)
    })

    test("the predicate still honours visibleWhen and hideWhenEmpty", () => {
        const gated: ParameterSchema = {
            type: "slider", label: "G", description: "", default: 0, min: 0, max: 1, step: 0.1,
            visibleWhen: { param: "mode", values: ["on"] },
        } as ParameterSchema
        expect(isParamRowRendered("g", gated, { mode: "on" })).toBe(true)
        expect(isParamRowRendered("g", gated, { mode: "off" })).toBe(false)

        const path: ParameterSchema = {
            type: "text", label: "File", description: "", default: "", hideWhenEmpty: true,
        } as ParameterSchema
        expect(isParamRowRendered("File", path, { File: "" })).toBe(false)
    })

    test("a Blur node does not reserve height for its retired Quality row", () => {
        const params = { ...blurNode.getDefaultParams() } as Record<string, unknown>
        const withRetired = calculateNodeMinSize("blur", params)

        // Compare against the same node with the deprecated entry removed
        // outright: if the sizing pass is honouring the flag, the two agree.
        const original = blurNode.parameters!.quality
        delete (blurNode.parameters as Record<string, unknown>).quality
        let withoutRetired: ReturnType<typeof calculateNodeMinSize>
        try {
            withoutRetired = calculateNodeMinSize("blur", params)
        } finally {
            ;(blurNode.parameters as Record<string, unknown>).quality = original
        }

        // Liveness: the node has real height, so "equal" is not two zeroes.
        expect(withRetired.height).toBeGreaterThan(40)
        expect(withRetired.height).toBe(withoutRetired.height)
    })
})
