// Shot data for the "Code Nodes" Handbook clip (`code-nodes`).
//
// Beat sheet: docs/video-demos/code-nodes.md
//
// The shot list's beat: "Shader node wired to an Image node. Change one
// number in the shader (a color multiplier); the picture updates as you
// type." Re-shot for SL (docs/archive/design/sl-node-design.md section 7): the first take
// was a GLSL node into Renderer 2D, and the GLSL node is gone.
//
// What it proves (gap H): the code editor was never missing. The shot list
// filed this clip under "GraphContentArea mounted - it owns the code editor",
// but the editor is NodeGraph's own (GraphNodeSlot -> CodeNode -> CodeEditor),
// so the recorder has always mounted it. Typing into it is a click to focus
// plus the `type` step.
//
// The number sits at the END of line 1 on purpose. A click lands the caret by
// position, and "the end of the first line" is a position the shot can aim at
// without knowing glyph metrics: far right of the editor, first line's height.
// ArrowLeft steps back over the `;`, Backspace removes the old digit.

import { createGraphNode } from "../../../src/node-graph"
import type { ConnectionData, GraphNode } from "../../../src/node-graph"
import type { BrushSettings } from "../../../src/brush"
import type { Shot, Target } from "../types"

/** A `.sl` file whose first line is the uniform being edited, so the
 *  edited number sits at the end of line 1. `warm` scales the red channel
 *  of a soft radial glow, so 0.2 -> 0.9 turns a cold blue disc into a warm
 *  one. Editing the uniform's default in the code is the edit; its control
 *  under the pill's gear is the other way in. */
const CODE = [
    "uniform float warm = 0.2;",
    "",
    "float4 main() {",
    "    float d = length(uv - 0.5);",
    "    float glow = smoothstep(0.45, 0, d);",
    "    float3 col = float3(warm, 0.35, 0.9 - 0.6 * warm);",
    "    return float4(col * glow, 1);",
    "}",
].join("\n")

const SHADER: GraphNode = (() => {
    const n = createGraphNode({ type: "sl", x: 0, y: 0, id: "shader" })
    return { ...n, width: 520, height: 300, params: { ...n.params, code: CODE, width: 512, height: 512 } }
})()
/** The Shader node's body is its editor, so the picture shows downstream:
 *  an Image node displays what is wired into it (and can be painted on). */
const RENDER: GraphNode = (() => {
    const n = createGraphNode({ type: "image", x: 600, y: 0, id: "render" })
    return { ...n, width: 300, height: 300 }
})()

const WIRES: ConnectionData[] = [{
    id: "w1",
    fromNodeId: "shader", fromPortId: "shader-out-image",
    toNodeId: "render", toPortId: "render-in-image",
}]

const LAYOUT: Shot["layout"] = {
    shader: { x: 0, y: 0, w: 520, h: 300 },
    render: { x: 600, y: 0, w: 300, h: 300 },
}

/** The end of line 1 of the shader: far right of the editor, first line. */
const LINE_1_END: Target = { kind: "testId", testId: "sl-editor-shader", u: 0.97, v: 0.06 }
const OFF: Target = { kind: "xy", x: 640, y: 660 }
const HOME: Target = { kind: "xy", x: 1150, y: 660 }

const UNUSED_BRUSH: BrushSettings = {
    size: 20,
    color: { r: 0.11, g: 0.12, b: 0.16 },
    opacity: 1,
    spacing: 0.06,
    blendMode: "normal",
}

export const codeNodesShot: Shot = {
    name: "code-nodes",
    fps: 60,
    duration: 8.0,

    brush: UNUSED_BRUSH,
    paintInset: 0.2,
    verifyOutputs: ["render"],
    // The commit is the whole point: the edit must reach the node's params,
    // not just the editor's text.
    verifyParams: { shader: { code: CODE.replace("0.2;", "0.9;") } },
    layout: LAYOUT,

    initialGraph: { nodes: [], connections: [] },
    setup: c => {
        c.dispatch({ type: "addNode", node: SHADER })
        c.dispatch({ type: "addNode", node: RENDER })
        for (const w of WIRES) c.dispatch({ type: "addConnection", connection: w })
    },
    events: [],
    tracks: [],

    pointerHome: { x: 1150, y: 660 },
    pointer: [
        { kind: "move", at: 0.3, dur: 0.8, to: LINE_1_END, ease: "outCubic" },
        // Two clicks, as for a person: the editor takes no pointer until its
        // node is selected (CodeNode gates it on `isSelected`), so the first
        // click selects and the second places the caret. With one click the
        // first take's Backspace hit the SELECTED NODE and deleted it.
        { kind: "click", at: 1.1, target: LINE_1_END },
        { kind: "click", at: 1.5, target: LINE_1_END },
        { kind: "key", at: 1.9, key: "ArrowLeft" },
        { kind: "key", at: 2.2, key: "Backspace" },
        { kind: "type", at: 2.5, dur: 0.4, text: "9" },
        // Click off the editor: a person does, and it commits the edit on
        // THIS frame (CodeNode's handleBlur) rather than when the 500ms
        // debounce happens to fire.
        { kind: "move", at: 3.2, dur: 0.5, to: OFF, ease: "outCubic" },
        { kind: "click", at: 3.8, target: OFF },
        { kind: "move", at: 4.5, dur: 0.7, to: HOME, ease: "outCubic" },
    ],

    camera: [{ at: 0, dur: 0, frame: ["shader", "render"], pad: 0.04 }],

    captions: [
        { at: 0.5, until: 2.4, text: "Change a number" },
        { at: 3.9, until: 6.5, text: "The picture follows" },
    ],
}
