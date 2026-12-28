// A band just INSIDE the alpha edge; the invert->blur->multiply sub-graph it
// replaces darkened the centre too.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { InnerShadowParams } from "../../../node-types"
import { executeInnerEffect } from "../_innerEffect"

export const innerShadowNode: NodeDefinition<"innerShadow"> = {
    type: "innerShadow",
    displayName: "Inner Shadow",
    description: "Adds a soft shadow just inside the shape's edge, for a recessed look",
    category: "FILTERS",
    family: "shadowGlow",
    capabilities: { followsInput: true },
    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },
    parameters: {
        offsetX: { type: "slider", label: "Offset X", description: "Shadow horizontal offset (px). The shadow falls opposite the offset.", default: 0, min: -64, max: 64, step: 1 },
        offsetY: { type: "slider", label: "Offset Y", description: "Shadow vertical offset (px).", default: 6, min: -64, max: 64, step: 1 },
        blur: { animatable: true, type: "slider", label: "Blur", description: "Shadow softness (px).", default: 12, min: 0, max: 100, step: 1 },
        color: { type: "color", label: "Color", description: "Shadow color.", default: "#000000" },
        opacity: { animatable: true, type: "slider", label: "Opacity", description: "Shadow strength.", default: 0.7, min: 0, max: 1, step: 0.01 },
        choke: { animatable: true, type: "slider", label: "Choke", description: "Tightens the shadow toward the edge (0 = soft falloff).", default: 0, min: 0, max: 0.95, step: 0.01 },
        shadowOnly: { type: "checkbox", label: "Shadow Only", description: "Output just the shadow (transparent elsewhere) instead of compositing over the input.", default: false },
    },
    getDefaultParams(): InnerShadowParams {
        return { offsetX: 0, offsetY: 6, blur: 12, color: "#000000", opacity: 0.7, choke: 0, shadowOnly: false }
    },
    async execute(params: InnerShadowParams, context: ExecutionContext): Promise<PortOutput[]> {
        return executeInnerEffect(context, { ...params, effectOnly: params.shadowOnly }, 0, "inner-shadow")
    },
}
