// Routes one of several inputs to the output.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { SwitchParams } from "../../../node-types"
import { cloneHandle, passThroughGPUHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"

const INPUT_PORTS = ["in-a", "in-b", "in-c", "in-d"] as const

export const switchNode: NodeDefinition<"switch"> = {
    type: "switch",
    displayName: "Switch",
    description: "Passes on one of several inputs",
    category: "GENERATORS",
    family: "numbers",
    // Inputs A and B show, then one spare past the highest wired, to D (the
    // hidden `inputCount` count, a dropdown before port review B6).
    capabilities: { followsInput: true, growingInputs: { param: "inputCount", ids: INPUT_PORTS, max: 4, always: 2 } },
    isPassThrough: true,

    ports: {
        inputs: [
            { id: "in-a", name: "Input A", type: "image" },
            { id: "in-b", name: "Input B", type: "image" },
            { id: "in-c", name: "Input C", type: "image", visibleWhen: { param: "inputCount", min: 3 } },
            { id: "in-d", name: "Input D", type: "image", visibleWhen: { param: "inputCount", min: 4 } },
        ],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        selection: {
            // A slider so it can be driven: cutting between sources from a Time/Curve/
            // Math chain is the node's main use.
            type: "slider",
            label: "Selection",
            description: "Which input to pass through: 1 is A, 2 is B, up to the last input on the card",
            default: 1,
            min: 1,
            max: 4,
            step: 1,
            // Tops out at the inputs shown: no number picks one off the card.
            maxShownInputs: true,
            animatable: true,
        },
    },

    paramsVersion: 2,
    migrateParams(fromVersion: number, params: Record<string, unknown>): Record<string, unknown> {
        if (fromVersion < 2) {
            // v1 stored selection as a select string "1".."4".
            const n = parseInt(String(params.selection ?? "1"), 10)
            params.selection = Number.isFinite(n) ? Math.max(1, Math.min(4, n)) : 1
        }
        return params
    },

    getDefaultParams(): SwitchParams {
        return {
            selection: 1,
        }
    },

    async execute(
        params: SwitchParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const empty: PortOutput[] = [{ portId: "out-image", output: { type: "empty" } }]

        // 1-based; tolerates v1 strings and fractional driven values (a Curve ramp
        // cuts at .5 via round).
        // At most the inputs shown, as the slider: a driven 4 on a card showing
        // A to C picks C.
        const raw = Number(params.selection ?? 1)
        const shown = Math.max(2, Math.min(INPUT_PORTS.length, Number(params.inputCount ?? 2) || 2))
        const selectionIndex = Math.max(0, Math.min(shown - 1, (Number.isFinite(raw) ? Math.round(raw) : 1) - 1))

        const selectedPortId = INPUT_PORTS[selectionIndex]
        let selectedInput = context.getInput(selectedPortId)

        // Selected input unconnected: fall back to the first connected one.
        if (!selectedInput || selectedInput.type === "empty") {
            for (const portId of INPUT_PORTS) {
                const input = context.getInput(portId)
                if (input && input.type === "image") {
                    selectedInput = input
                    break
                }
            }
        }

        if (!selectedInput || selectedInput.type !== "image") {
            return waitingFor(selectedPortId)
        }

        const handle = selectedInput.handle
        if (context.gpu && handle.isGPU) {
            return [{
                portId: "out-image",
                output: { type: "image", handle: passThroughGPUHandle("switch", handle, context.gpu) },
            }]
        }

        if (!handle.isGPU) {
            return [{ portId: "out-image", output: { type: "image", handle: cloneHandle("switch", handle) } }]
        }

        return empty
    },
}
