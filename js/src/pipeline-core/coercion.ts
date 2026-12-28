import type { PortType } from "../graph-model"
import type { NodeOutput } from "../pipeline"

/** `output` itself when it already fits `targetType`, a coerced copy, or
 *  null when no coercion exists. */
export function coerceOutput(output: NodeOutput, targetType: PortType): NodeOutput | null {
    if (targetType === "any") return output
    if (output.type === targetType) return output
    if (output.type === "empty" || output.type === "error") return output

    if (output.type === "number") {
        const v = output.value
        switch (targetType) {
            case "vector2": return { type: "vector2", x: v, y: v }
            case "vector3": return { type: "vector3", x: v, y: v, z: v }
            case "vector4": return { type: "vector4", x: v, y: v, z: v, w: v }
            case "color":   return { type: "color", r: v, g: v, b: v, a: 1 }
        }
    }

    if (output.type === "vector2") {
        switch (targetType) {
            case "number":  return { type: "number", value: output.x }
            case "vector3": return { type: "vector3", x: output.x, y: output.y, z: 0 }
            case "vector4": return { type: "vector4", x: output.x, y: output.y, z: 0, w: 1 }
            case "color":   return { type: "color", r: output.x, g: output.y, b: 0, a: 1 }
        }
    }

    if (output.type === "vector3") {
        switch (targetType) {
            case "number":  return { type: "number", value: output.x }
            case "vector2": return { type: "vector2", x: output.x, y: output.y }
            case "vector4": return { type: "vector4", x: output.x, y: output.y, z: output.z, w: 1 }
            case "color":   return { type: "color", r: output.x, g: output.y, b: output.z, a: 1 }
        }
    }

    if (output.type === "vector4") {
        switch (targetType) {
            case "number":  return { type: "number", value: output.x }
            case "vector2": return { type: "vector2", x: output.x, y: output.y }
            case "vector3": return { type: "vector3", x: output.x, y: output.y, z: output.z }
            case "color":   return { type: "color", r: output.x, g: output.y, b: output.z, a: output.w }
        }
    }

    if (output.type === "color") {
        switch (targetType) {
            case "number":  return { type: "number", value: output.r }
            case "vector2": return { type: "vector2", x: output.r, y: output.g }
            case "vector3": return { type: "vector3", x: output.r, y: output.g, z: output.b }
            case "vector4": return { type: "vector4", x: output.r, y: output.g, z: output.b, w: output.a }
        }
    }

    // `signal` has no coercion by design (it reaches here only for a target
    // type it does not equal). Collapsing a channel to a scalar requires a
    // sampling time that nothing at this seam knows; Sample Signal is the
    // explicit bridge. See docs/signal-design.md.
    return null
}
