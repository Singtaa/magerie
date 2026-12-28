// Port colours (#1060). Image and video share the image family's blue, so a
// filter fed a video keeps the colour its ports had unfed, and its dots and
// names agree. The image array (a Flipbook's Frames) is a family of its
// own, violet. Since blue says image or video, a preview that plays a video
// shows its length, as a clip does ("0:02").

import React from "react"
import { View } from "magerie-react"
import { describe, test, expect, expectElement, mountTestHarness, flushAll, advanceFrames, elementExists, getText, getTextReadability, pixelAt, skip, missing } from "./framework"
import { NodeGraphWithProviders, getPortCenter } from "./node-graph-utils"
import { redVideo } from "./test-helpers"
import { createGraphNode, NodePreview } from "../src/node-graph"
import { PORT_TYPE_VISUALS, portTypeColor, type Graph } from "../src/graph-model"
import { PlaybackStore, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { makeSingleClipDescriptor } from "../src/video"
import { carbonTheme, getAvailableThemes, getTheme } from "../src/theme"

const ng = carbonTheme.nodeGraph
const dot = (type: string) => portTypeColor(ng.portFamilyColors, type)!
const label = (type: string) => portTypeColor(ng.portFamilyLabelColors, type)!

/** The rgb at a port's centre, as "r,g,b" (the dot's fill). */
function dotAt(nodeId: string, portId: string): string {
    const c = getPortCenter(nodeId, portId)!
    const p = pixelAt(Math.round(c.x), Math.round(c.y))
    return `${p.r},${p.g},${p.b}`
}

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(",")

/** Image to Video feeds an Invert; a Flipbook's Frames feed another (a
 *  Flipbook hides an unwired port's dot until hover). */
function board(): Graph {
    return {
        nodes: [
            createGraphNode({ type: "videoRender", id: "src", x: 40, y: 60 }),
            createGraphNode({ type: "invert", id: "i1", x: 340, y: 60 }),
            createGraphNode({ type: "flipbook", id: "fb1", x: 40, y: 420 }),
            createGraphNode({ type: "flipbook", id: "fb2", x: 500, y: 420 }),
        ],
        connections: [
            { id: "c1", fromNodeId: "src", fromPortId: "src-out-video", toNodeId: "i1", toPortId: "i1-in-image" },
            { id: "c2", fromNodeId: "fb1", fromPortId: "fb1-out-frames", toNodeId: "fb2", toPortId: "fb2-in-frames" },
        ],
    }
}

describe("port colours: image and video share blue, Frames are violet", () => {
    test("the model puts video in the image family and the image array in its own", () => {
        expect(PORT_TYPE_VISUALS.video.family).toBe(PORT_TYPE_VISUALS.image.family)
        expect(PORT_TYPE_VISUALS.imageArray.family !== PORT_TYPE_VISUALS.image.family, "the image array has its own family").toBe(true)
        expect(dot("video")).toBe("#60a5fa")
        expect(dot("image")).toBe("#60a5fa")
        expect(dot("imageArray")).toBe("#a78bfa")
        expect(label("video")).toBe(label("image"))
        // No theme keeps a colour for a family the model does not name.
        const families = new Set<string>(Object.values(PORT_TYPE_VISUALS).map(v => v.family))
        for (const theme of getAvailableThemes().map(t => getTheme(t.id))) {
            for (const f of Object.keys(theme.nodeGraph.portFamilyColors)) {
                expect(`${theme.id} ${f}: ${families.has(f)}`).toBe(`${theme.id} ${f}: true`)
            }
        }
    })

    test("a filter fed a video keeps its blue dots, and its names match them", () => {
        magerie.setWindowSize(1000, 800)
        mountTestHarness(
            <View style={{ width: 1000, height: 800 }}>
                <NodeGraphWithProviders initialGraph={board()} />
            </View>,
        )
        flushAll()
        advanceFrames(2)
        // Liveness: both wires are drawn.
        expect(elementExists("connection-c1")).toBe(true)
        expect(elementExists("connection-c2")).toBe(true)
        expect(dotAt("src", "src-out-video"), "Image to Video's out").toBe(rgb("#60a5fa"))
        expect(dotAt("i1", "i1-in-image"), "the fed Invert's in").toBe(rgb("#60a5fa"))
        expect(dotAt("i1", "i1-out-image"), "the fed Invert's out").toBe(rgb("#60a5fa"))
        for (const id of ["port-label-i1-in-image", "port-label-i1-out-image"]) {
            const { r, g, b } = getTextReadability(id).textColor
            expect(`${id} ${r},${g},${b}`).toBe(`${id} ${rgb(label("image"))}`)
            expectElement(id).toMeetWCAG("AA")
        }
        expect(dotAt("fb1", "fb1-out-frames"), "the Flipbook's Frames").toBe(rgb("#a78bfa"))
    })
})

describe("a preview that plays a video shows its length", () => {
    async function seededStore(nodeId: string, duration: number): Promise<PlaybackStore> {
        const path = await redVideo()
        const desc = makeSingleClipDescriptor({ path, guid: "g-length" },
            { duration, fps: 8, width: 64, height: 48, rotation: 0, hasAudio: false, codec: "avc1" })
        const store = new PlaybackStore()
        store.update({ ...createEmptyPlaybackSnapshot(), nodeVideoOutputs: new Map([[nodeId, JSON.stringify(desc)]]) })
        return store
    }

    test("a fed preview reads 0:02 for a two-second video, inside the preview, readable", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        const store = await seededStore("i1", 2)
        mountTestHarness(
            <View testID="preview-host" style={{ width: 300, height: 300 }}>
                <NodePreview nodeId="i1" playbackStore={store} size={200} videoFed />
            </View>,
        )
        flushAll()
        advanceFrames(2)
        expectElement("node-preview-length-i1").toBeVisible()
        expect(getText("node-preview-length-i1-label")).toBe("0:02")
        expectElement("node-preview-length-i1").toBeInsideOf("node-preview-i1")
        expectElement("node-preview-length-i1-label").toMeetWCAG("AA")
    })

    test("a preview that is not fed shows no length", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        const store = await seededStore("i1", 2)
        mountTestHarness(
            <View style={{ width: 300, height: 300 }}>
                <NodePreview nodeId="i1" playbackStore={store} size={200} />
            </View>,
        )
        flushAll()
        advanceFrames(2)
        // Liveness: the preview itself is up.
        expectElement("node-preview-i1").toBeVisible()
        expect(elementExists("node-preview-length-i1")).toBe(false)
    })

    test("on the board, the fed Invert's preview shows the length of what it plays", async () => {
        if (!magerie.video.isAvailable() || !magerie.video.capabilities().export) return skip(missing("video"))
        const store = await seededStore("i1", 2)
        magerie.setWindowSize(1000, 800)
        mountTestHarness(
            <View style={{ width: 1000, height: 800 }}>
                <NodeGraphWithProviders initialGraph={board()} playbackStore={store} />
            </View>,
        )
        flushAll()
        advanceFrames(2)
        expectElement("node-preview-i1").toBeVisible()
        expect(getText("node-preview-length-i1-label")).toBe("0:02")
        expectElement("node-preview-length-i1").toBeInsideOf("node-i1")
    })
})
