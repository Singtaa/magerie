// A scalar, vec2, vec3 or vec4.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { NumberNodeParams } from "../../../node-types"
import type { ParameterSchema } from "../../types"
import { curveForRange } from "../../../number-drag"

export const numberNode: NodeDefinition<"number"> = {
    type: "number",
    displayName: "Number",
    searchAliases: ["value", "slider", "float"],
    description: "A number you set, or a vector of 2 to 4 numbers",
    category: "INPUT",

    ports: {
        // With an input wired, the component controls mirror the flowing value
        // read-only rather than the stale params.
        inputs: [
            { id: "in-value", name: "Value", type: "number", alignWithParams: ["value"], visibleWhen: { param: "mode", values: ["scalar"] } },
            { id: "in-vec2", name: "Vec2", type: "vector2", alignWithParams: ["x", "y"], visibleWhen: { param: "mode", values: ["vec2"] } },
            { id: "in-vec3", name: "Vec3", type: "vector3", alignWithParams: ["x", "y", "z"], visibleWhen: { param: "mode", values: ["vec3"] } },
            { id: "in-vec4", name: "Vec4", type: "vector4", alignWithParams: ["x", "y", "z", "w"], visibleWhen: { param: "mode", values: ["vec4"] } },
        ],
        outputs: [
            { id: "out-value", name: "Value", type: "number", visibleWhen: { param: "mode", values: ["scalar"] } },
            { id: "out-vec2", name: "Vec2", type: "vector2", visibleWhen: { param: "mode", values: ["vec2"] } },
            { id: "out-vec3", name: "Vec3", type: "vector3", visibleWhen: { param: "mode", values: ["vec3"] } },
            { id: "out-vec4", name: "Vec4", type: "vector4", visibleWhen: { param: "mode", values: ["vec4"] } },
        ],
    },

    parameters: {
        mode: {
            type: "select",
            label: "Mode",
            default: "scalar",
            hideLabel: true,
            options: [
                { label: "Scalar", value: "scalar" },
                { label: "Vec2", value: "vec2" },
                { label: "Vec3", value: "vec3" },
                { label: "Vec4", value: "vec4" },
            ],
        },
        value: {
            type: "number",
            label: "Value",
            default: 0,
            step: 0.01,
            visibleWhen: { param: "mode", values: ["scalar"] },
        },
        x: {
            type: "number",
            label: "X",
            default: 0,
            step: 0.01,
            rowWith: "y",
            visibleWhen: { param: "mode", values: ["vec2", "vec3", "vec4"] },
        },
        y: {
            type: "number",
            label: "Y",
            default: 0,
            step: 0.01,
            rowWith: "x",
            visibleWhen: { param: "mode", values: ["vec2", "vec3", "vec4"] },
        },
        z: {
            type: "number",
            label: "Z",
            default: 0,
            step: 0.01,
            rowWith: "w",
            visibleWhen: { param: "mode", values: ["vec3", "vec4"] },
        },
        w: {
            type: "number",
            label: "W",
            default: 0,
            step: 0.01,
            rowWith: "z",
            visibleWhen: { param: "mode", values: ["vec4"] },
        },
        // Soft limits: Value drags like a slider over them.
        range: {
            type: "checkbox",
            label: "Range",
            description: "Value drags on a slider from Min to Max, for a knob a person will drag. A typed value may still go past them.",
            default: false,
            group: "More",
            visibleWhen: { param: "mode", values: ["scalar"] },
        },
        min: {
            type: "number",
            label: "Min",
            default: 0,
            step: 0.01,
            rowWith: "max",
            group: "More",
            visibleWhen: [{ param: "mode", values: ["scalar"] }, { param: "range", values: [true] }],
        },
        max: {
            type: "number",
            label: "Max",
            default: 1,
            step: 0.01,
            rowWith: "min",
            group: "More",
            visibleWhen: [{ param: "mode", values: ["scalar"] }, { param: "range", values: [true] }],
        },
    },

    parameterGroups: {
        More: { collapsed: true },
    },

    // Range on: Value's row is a slider over Min..Max, log when that spans
    // three decades or more (curveForRange).
    shownParam(key: string, schema: ParameterSchema, params: Record<string, unknown> | undefined): ParameterSchema {
        if (key !== "value" || schema.type !== "number" || params?.range !== true) return schema
        const min = params.min, max = params.max
        if (typeof min !== "number" || typeof max !== "number" || !Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) return schema
        const step = schema.step ?? 0.01
        return {
            type: "slider", label: schema.label, description: schema.description, visibleWhen: schema.visibleWhen,
            default: schema.default, min, max, step, allowUnbounded: true, curve: curveForRange(min, max, step),
        }
    },

    getDefaultParams(): NumberNodeParams {
        return {
            mode: "scalar",
            value: 0,
            x: 0,
            y: 0,
            z: 0,
            w: 0,
            range: false,
            min: 0,
            max: 1,
        }
    },

    getExportablePortInfo(params) {
        const mode = params?.mode ?? "scalar"
        switch (mode) {
            case "vec2": return { inputPortId: "in-vec2", outputPortId: "out-vec2", portType: "vector2" }
            case "vec3": return { inputPortId: "in-vec3", outputPortId: "out-vec3", portType: "vector3" }
            case "vec4": return { inputPortId: "in-vec4", outputPortId: "out-vec4", portType: "vector4" }
            default: return { inputPortId: "in-value", outputPortId: "out-value", portType: "number" }
        }
    },

    async execute(params: NumberNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const mode = params.mode ?? "scalar"

        switch (mode) {
            case "vec2": {
                const input = context.getInput("in-vec2")
                const output = input?.type === "vector2"
                    ? input
                    : { type: "vector2" as const, x: params.x ?? 0, y: params.y ?? 0 }
                return [{ portId: "out-vec2", output }]
            }
            case "vec3": {
                const input = context.getInput("in-vec3")
                const output = input?.type === "vector3"
                    ? input
                    : { type: "vector3" as const, x: params.x ?? 0, y: params.y ?? 0, z: params.z ?? 0 }
                return [{ portId: "out-vec3", output }]
            }
            case "vec4": {
                const input = context.getInput("in-vec4")
                const output = input?.type === "vector4"
                    ? input
                    : { type: "vector4" as const, x: params.x ?? 0, y: params.y ?? 0, z: params.z ?? 0, w: params.w ?? 0 }
                return [{ portId: "out-vec4", output }]
            }
            default: {
                const input = context.getInput("in-value")
                const output = input?.type === "number"
                    ? input
                    : { type: "number" as const, value: params.value ?? 0 }
                return [{ portId: "out-value", output }]
            }
        }
    },
}
