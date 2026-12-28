// Timelapse node layout (#458 polish) — pins the body geometry at the
// DEFINITION size so the "empty strip under Render" / "button flush to the
// bottom edge" regressions can't recur: the Render button must sit fully
// inside the body with the stack's 14px bottom padding (± a couple px)
// under it, and the preview must be the full content width (no dead space
// re-absorbed by the size formula).

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, getRect } from "./framework"
import { VideoTimelapseNode } from "../src/node-graph/video/VideoTimelapseNode"
import { VideoRenderNode } from "../src/node-graph/video/VideoRenderNode"
import { videoTimelapseNode, videoRenderNode } from "../src/nodes"
import type { GraphNode } from "../src/node-graph/types"

function timelapseNode(): GraphNode {
    return {
        id: "tl1", type: "videoTimelapse", x: 40, y: 40,
        width: videoTimelapseNode.width, height: videoTimelapseNode.height,
        label: "Timelapse",
        inputs: [{ id: "tl1-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "tl1-out-video", name: "Video", type: "video" }],
        params: videoTimelapseNode.getDefaultParams?.() as unknown as Record<string, unknown>,
    } as unknown as GraphNode
}

describe("VideoTimelapseNode layout (#458)", () => {
    test("Render button sits inside the body with the stack's bottom padding under it", () => {
        mountWithProviders(
            <VideoTimelapseNode node={timelapseNode()} getScale={() => 1} isSelected={false}
                chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />,
        )
        flushAll()
        const body = getRect("node-tl1")
        const button = getRect("timelapse-render-button-tl1")
        const preview = getRect("timelapse-empty-tl1")

        // Button fully inside the body.
        expect(button.y + button.height <= body.y + body.height).toBe(true)
        // The 14px bottom padding survives under the button (tolerance for
        // border/rounding): neither flush (<10) nor a dead strip (>20).
        const gap = (body.y + body.height) - (button.y + button.height)
        expect(gap >= 10).toBe(true)
        expect(gap <= 20).toBe(true)
        // Preview fills the content width (12px side padding each side).
        expect(Math.abs(preview.width - (body.width - 24)) <= 2).toBe(true)
        // Nothing overflows: the controls stack fits above the button.
        expect(preview.y + preview.height <= button.y).toBe(true)
    })

    test("Image to Video keeps the same geometry contract at ITS definition size", () => {
        // Same bug class: the definition height and the component's
        // previewSize subtrahend must agree, or the button goes flush /
        // a dead strip appears.
        const node = {
            id: "vr1", type: "videoRender", x: 40, y: 40,
            width: videoRenderNode.width, height: videoRenderNode.height,
            label: "Render",
            inputs: [{ id: "vr1-in-image", name: "Image", type: "image" }],
            outputs: [{ id: "vr1-out-video", name: "Video", type: "video" }],
            params: videoRenderNode.getDefaultParams?.() as unknown as Record<string, unknown>,
        } as unknown as GraphNode
        mountWithProviders(
            <VideoRenderNode node={node} getScale={() => 1} isSelected={false}
                chrome={{ onSelect: () => {}, onMove: () => {} }} onButtonPress={() => {}} onParamChange={() => {}} />,
        )
        flushAll()
        const body = getRect("node-vr1")
        const button = getRect("video-render-button-vr1")
        const preview = getRect("video-render-empty-vr1")
        const gap = (body.y + body.height) - (button.y + button.height)
        expect(gap >= 10).toBe(true)
        expect(gap <= 20).toBe(true)
        expect(Math.abs(preview.width - (body.width - 24)) <= 2).toBe(true)
        expect(preview.y + preview.height <= button.y).toBe(true)
    })
})
