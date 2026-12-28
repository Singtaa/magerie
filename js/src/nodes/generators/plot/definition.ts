// Desmos-style equations to a canvas2d Renderable: axes, grid, a curve per
// `y = f(x)`. Viewport and size come from its directives; a downstream
// Renderer2D draws it.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { PlotNodeParams } from "../../../node-types"
import { DEFAULT_PLOT_CODE, executePlot } from "./executor"
import { parsePlotForSync } from "./sync"

export const plotNode: NodeDefinition<"plot"> = {
    type: "plot",
    displayName: "Plot",
    description: "Draws the graph of an equation you type, like y = sin(x)",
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
        // For `y = sin(x + t)`; a static plot pays a cheap re-eval per tick.
        timeDependent: true,
        // No probe: parsePlotForSync reports every error.
        codeSource: { language: "plot", parse: parsePlotForSync },
    },

    ports: {
        inputs: [],
        outputs: [{ id: "out-renderer2d", name: "Output", type: "renderer2d" }],
    },

    parameters: {
        code: {
            type: "text",
            label: "Equations",
            default: DEFAULT_PLOT_CODE,
            multiline: true,
            hideLabel: true,
        },
    },

    agentSurface: {
        buttons: [
            {
                key: "syncManifest",
                label: "Sync Ports",
                description: "Re-parse the equations, rebuild ports, and surface parse errors. Runs automatically after a code write.",
            },
        ],
    },

    getDefaultParams(): PlotNodeParams {
        return { code: DEFAULT_PLOT_CODE }
    },

    async execute(
        params: PlotNodeParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        return executePlot(params, "out-renderer2d", context)
    },
}
