// Video Monitor Node Definition
// Preview player for any video composition: plays its input via a native
// playback session (owned by VideoMonitorNode.tsx, which binds the session's
// output texture and renders the transport bar). Passes the composition
// through so a monitor can sit inline between a source and an exporter.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { VideoMonitorParams } from "../../../video"

export const videoMonitorNode: NodeDefinition<"videoMonitor"> = {
    type: "videoMonitor",
    displayName: "Video Monitor",
    searchAliases: ["player", "playback", "viewer", "preview", "play video"],
    description: "Plays a video edit, with play, pause and scrubbing",
    category: "OUTPUT",
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
    },
    // NOT isPassThrough: that flag's contract is about returning upstream GPU
    // handles (refcount invariant). The composition this node forwards is
    // pure JSON — no handles, nothing to retain.
    width: 320,
    height: 180,
    minWidth: 160,
    minHeight: 90,
    paramsVersion: 1,

    ports: {
        inputs: [
            { id: "in-video", name: "Video", type: "video" },
        ],
        outputs: [
            { id: "out-video", name: "Video", type: "video" },
        ],
    },

    // Fully custom body (VideoMonitorNode.tsx).
    parameters: {},

    getDefaultParams(): VideoMonitorParams {
        return { loop: false, volume: 1, muted: false }
    },

    async execute(
        _params: VideoMonitorParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const upstream = context.getInput("in-video")
        if (upstream && upstream.type === "video") {
            return [{ portId: "out-video", output: upstream }]
        }
        return [{ portId: "out-video", output: { type: "empty" } }]
    },
}
