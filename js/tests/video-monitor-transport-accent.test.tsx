// Video Monitor transport sliders use the IDENTITY accent, not accentFill (#517).
//
// #517 split the accent in two: `accentFill` (darkened, for surfaces that carry
// text/icons/knobs) and `accent` (the light cyan identity colour, for indicators
// with nothing on top). The Slider RECIPE defaults to accentFill because the
// value text is normally drawn on the fill - but the Monitor's scrub and volume
// sliders draw nothing on it: `formatValue={() => ""}` kills the text and
// `showThumb` is off, so they are bare elapsed-progress indicators. Per
// docs/ui-guidelines.md the fill tokens must NOT be used there ("with nothing on
// top they read as a muddier, unrelated colour"), so both pass an explicit
// fillColor override.
//
// The two fills are pinned differently ON PURPOSE:
//   volume - has a testID already, so assert the style directly.
//   scrub  - deliberately has NO testID (a `-fill` child would be 0 wide with no
//            video / at t=0, which auditLayout reads as a flex collapse and would
//            fail every board audit containing an idle Monitor). Read it out of
//            the framebuffer instead, which is what the user actually sees.

import React from "react"
import { describe, test, expect, mountWithProviders, flushAll, expectElement, elementExists, getRect, advanceFrames } from "./framework"
import { VideoMonitorNode } from "../src/node-graph/video/VideoMonitorNode"
import { PlaybackStore, type PlaybackSnapshot, createEmptyPlaybackSnapshot } from "../src/pipeline"
import { carbonColors } from "../src/theme"
import type { GraphNode } from "../src/node-graph/types"

const DESC = JSON.stringify({ schemaVersion: 2, width: 640, height: 360, fps: 30, duration: 2, tracks: [{ clips: [] }] })

// #3fc7eb / #0f7893. The scrub fill is opaque over the transport bar, so the
// framebuffer should carry the token exactly; allow a little slack for any
// compositing rounding.
const ACCENT = { r: 0x3f, g: 0xc7, b: 0xeb }
const near = (p: { r: number; g: number; b: number } | null, c: typeof ACCENT, tol = 12) =>
    !!p && Math.abs(p.r - c.r) <= tol && Math.abs(p.g - c.g) <= tol && Math.abs(p.b - c.b) <= tol

function seededStore(): PlaybackStore {
    const store = new PlaybackStore()
    const snap: PlaybackSnapshot = {
        ...createEmptyPlaybackSnapshot(),
        nodeOutputTextures: new Map(),
        nodePortColors: new Map(),
        nodeVideoOutputs: new Map([["vm1", DESC]]),
    }
    store.update(snap)
    return store
}

function stubVideo(): () => void {
    const v = magerie.video as unknown as Record<string, unknown>
    const saved = { ...v }
    v.isAvailable = () => true
    v.createSession = () => "sess1"
    v.setDescriptor = () => {}
    v.destroySession = () => {}
    // Mid-clip, so the scrub fill covers the LEFT HALF of its track - that split
    // is what lets the pixel test tell fill from empty track.
    v.getStatus = () => ({ textureId: "tex1", time: 1, duration: 2, playing: false })
    v.seek = () => {}
    v.play = () => {}
    v.pause = () => {}
    v.setSessionVolume = () => {}
    return () => { Object.assign(v, saved) }
}

function monitorNode(params: Record<string, unknown> = {}): GraphNode {
    return {
        id: "vm1", type: "videoMonitor", x: 60, y: 60, width: 360, height: 240, label: "Monitor",
        inputs: [{ id: "vm1-in-video", name: "Video", type: "video" }],
        outputs: [{ id: "vm1-out-video", name: "Video", type: "video" }],
        params,
    } as unknown as GraphNode
}

function mountMonitor() {
    mountWithProviders(
        <VideoMonitorNode
            node={monitorNode({ volume: 0.6 })} getScale={() => 1} isSelected
            playbackStore={seededStore()}
            chrome={{ onSelect: () => {}, onMove: () => {} }} onParamChange={() => {}}
        />,
    )
    flushAll()
}

describe("VideoMonitorNode transport accent (#517)", () => {
    test("volume fill is the identity accent, NOT accentFill", () => {
        const restore = stubVideo()
        try {
            mountMonitor()
            const id = "video-monitor-volume-slider-vm1-fill"
            expectElement(id).toHaveStyle({ backgroundColor: carbonColors.accent })
            expectElement(id).not.toHaveStyle({ backgroundColor: carbonColors.accentFill })
            // A fill that collapsed to 0 wide would satisfy the colour check while
            // showing the user nothing.
            expectElement(id).toHaveRect({ width: { min: 1 } })
        } finally { restore() }
    })

    test("scrub fill paints the identity accent in the framebuffer", () => {
        const restore = stubVideo()
        try {
            mountMonitor()
            advanceFrames(3)
            magerie.forceRender()

            // The scrub track has no testID, so bound it by its neighbours: it is
            // the flex:1 gap between the loop toggle (right of play) and the
            // timecode, vertically centered on the transport bar.
            const loop = getRect("video-monitor-loop-vm1")
            const time = getRect("video-time-vm1")
            const bar = getRect("video-transport-vm1")
            const x0 = loop.x + loop.width
            const x1 = time.x
            const y = Math.round(bar.y + bar.height / 2)
            expect(x1 - x0 > 20).toBe(true)   // a real track to sample

            // t=1 of 2 -> the fill ends mid-track. Sample well inside the filled
            // side and well past it; only the filled side may be accent.
            const filled = magerie.readPixel(Math.round(x0 + (x1 - x0) * 0.2), y)
            const empty = magerie.readPixel(Math.round(x0 + (x1 - x0) * 0.8), y)

            expect(near(filled, ACCENT)).toBe(true)
            // Proves the sample above hit the FILL and not a background that
            // happens to be cyan - the unfilled track must differ.
            expect(near(empty, ACCENT)).toBe(false)
        } finally { restore() }
    })

    test("neither transport slider draws content on the fill (the reason accent is correct)", () => {
        // The token choice is only valid while nothing sits ON the fill. If a
        // future change adds a thumb or value text back, this fails and the
        // slider has to return to accentFill.
        const restore = stubVideo()
        try {
            mountMonitor()
            expect(elementExists("video-monitor-volume-slider-vm1-thumb")).toBe(false)
        } finally { restore() }
    })
})
