// Behaviour: executor.ts.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { JavaScriptNodeParams } from "../../../node-types"
import { DEFAULT_JS_CODE, executeJavaScript, probeJSCompile } from "./executor"
import { parseDirectives } from "../../sourceDirectives"

export const javaScriptNode: NodeDefinition<"javascript"> = {
    type: "javascript",
    displayName: "JavaScript",
    description: "JavaScript you write that draws, computes or drives values on the board",
    category: "GENERATORS",
    width: 320,
    height: 320,
    minWidth: 240,
    minHeight: 200,
    paramsVersion: 1,
    capabilities: {
        sizing: { kind: "resizable", portManifestFloor: true },
        sideFloatingPorts: true,
        autoHidePorts: true,
        suppressAutoHeader: true,
        userSized: true,
        timeDependent: true,
        naturalDurationSec: (params) => (typeof params.code === "string" ? parseDirectives(params.code).duration ?? null : null),
        codeSource: {
            language: "javascript",
            parse: parseDirectives,
            probe: (source) => probeJSCompile(source),
            dynamicOutputs: true,
        },
    },

    ports: {
        // Directive-driven: the manifest rebuilds the ports.
        inputs: [],
        outputs: [],
    },

    parameters: {
        code: {
            type: "text",
            label: "Code",
            default: DEFAULT_JS_CODE,
            multiline: true,
            hideLabel: true,
        },
    },

    agentSurface: {
        buttons: [
            {
                key: "run",
                label: "Run",
                description: "Execute the script once (manual model: nothing runs until Run or global Play). Re-run after changing code or inputs, then read the output. Pass awaitCompletion to block until the pipeline settles.",
                completion: { kind: "pipeline-idle" },
            },
            {
                key: "syncManifest",
                label: "Sync Ports",
                description: "Re-parse //@input // @output directives and rebuild ports. Runs automatically after a code write; only needed standalone if ports look stale.",
            },
        ],
    },

    getDefaultParams(): JavaScriptNodeParams {
        // Mirrors the default code's `//@output`, so a new node has its port
        // before any sync.
        return {
            code: DEFAULT_JS_CODE,
            outputManifest: [{ name: "out", type: "renderer2d" }],
        }
    },

    async execute(
        params: JavaScriptNodeParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        return executeJavaScript(params, context)
    },
}
