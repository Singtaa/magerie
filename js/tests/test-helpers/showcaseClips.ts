// fixtures/steam-showcase.mage keeps the capture clips' paths
// (~/Movies/Magerie Steam), which only the capture Mac has. Under test its
// Video Proxy nodes read a repo clip instead, so a test decodes the same on
// every machine and reads nothing outside the repo (#897: on Windows the
// missing clips settled "not yet" and their retry waits outlived the test).

import { repoPath } from "../framework"
import type { Graph } from "../../src/node-graph"

/** 10 s of 640x368 video with audio: longer than the 8 s each proxy says and
 *  than the Timeline's two 5 s cuts. */
export const SHOWCASE_TEST_CLIP = "js/tests/fixtures/video/dxva-audio-640x368.mp4"

/** The graph with every Video Proxy reading SHOWCASE_TEST_CLIP. */
export function withRepoClips(graph: Graph): Graph {
    const clip = repoPath(SHOWCASE_TEST_CLIP)
    return {
        ...graph,
        nodes: graph.nodes.map(n => n.type === "videoProxy"
            ? { ...n, params: { ...(n.params ?? {}), sourcePath: clip } }
            : n),
    }
}
