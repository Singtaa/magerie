// The dope sheet's GROUP rows carry the group's own channels (#993): a group
// row expands to Position, Scale, Rotation and Opacity read from the group's
// own track, above its members' rows, and its keys select, ease and toggle as
// a member's do. The disk path: the group's Rotation key at the end, click
// it, Linear.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, click, elementExists, expectElement, getElement, getRect, getText } from "./framework"
import { carbonTheme } from "../src/theme"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extraParams },
    }
}

function rect(id: string, x: number, y: number, frameId: string, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + 60, y), a(x + 60, y + 60), a(x, y + 60)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId, parentId,
    }
}

function lastKeyframes(log: NodeGraphAction[]): FrameKeyframes | undefined {
    for (let i = log.length - 1; i >= 0; i--) {
        const a = log[i]
        if (a.type === "paramChange" && a.paramKey === "keyframes") return a.value as FrameKeyframes
    }
    return undefined
}

/** g1 turns a full turn over 1 s; its member a has a key of its own. */
const KEYS: FrameKeyframes = {
    playhead: 0,
    tracks: {
        g1: { pivot: { x: 100, y: 80 }, rotation: [{ t: 0, v: 0 }, { t: 1, v: 2 * Math.PI }] },
        a: { opacity: [{ t: 0.5, v: 0.5 }] },
    },
}

function mount(log: NodeGraphAction[], keys: FrameKeyframes = KEYS) {
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 400, 300, { animationMode: "keyframes", keyframes: keys })],
        connections: [],
        annotations: {
            strokes: [],
            paths: [rect("a", 150, 150, "vf1", "g1"), rect("b", 230, 150, "vf1", "g1")],
            groups: [{ id: "g1", frameId: "vf1", order: 0, name: "Disk" }],
        },
    }
    magerie.setWindowSize(1100, 900)
    mountTestHarness(
        <NodeGraphTestWrapper initialGraph={graph} onAction={(a: NodeGraphAction) => log.push(a)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />,
    )
    flushAll()
    expect(selectNode("vf1")).toBe(true)
    flushAll()
    click("vector-frame-tab-states-vf1")
    flushAll()
    expectElement("frame-kf-row-g1-vf1").toBeVisible()
}

function tapKey(testID: string) {
    const k = getElement(testID)!.getScreenRect()
    magerie.injectPointerEvent("down", k.x + k.width / 2, k.y + k.height / 2)
    magerie.injectPointerEvent("up", k.x + k.width / 2, k.y + k.height / 2)
    flushAll()
}

describe("dope sheet group channels (#993)", () => {
    test("a group row expands to its own transform channels, above its members", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        expect(elementExists("frame-kf-row-g1-rotation-vf1")).toBe(false)
        click("frame-kf-expand-g1-vf1")
        flushAll()
        for (const ch of ["translate", "scale", "rotation", "opacity"]) expectElement(`frame-kf-row-g1-${ch}-vf1`).toBeVisible()
        // Paint, trim and shape are a path's, not a group's.
        expect(elementExists("frame-kf-row-g1-fill-vf1")).toBe(false)
        expect(elementExists("frame-kf-row-g1-trim-vf1")).toBe(false)
        // The group's own channels sit between its row and its first member.
        const g = getElement("frame-kf-row-g1-rotation-vf1")!.getScreenRect()
        const a = getElement("frame-kf-row-a-vf1")!.getScreenRect()
        expect(g.y).toBeLessThan(a.y)
        // Its own keys, from its own track.
        expectElement("frame-kf-key-g1-rotation-0-vf1").toBeVisible()
        expectElement("frame-kf-key-g1-rotation-1000-vf1").toBeVisible()
        expectElement("frame-kf-label-g1-rotation-vf1").toMeetWCAG("AA")
    })

    test("the disk path: click the group's Rotation key, Linear writes its segment ease", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        click("frame-kf-expand-g1-vf1")
        flushAll()
        tapKey("frame-kf-key-g1-rotation-0-vf1")
        expectElement("frame-kf-ease-vf1").toHaveNonZeroSize()
        click("frame-kf-ease-linear-vf1")
        flushAll()
        const kf = lastKeyframes(log)!
        expect(kf.tracks.g1.rotation![0].ease).toEqual({ kind: "linear" })
        // The member's own keys are untouched.
        expect(kf.tracks.a).toEqual(KEYS.tracks.a)
    })

    test("the group channel's diamond keys the group at the playhead", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        click("frame-kf-expand-g1-vf1")
        flushAll()
        click("frame-kf-label-g1-opacity-vf1")
        flushAll()
        const kf = lastKeyframes(log)!
        expect(kf.tracks.g1.opacity!.map(k => k.t)).toEqual([0])
        expect(kf.tracks.g1.rotation).toEqual(KEYS.tracks.g1.rotation)
    })

    // A group can be selected on the Animate panel: its row picks the group as
    // its Contents row does (the same selectFrameGroup), and Key all keys its
    // own channels.
    test("a group's row selects the group: its box shows, its row is highlighted, Contents shows its fields", () => {
        const log: NodeGraphAction[] = []
        mount(log)
        // Liveness: nothing picked yet.
        expect(elementExists("lasso-transform-bbox")).toBe(false)
        expectElement("frame-kf-row-g1-vf1").toHaveStyle({ backgroundColor: "#00000000" })
        click("frame-kf-label-g1-vf1")
        flushAll()
        expect(elementExists("lasso-transform-bbox")).toBe(true)
        expectElement("frame-kf-row-g1-vf1").toHaveStyle({ backgroundColor: carbonTheme.colors.surfaceHover })
        // On screen: the label's empty right end shows the highlight.
        const label = getRect("frame-kf-label-g1-vf1")
        magerie.forceRender()
        const px = magerie.readPixel(Math.round(label.x + label.width - 3), Math.round(label.y + 3))!
        const hex = carbonTheme.colors.surfaceHover
        expect(`${px.r},${px.g},${px.b}`).toBe(`${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)}`)
        // A member's row takes the highlight back.
        click("frame-kf-label-a-vf1")
        flushAll()
        expectElement("frame-kf-row-g1-vf1").toHaveStyle({ backgroundColor: "#00000000" })
        expectElement("frame-kf-row-a-vf1").toHaveStyle({ backgroundColor: carbonTheme.colors.surfaceHover })
        // The group again, then Contents: the group's own fields.
        click("frame-kf-label-g1-vf1")
        flushAll()
        click("vector-frame-tab-hierarchy-vf1")
        flushAll()
        expectElement("frame-group-fields-vf1").toBeVisible()
        expect(elementExists("frame-member-fields-vf1")).toBe(false)
    })

    // "Group at 0.00s" on a picked group says nothing: the timeline shows the
    // playhead.
    test("a picked group's header in the inspector says Group, with no playhead time", () => {
        const log: NodeGraphAction[] = []
        mount(log, { ...KEYS, playhead: 0.5 })
        click("frame-kf-label-g1-vf1")
        flushAll()
        // Liveness: the group's own fields are up.
        expectElement("frame-group-fields-vf1").toBeVisible()
        expect(getText("frame-group-header-vf1")).toBe("Group")
    })

    test("held out: a picked member's header is its name alone, with no playhead time", () => {
        const log: NodeGraphAction[] = []
        mount(log, { ...KEYS, playhead: 0.5 })
        click("frame-kf-label-a-vf1")
        flushAll()
        const header = getText("frame-member-presentation-label-vf1")
        // Liveness: the header is there and names the member.
        expect(header.length).toBeGreaterThan(0)
        expect(header.includes("0.50s")).toBe(false)
        expect(header).toBe(header.trim())
    })

    test("Key all on a selected group keys its own channels at the playhead", () => {
        const log: NodeGraphAction[] = []
        mount(log, { ...KEYS, playhead: 0.5 })
        click("frame-kf-label-g1-vf1")
        flushAll()
        expectElement("frame-kf-keyall-vf1").toBeVisible()
        click("frame-kf-keyall-vf1")
        flushAll()
        const kf = lastKeyframes(log)!
        expect(kf.tracks.g1.rotation!.map(k => k.t)).toEqual([0, 0.5, 1])
        // The member's track is its own.
        expect(kf.tracks.a).toEqual(KEYS.tracks.a)
    })
})
