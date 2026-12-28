// { t, v } keyframes sampled at the driving clock (linear between, HOLD
// outside). Wired into a param-driving port, it keyframes that param.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { CurveNodeParams } from "../../../node-types"
import { sampleEnvelope } from "../../../pipeline-core"
import { makeChannel } from "../../../signal"

/** Above any comp fps a timeline binding lowers to; 300 samples for the
 *  default 5 s window. */
const SIGNAL_BAKE_HZ = 60

export const curveNode: NodeDefinition<"curve"> = {
    type: "curve",
    // Not "Curve": one letter from the Curves filter. The type id stays.
    displayName: "Animation Curve",
    searchAliases: ["curve", "keyframe", "ease", "envelope"],
    description: "A keyframed curve over time that drives a number slider",
    category: "GENERATORS",
    family: "numbers",
    width: 260,
    capabilities: {
        timeDependent: true,
    },

    ports: {
        inputs: [{ id: "in-time", name: "Time", type: "number" }],
        outputs: [
            { id: "out-value", name: "Value", type: "number" },
            // The SAME points baked over the editor window: a deterministic
            // signal source with no audio and no native call (tests rely on it).
            { id: "out-signal", name: "Signal", type: "signal" },
        ],
    },

    parameters: {
        points: {
            type: "curve",
            label: "Curve",
            hideLabel: true,
            description: "Keyframe points: click to add, drag to move, right-click to delete. Linear between points, hold outside.",
            default: [{ t: 0, v: 0 }, { t: 1, v: 1 }],
            durationParam: "duration",
            vMinParam: "vMin",
            vMaxParam: "vMax",
        },
        duration: {
            type: "number",
            label: "Window",
            description: "Editor time window in seconds. Display only: sampling holds past the last point regardless.",
            default: 5,
            min: 0.1,
            step: 0.1,
        },
        vMin: {
            type: "number",
            label: "Min",
            description: "Editor value-window minimum. Set to the driven param's range (e.g. 0 for blur radius).",
            default: 0,
            step: 0.1,
            rowWith: "vMax",
        },
        vMax: {
            type: "number",
            label: "Max",
            description: "Editor value-window maximum. Set to the driven param's range (e.g. 100 for blur radius).",
            default: 1,
            step: 0.1,
            rowWith: "vMin",
        },
    },

    getDefaultParams(): CurveNodeParams {
        return {
            points: [{ t: 0, v: 0 }, { t: 1, v: 1 }],
            duration: 5,
            vMin: 0,
            vMax: 1,
        }
    },

    async execute(
        params: CurveNodeParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // A wired time, else context.time (the ClipClock inside filter child
        // graphs). No isPlaying gate, unlike the Time node (whose value doubles
        // as a manual number): engine time persists across pause, so unrelated
        // re-executes stay continuous.
        const timeInput = context.getInput("in-time")
        const t = timeInput?.type === "number" ? timeInput.value : (context.time ?? 0)
        const v = sampleEnvelope(params.points, t, 0)

        // Mirrored into the read-only param displays, as for Time.
        context.setState?.("currentOutput", v)

        // A channel needs a span, and the window is the one the user drew.
        const duration = Math.max(0.1, params.duration ?? 5)
        const n = Math.max(1, Math.round(duration * SIGNAL_BAKE_HZ))
        const values = new Array<number>(n)
        for (let i = 0; i < n; i++) values[i] = sampleEnvelope(params.points, i / SIGNAL_BAKE_HZ, 0)

        return [
            { portId: "out-value", output: { type: "number", value: v } },
            { portId: "out-signal", output: { type: "signal", channel: makeChannel(values, SIGNAL_BAKE_HZ) } },
        ]
    },
}
