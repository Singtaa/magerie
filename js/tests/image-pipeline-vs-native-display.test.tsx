// Image display source — pipeline output vs native composite
//
// Pins the rule from `shouldUsePipelineOutput`. The native canvas composite
// reflects the painted layer stack; the pipeline output reflects whatever
// the Image executor actually returned (upstream pass-through, filter
// composite, instance mirror). When those diverge, the pipeline wins —
// otherwise the painted strokes mask upstream/filter/instance output.
//
// User-reported failure mode (paint, then wire Noise): native composite
// goes empty (postApply resets layers; native session soft-hides the
// painted layer and creates a fresh empty one), pipeline output is the
// noise pass-through. Without this rule the node displays the empty
// composite as a checker pattern.

import { describe, test, expect } from "./framework"
import { shouldUsePipelineOutput } from "../src/node-graph"

describe("shouldUsePipelineOutput — display-source rule", () => {
    test("plain painted image: prefer native composite", () => {
        expect(shouldUsePipelineOutput({
            locked: false,
            hasLayerFilter: false,
            hasUpstreamInput: false,
            isInstance: false,
        })).toBe(false)
    })

    test("paint then wire upstream: prefer pipeline output", () => {
        // User-reported bug: native composite is stale post-layer-reset.
        expect(shouldUsePipelineOutput({
            locked: false,
            hasLayerFilter: false,
            hasUpstreamInput: true,
            isInstance: false,
        })).toBe(true)
    })

    test("layer with a filter: prefer pipeline output", () => {
        // Existing behavior — native composite has no filter applied.
        expect(shouldUsePipelineOutput({
            locked: false,
            hasLayerFilter: true,
            hasUpstreamInput: false,
            isInstance: false,
        })).toBe(true)
    })

    test("image instance: prefer pipeline output (phantom upstream)", () => {
        expect(shouldUsePipelineOutput({
            locked: false,
            hasLayerFilter: false,
            hasUpstreamInput: false,
            isInstance: true,
        })).toBe(true)
    })

    test("locked image with upstream: ignore upstream, prefer native", () => {
        // params.locked short-circuits upstream in the executor; the
        // display must mirror that or it'd render a texture the
        // executor isn't actually returning.
        expect(shouldUsePipelineOutput({
            locked: true,
            hasLayerFilter: false,
            hasUpstreamInput: true,
            isInstance: false,
        })).toBe(false)
    })

    test("locked image with filter: locked still wins", () => {
        // Locked is the outer escape hatch — it suppresses all the
        // pipeline-wins triggers below.
        expect(shouldUsePipelineOutput({
            locked: true,
            hasLayerFilter: true,
            hasUpstreamInput: true,
            isInstance: true,
        })).toBe(false)
    })

    test("locked instance: pipeline output is suppressed even for instances", () => {
        // A locked instance is an unusual state, but the rule is
        // consistent — locked beats every other input.
        expect(shouldUsePipelineOutput({
            locked: true,
            hasLayerFilter: false,
            hasUpstreamInput: false,
            isInstance: true,
        })).toBe(false)
    })
})
