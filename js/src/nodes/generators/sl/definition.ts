// Shader node (type `sl`): a program in SL, the OneJS shader language, drawn
// as an image (docs/archive/design/sl-node-design.md). The code is the `.sl` file a OneJS
// game loads; its declarations are the ports; its maths runs in linear light,
// as the game's does.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SLNodeParams } from "../../../node-types"
import { compileSL, slDiagnose, slReadsTime } from "../../../sl"
import { parseSLForSync } from "./sync"
import { executeSL } from "./execute"

export const DEFAULT_SL_CODE = `// A .sl file, as a OneJS game loads it. Each uniform is a port.
uniform float speed = 0.5;

float4 main() {
    float wave = sin(uv.x * 12 + time * speed * 6) * 0.5 + 0.5;
    return float4(uv.x, wave, uv.y, 1);
}
`

/** True when the node's program reads `time`, so it re-runs on a playback
 *  tick only then. A source that does not compile runs its last good program,
 *  whose clock use is unknown here, so it stays time-dependent. */
export function slNodeReadsTime(params: Record<string, unknown>): boolean {
    const code = typeof params.code === "string" ? params.code : ""
    const compiled = compileSL(code)
    return compiled.ok ? slReadsTime(compiled.program) : true
}

/** Every error in the source, placed, for the editor's underlines and the
 *  pill's chip (with the package's one-click fix where it has one). */
export function slNodeDiagnose(source: string): ReturnType<typeof slDiagnose> {
    return slDiagnose(source)
}

export const slNode: NodeDefinition<"sl"> = {
    type: "sl",
    displayName: "Shader",
    description: "A shader in SL, the OneJS shader language: the same .sl file runs in a OneJS game",
    category: "GENERATORS",
    width: 320,
    height: 240,
    minWidth: 240,
    minHeight: 200,
    paramsVersion: 1,
    capabilities: {
        sizing: { kind: "resizable", portManifestFloor: true },
        sideFloatingPorts: true,
        autoHidePorts: true,
        suppressAutoHeader: true,
        userSized: true,
        timeDependent: slNodeReadsTime,
        codeSource: {
            language: "sl",
            parse: parseSLForSync,
            inputControls: true,
            diagnose: slNodeDiagnose,
        },
    },

    ports: {
        // Inputs come from the program's declarations (params.portManifest).
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        code: {
            type: "text",
            label: "Code",
            description: "The shader, in SL. Uniforms and textures you declare become the node's inputs.",
            default: DEFAULT_SL_CODE,
            multiline: true,
            hideLabel: true,
        },
        width: {
            type: "stepped",
            label: "W",
            description: "Output width in pixels (Auto: the input image's size, else the document default)",
            default: null,
            steps: [null, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "height",
            group: "Output",
        },
        height: {
            type: "stepped",
            label: "H",
            description: "Output height in pixels (Auto: the input image's size, else the document default)",
            default: null,
            steps: [null, 256, 512, 1024, 2048, 4096],
            min: 1,
            max: 8192,
            rowWith: "width",
            group: "Output",
        },
        dataOut: {
            type: "toggle",
            label: "Output as Data",
            description: "On: the result is kept exactly as the shader returns it, numbers and all (a height of 0.5 stays 0.5; negatives and values over 1 are kept), for another Shader to read with its input as Data. Off: a colour picture.",
            default: false,
            group: "Output",
        },
    },

    parameterGroups: {
        Output: { collapsed: true },
    },

    agentSurface: {
        buttons: [
            {
                key: "syncManifest",
                label: "Sync Ports",
                description: "Re-compile the shader, rebuild its ports from the uniform and texture2D declarations, and report errors. Runs automatically after a code write.",
            },
        ],
    },

    getDefaultParams(): SLNodeParams {
        return { code: DEFAULT_SL_CODE, width: null, height: null, dataOut: false }
    },

    async execute(params: SLNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        return executeSL(params, context)
    },
}
