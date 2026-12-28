// Inner Shadow's engine, compositing by adding light instead of darkening.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { InnerGlowParams } from "../../../node-types"
import { executeInnerEffect } from "../_innerEffect"

export const innerGlowNode: NodeDefinition<"innerGlow"> = {
    type: "innerGlow",
    displayName: "Inner Glow",
    description: "Adds a soft glow just inside the shape's edge, like a rim light",
    category: "FILTERS",
    family: "shadowGlow",
    capabilities: { followsInput: true },
    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },
    parameters: {
        offsetX: { type: "slider", label: "Offset X", description: "Glow horizontal offset (px, usually 0 for a centered rim).", default: 0, min: -64, max: 64, step: 1 },
        offsetY: { type: "slider", label: "Offset Y", description: "Glow vertical offset (px).", default: 0, min: -64, max: 64, step: 1 },
        blur: { animatable: true, type: "slider", label: "Blur", description: "Glow spread (px).", default: 14, min: 0, max: 100, step: 1 },
        color: { type: "color", label: "Color", description: "Glow color.", default: "#ffd27a" },
        opacity: { animatable: true, type: "slider", label: "Opacity", description: "Glow strength.", default: 0.8, min: 0, max: 1, step: 0.01 },
        choke: { animatable: true, type: "slider", label: "Choke", description: "Tightens the glow toward the edge.", default: 0, min: 0, max: 0.95, step: 0.01 },
        glowOnly: { type: "checkbox", label: "Glow Only", description: "Output just the glow instead of compositing over the input.", default: false },
    },
    getDefaultParams(): InnerGlowParams {
        return { offsetX: 0, offsetY: 0, blur: 14, color: "#ffd27a", opacity: 0.8, choke: 0, glowOnly: false }
    },
    async execute(params: InnerGlowParams, context: ExecutionContext): Promise<PortOutput[]> {
        return executeInnerEffect(context, { ...params, effectOnly: params.glowOnly }, 1, "inner-glow")
    },
}
