// Node resource release on delete (audit #416).
//
// Follow-up to the #412 flake (native canvases leaked in the TEST framework).
// The production question: does DELETING a node release its native resources?
// These probes drive the REAL deletion path (Delete key -> deleteSelectedNodes
// -> performDeleteNodes -> setNodes -> React unmount -> component cleanup) and
// assert the native count returns to baseline.
//
// Findings (see the audit summary): the deletion path is correct/bounded for
// every resource class -
//   - Image-node native canvas: PARKED in a bounded zombie pool on delete (so
//     delete->undo restores the painted pixels) and LRU-evicted past the cap.
//     Pinned by use-painting-native-zombie.test.tsx.
//   - Video Monitor session + transport registration: released on the
//     component's unmount cleanup (this file pins it).
//   - Video Proxy poster texture: released on unmount (VideoProxyNode cleanup).
//   - audioSource extracted temp file: session-scoped cache keyed by ref, so
//     bounded by the number of distinct sources (no per-delete growth).

import React from "react"
import { skip, describe, test, expect, mountTestHarness, settle, missing } from "./framework"
import { NodeGraphWithProviders, selectNode, deleteSelected } from "./node-graph-utils"
import { PlaybackStore } from "../src/pipeline"
import type { Graph } from "../src/node-graph/types"

function monitorGraph(): Graph {
    return {
        nodes: [{
            id: "vm1", type: "videoMonitor", x: 200, y: 200, width: 320, height: 180, label: "Monitor",
            inputs: [{ id: "vm1-in-video", name: "Video", type: "video" as const }],
            outputs: [{ id: "vm1-out-video", name: "Video", type: "video" as const }],
            params: { loop: false },
        }],
        connections: [],
    }
}

describe("node resource release on delete (#416)", () => {
    test("deleting a Video Monitor unregisters its transport (native session destroyed on unmount)", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))  // the transport registers only with a live engine
        const store = new PlaybackStore()
        mountTestHarness(<NodeGraphWithProviders initialGraph={monitorGraph()} playbackStore={store} />)
        // The monitor registered a transport on mount.
        await settle("store.videoTransportCount() === 1", () => store.videoTransportCount() === 1, { budgetMs: 3000 })
        // Delete it through the real Delete-key path.
        expect(selectNode("vm1")).toBe(true)
        deleteSelected()
        // The unmount cleanup unregisters the transport AND destroySession()s the
        // native playback session (VideoMonitorNode's returned useEffect cleanups),
        // so the count returns to baseline. No leak.
        await settle("store.videoTransportCount() === 0", () => store.videoTransportCount() === 0, { budgetMs: 3000 })
    })

    test("deleting one Monitor releases ONLY its transport; siblings survive", async () => {
        if (!magerie.video.isAvailable()) return skip(missing("video"))
        const store = new PlaybackStore()
        const two: Graph = {
            nodes: [
                { ...monitorGraph().nodes[0], id: "vmA", x: 100 },
                { ...monitorGraph().nodes[0], id: "vmB", x: 500,
                  inputs: [{ id: "vmB-in-video", name: "Video", type: "video" as const }],
                  outputs: [{ id: "vmB-out-video", name: "Video", type: "video" as const }] },
            ],
            connections: [],
        }
        mountTestHarness(<NodeGraphWithProviders initialGraph={two} playbackStore={store} />)
        await settle("store.videoTransportCount() === 2", () => store.videoTransportCount() === 2, { budgetMs: 3000 })
        // Delete only vmA; vmB's transport must survive (scoped release, not a sweep).
        expect(selectNode("vmA")).toBe(true)
        deleteSelected()
        await settle("store.videoTransportCount() === 1", () => store.videoTransportCount() === 1, { budgetMs: 3000 })
    })
})
