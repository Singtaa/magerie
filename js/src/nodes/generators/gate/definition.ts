// Gate (signal domain, docs/signal-design.md): threshold with hysteresis,
// attack, release and hold, 0..1 in and out. Turns "how loud is the
// narrator" into "is the narrator speaking", the shape a clip's opacity
// wants.
//
// A RAMP, not a switch: a hard switch on an opacity reads as a glitch. One
// pure forward pass in js/src/signal/, no instance state, so it is
// deterministic under scrub.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { GateParams } from "../../../node-types"
import { EMPTY_CHANNEL, gateChannel, autoGateThreshold } from "../../../signal"

export const gateNode: NodeDefinition<"gate"> = {
    type: "gate",
    displayName: "Gate",
    searchAliases: ["gate", "threshold", "trigger", "signal", "noise gate", "ducking"],
    description: "Opens when a signal rises past a threshold and closes when it drops back",
    category: "GENERATORS",
    family: "signals",
    width: 220,

    ports: {
        inputs: [{ id: "in-signal", name: "Signal", type: "signal" }],
        outputs: [{ id: "out-signal", name: "Signal", type: "signal" }],
    },

    parameters: {
        auto: {
            type: "toggle",
            label: "Auto Threshold",
            description: "Find the level that separates speech from room tone in THIS recording, instead of using a fixed number. Turn it off to set the threshold by hand.",
            default: true,
        },
        threshold: {
            type: "slider",
            label: "Threshold",
            description: "The level the signal has to pass for the gate to open. Around 0.15 separates speech from room tone on a normal recording.",
            default: 0.15,
            min: 0,
            max: 1,
            step: 0.01,
            animatable: true,
            visibleWhen: { param: "auto", values: [false] },
        },
        hysteresis: {
            type: "slider",
            label: "Hysteresis",
            description: "How far below the threshold the signal must fall before the gate closes. Stops it flickering on material that hovers right at the threshold.",
            default: 0.05,
            min: 0,
            max: 0.5,
            step: 0.01,
            visibleWhen: { param: "auto", values: [false] },
        },
        attackMs: {
            type: "number",
            label: "Attack (ms)",
            description: "Milliseconds to fade fully open. Around 30 feels immediate without popping.",
            default: 30,
            min: 0,
            max: 5000,
            step: 10,
        },
        releaseMs: {
            type: "number",
            label: "Release (ms)",
            description: "Milliseconds to fade back closed. Longer values let a graphic linger after the sentence ends.",
            default: 250,
            min: 0,
            max: 5000,
            step: 10,
        },
        holdMs: {
            type: "number",
            label: "Hold (ms)",
            description: "Milliseconds the gate stays open after the signal drops. Around 200 bridges the gaps between words so a graphic does not blink per syllable.",
            default: 200,
            min: 0,
            max: 5000,
            step: 10,
        },
    },

    getDefaultParams(): GateParams {
        return { auto: true, threshold: 0.15, hysteresis: 0.05, attackMs: 30, releaseMs: 250, holdMs: 200 }
    },

    async execute(
        params: GateParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-signal")
        if (!input || input.type !== "signal") {
            return [{ portId: "out-signal", output: { type: "signal", channel: EMPTY_CHANNEL } }]
        }
        // AUTO derives the threshold from the material. `!== false` so nodes saved
        // before the flag get it.
        const level = params.auto !== false
            ? autoGateThreshold(input.channel)
            : { threshold: params.threshold ?? 0.15, hysteresis: params.hysteresis ?? 0.05 }
        const channel = gateChannel(input.channel, {
            threshold: level.threshold,
            hysteresis: level.hysteresis,
            attackMs: params.attackMs ?? 30,
            releaseMs: params.releaseMs ?? 250,
            holdMs: params.holdMs ?? 200,
        })
        return [{ portId: "out-signal", output: { type: "signal", channel } }]
    },
}
