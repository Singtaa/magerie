// Dragging a port into empty space creates a node and wires it:
//   - an OUTPUT drag makes a DESTINATION: PORT_TYPE_DEFAULTS.
//   - an INPUT drag makes a SOURCE wired back into it: PORT_TYPE_SOURCE_DEFAULTS.
// A type with no entry never cancels silently: the release opens the Omni
// menu on the nodes that fit (useDefaultNodeSpawn).
// Here, not in graph-model, so graph-model stays free of node-catalog
// knowledge.

import type { PortType } from "../graph-model"
import type { NodeType } from "../node-types"
import type { DefaultDestination, DefaultSource } from "./types"

export const PORT_TYPE_DEFAULTS: Partial<Record<PortType, DefaultDestination>> = {
    image:      { nodeType: "image",      inputPortId: "in-image" },
    number:     { nodeType: "number",     inputPortId: "in-value" },
    vector2:    { nodeType: "number",     inputPortId: "in-vec2", initialParams: { mode: "vec2" } },
    vector3:    { nodeType: "number",     inputPortId: "in-vec3", initialParams: { mode: "vec3" } },
    vector4:    { nodeType: "number",     inputPortId: "in-vec4", initialParams: { mode: "vec4" } },
    color:      { nodeType: "color",      inputPortId: "in-color" },
    text:       { nodeType: "text",       inputPortId: "in-text" },
    // A Route's road or river: the Path node is the one that takes it,
    // drawing it into a field.
    path:       { nodeType: "path",       inputPortId: "in-path" },
    // A Spreadsheet's cells: the Chart is the one node that takes them.
    table:      { nodeType: "chart",      inputPortId: "in-table" },
    renderer2d: { nodeType: "renderer2d", inputPortId: "in-renderer2d" },
    video:      { nodeType: "videoMonitor", inputPortId: "in-video" },
    imageArray: { nodeType: "frameGrid",  inputPortId: "in-frames" },
    // The bridge back to numbers: wanted next more often than any shaper.
    signal:     { nodeType: "sampleSignal", inputPortId: "in-signal" },
    // As an image's Image node: a Mesh node fed by the wire, to edit on.
    mesh:       { nodeType: "mesh",       inputPortId: "in-mesh" },
    // As a mesh's Mesh node: a Skeleton node fed by the wire, its rig and
    // meshes to look at and edit on, then on to a Scene.
    skeleton:   { nodeType: "skeleton",   inputPortId: "in-skeleton" },
    // An Effect goes into a Scene's Object input and nowhere else a mesh
    // goes (portTakesType's takesCharacter): the Scene is the one place.
    effect:     { nodeType: "scene",      inputPortId: "in-object-1" },
    // As an image's Image node: the node that shows the material.
    material:   { nodeType: "materialPreview", inputPortId: "in-material" },
}

/** null = no default: the Omni menu offers the nodes that fit. `useDefaultNodeSpawn`'s "references unregistered
 *  node type" warning catches a typo'd or stale entry. */
export function getPortTypeDefault(portType: PortType): DefaultDestination | null {
    return PORT_TYPE_DEFAULTS[portType] ?? null
}

/** Deliberately absent, so the Omni menu offers the choice: `renderer2d`
 *  (plot and javascript are equally plausible), `any`, `path` (no node
 *  makes a path yet), and `skeleton` (the Skeleton node and each body part
 *  make one). */
export const PORT_TYPE_SOURCE_DEFAULTS: Partial<Record<PortType, DefaultSource>> = {
    image:      { nodeType: "image",         outputPortId: "out-image" },
    number:     { nodeType: "number",        outputPortId: "out-value" },
    vector2:    { nodeType: "number",        outputPortId: "out-vec2", initialParams: { mode: "vec2" } },
    vector3:    { nodeType: "number",        outputPortId: "out-vec3", initialParams: { mode: "vec3" } },
    vector4:    { nodeType: "number",        outputPortId: "out-vec4", initialParams: { mode: "vec4" } },
    color:      { nodeType: "color",         outputPortId: "out-color" },
    text:       { nodeType: "text",          outputPortId: "out-text" },
    // A clip, not a timeline, which opens empty. The Proxy spawns EMPTY like
    // the palette's, so no `initialParams`.
    video:      { nodeType: "videoProxy",    outputPortId: "out-video" },
    // "Where does a signal come from": the voice. A Curve reads as unrelated
    // animation; Audio Level says on its body that it needs audio.
    signal:     { nodeType: "audioLevel",    outputPortId: "out-signal" },
    mesh:       { nodeType: "mesh",          outputPortId: "out-mesh" },
    table:      { nodeType: "spreadsheet",   outputPortId: "out-table" },
    // The Material node: where a material starts (Material Blend mixes two).
    material:   { nodeType: "material",      outputPortId: "out-material" },
    // Frames start as a Flipbook's drawings (Frame Baker reworks frames it is given).
    imageArray: { nodeType: "flipbook",      outputPortId: "out-frames" },
}

/** null = no default, as `getPortTypeDefault`. */
export function getPortTypeSourceDefault(portType: PortType): DefaultSource | null {
    return PORT_TYPE_SOURCE_DEFAULTS[portType] ?? null
}

/** Params that start the spawned source at the value the input carried.
 *  `packed` is 1..4 floats, RGBA 0-1 for color (`ShaderInputEntry.default`'s
 *  format). null when the source has no seedable param. */
export function sourceParamsForValue(portType: PortType, packed: number[]): Record<string, unknown> | null {
    switch (portType) {
        case "number":  return { value: packed[0] ?? 0 }
        case "vector2": return { x: packed[0] ?? 0, y: packed[1] ?? 0 }
        case "vector3": return { x: packed[0] ?? 0, y: packed[1] ?? 0, z: packed[2] ?? 0 }
        case "vector4": return { x: packed[0] ?? 0, y: packed[1] ?? 0, z: packed[2] ?? 0, w: packed[3] ?? 0 }
        case "color": {
            const hex2 = (v: number) =>
                Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")
            const [r = 0, g = 0, b = 0, a = 1] = packed
            const rgb = `#${hex2(r)}${hex2(g)}${hex2(b)}`
            return { color: a >= 1 ? rgb : `${rgb}${hex2(a)}` }
        }
        default: return null
    }
}
