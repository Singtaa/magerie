// Stock signal subgraphs (docs/signal-design.md). The interior is ORDINARY
// nodes, so a different threshold is one open away; that's why it's a
// subgraph, not an opaque node.
//
// Built as `convertToSubgraph` builds a wrapper (interior graph, then
// `reconcileSubgraphSlots` derives slots from the exported primitives), so a
// preset is indistinguishable from a hand-made one.

import type { Graph } from "./types"
import type { GraphNode } from "../graph-model"
import { createGraphNode, calculateNodeMinSize, rebuildSubgraphPorts } from "./nodeFactory"
import { runtimeGraphToSubgraph } from "./graph-container"
import { reconcileSubgraphSlots } from "../board"
import { generateConnectionId } from "../graph-model"
/** Lives with the preset, named for its case; a bare Signal primitive
 *  takes the node's own name, "Signal". */
export const SPEECH_GATE_CHANNEL_NAME = "Narration"

export type SignalPresetId = "speechGate"

export interface SignalPreset {
    id: SignalPresetId
    displayName: string
    description: string
    searchAliases: string[]
}

export const SIGNAL_PRESETS: readonly SignalPreset[] = [
    {
        id: "speechGate",
        displayName: "Speech Gate",
        description: "Drop on a narration clip: outputs a signal that opens while someone is talking",
        searchAliases: ["speech", "gate", "narration", "voice", "talking", "signal", "ducking", "vo"],
    },
]

/**
 * Clip Media -> Audio Level -> Gate -> Smooth -> Signal("Narration"). The
 * Gate's defaults suit speech (a hold that bridges gaps between words);
 * Smooth keeps an opacity ramp from reading as flicker.
 */
export function buildSpeechGateSubgraph(x: number, y: number): GraphNode {
    // EXPORTED is what makes reconcileSubgraphSlots treat them as the
    // wrapper's ports; unexported, the wrapper gets none.
    const media = createGraphNode({ type: "clipMedia", x: 0, y: 120, label: "Clip Audio" })
    media.exported = true
    // RMS, not peak: peak's noise floor is high, so narration pauses still
    // peak above any fixed threshold (a real narration's 10th percentile: 0.133
    // peak, 0.052 RMS). The gate derives its own threshold and needs
    // separation, which RMS gives.
    const level = createGraphNode({ type: "audioLevel", x: 220, y: 120, params: { hz: 30, mode: "rms", gain: 1, offset: 0 } })
    const gate = createGraphNode({ type: "gate", x: 460, y: 120 })
    const smooth = createGraphNode({ type: "smooth", x: 700, y: 120, params: { value: 0, factor: 0.35 } })
    const out = createGraphNode({ type: "signal", x: 940, y: 120, label: SPEECH_GATE_CHANNEL_NAME })
    out.exported = true

    const link = (a: GraphNode, aPort: string, b: GraphNode, bPort: string) => ({
        id: generateConnectionId(),
        fromNodeId: a.id, fromPortId: `${a.id}-${aPort}`,
        toNodeId: b.id, toPortId: `${b.id}-${bPort}`,
    })
    const interior: Graph = {
        nodes: [media, level, gate, smooth, out],
        connections: [
            link(media, "out-media", level, "in-video"),
            link(level, "out-signal", gate, "in-signal"),
            link(gate, "out-signal", smooth, "in-signal"),
            link(smooth, "out-signal", out, "in-signal"),
        ],
    }

    const reconciled = reconcileSubgraphSlots(interior, { portSlots: [], assetSlots: [] })
    const params: Record<string, unknown> = { portSlots: reconciled.portSlots, assetSlots: reconciled.assetSlots }
    const size = calculateNodeMinSize("subgraph", params)
    const wrapper = createGraphNode({
        type: "subgraph",
        x: x - size.width / 2,
        y: y - size.height / 2,
        label: "Speech Gate",
        params,
    })
    wrapper.subgraph = runtimeGraphToSubgraph(interior)
    rebuildSubgraphPorts(wrapper)
    return wrapper
}

export function buildSignalPreset(id: SignalPresetId, x: number, y: number): GraphNode | null {
    return id === "speechGate" ? buildSpeechGateSubgraph(x, y) : null
}
