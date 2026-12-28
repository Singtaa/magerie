// The root graph shadow's content is process-global test state, and the
// runner empties it before every top-level suite (the "native graph shadow"
// suite global). The handle itself stays: releasing it hung a serial run.
//
// A board owned by useGraphActions or a pipeline engine pushes its graph
// there, and nothing took it back. A later board with no graph owner checked
// its wires against the leftover: layers-painting's engine left {noise1,
// img1}, and mcp-ui-agent-gesture's port drag from img1 found no img2 to land
// on (hero E7), in a full run once a new test file put the two in one shard.

import { describeIf, test, expect, skip, notInRun } from "./framework"
import { createGraphNode } from "../src/node-graph"
import { getRootGraphHandle, syncGraphToNativeShadow } from "../src/graph-model"

const LEFTOVER = "suite-globals-root-graph-leftover"

/** Set by the suite that leaves it behind, when it ran in this process (a
 *  sharded run may put the two suites in different shards). */
let leftBehind = false

describeIf(getRootGraphHandle() !== null, "root graph shadow: a suite that leaves its graph there", () => {
    test("a pushed graph is what the shadow holds", () => {
        const node = createGraphNode({ type: "noise", id: LEFTOVER, x: 0, y: 0 })
        expect(syncGraphToNativeShadow({ nodes: [node], connections: [] })).toBe(true)
        expect(getRootGraphHandle()!.hasNode(LEFTOVER)).toBe(true)
        leftBehind = true
    })
})

describeIf(getRootGraphHandle() !== null, "root graph shadow: the next suite starts with it empty", () => {
    test("the runner emptied it", () => {
        if (!leftBehind) return skip(notInRun("the suite that leaves it"))
        expect(getRootGraphHandle()!.hasNode(LEFTOVER)).toBe(false)
        expect(getRootGraphHandle()!.snapshotNodes()).toHaveLength(0)
    })
})
