// Timeline transitions v1 (#446) - the DATA layer.
//
// Junction dissolve as clip metadata: setClipTransitionOut requires a flush
// same-lane next clip and clamps to the outgoing tail handle; every edit op
// flows through normalizeTransitions at the commit funnel, which prunes a
// dissolve whose junction broke and re-clamps when the handle math tightened.
// Split/merge follow the fades "edges" rule: the dissolve rides the ORIGINAL
// out edge. Also pins the withTrackClips lane-flags fix (clip edits used to
// drop the lane's muted/solo/enabled).

import React from "react"
import { skip, describe, test, expect, mountTestHarness, click, rightClick, getRect, elementExists, pointerSequence, pollBudget, getText, settle, wallSleep, missing } from "./framework"
import { writeTestVideo, solidFrame } from "./test-helpers"
import { ContextMenuProvider } from "../src/components"
import { computeJunctions } from "../src/node-graph/video/timelineChrome"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

import {
    setClipTransitionOut, normalizeTransitions, maxTransitionDuration, adjacentNextClip,
    moveClip, deleteClip, splitClipAt, mergeClips, setClipSpeed, trimClipEnd, trimClipStart,
    findClip,
    isValidTransitionSubgraph, transitionGraphInterface,
} from "../src/video"
import { isValidFilterSubgraph } from "../src/nodes"
import type { TimelineClip, TimelineTrack } from "../src/video"
import { isWindowsPlatform } from "../src/utils"

// Source gA is 10 s long; gB 4 s. tclip defaults: speed 1, sourceIn 0.
const SRC_DUR: Record<string, number> = { gA: 10, gB: 4 }
const srcDur = (guid: string) => SRC_DUR[guid]

function tclip(id: string, start: number, dur: number, extra?: Partial<TimelineClip>): TimelineClip {
    return { id, sourceGuid: "gA", timelineStart: start, duration: dur, sourceIn: 0, speed: 1, ...extra }
}

/** One lane: c1 [0,3) using source 0..3 (7 s of tail handle), c2 flush at 3. */
function pair(): TimelineTrack[] {
    return [{ clips: [tclip("c1", 0, 3), tclip("c2", 3, 2, { sourceIn: 1 })] }]
}

const transOf = (tracks: TimelineTrack[], id: string) => findClip(tracks, id)?.clip.transitionOut

describe("Transitions (#446): set/clear + clamping", () => {
    test("set on a flush junction stores a clamped dissolve", () => {
        const out = setClipTransitionOut(pair(), "c1", 1.0, srcDur)
        expect(out).not.toBe(null)
        expect(transOf(out!, "c1")).toEqual({ type: "dissolve", durationSec: 1.0 })
    })

    test("duration clamps to the OUTGOING tail handle (speed-aware)", () => {
        // c1 consumes source 0..3 of a 10 s source -> 7 s tail handle at 1x; ask for 60.
        let out = setClipTransitionOut(pair(), "c1", 60, srcDur)
        expect(transOf(out!, "c1")!.durationSec).toBe(2)   // min(handle 7, c1 dur 3, c2 dur 2)
        // At 2x speed the same source span is consumed twice as fast:
        // c1 [0,3) at speed 2 consumes source 0..6 -> tail (10-6)/2 = 2 s.
        const fast: TimelineTrack[] = [{ clips: [tclip("c1", 0, 3, { speed: 2 }), tclip("c2", 3, 5)] }]
        out = setClipTransitionOut(fast, "c1", 60, srcDur)
        expect(transOf(out!, "c1")!.durationSec).toBe(2)
    })

    test("unknown source duration = permissive (bounded by clip durations only)", () => {
        const out = setClipTransitionOut(pair(), "c1", 60, () => undefined)
        expect(transOf(out!, "c1")!.durationSec).toBe(2)
        expect(maxTransitionDuration(tclip("x", 0, 3), tclip("y", 3, 9))).toBe(3)
    })

    test("rejected: no flush neighbor, audio participant, zero handle, unknown clip", () => {
        // Gap after c1.
        expect(setClipTransitionOut([{ clips: [tclip("c1", 0, 3), tclip("c2", 4, 2)] }], "c1", 1, srcDur)).toBe(null)
        // Audio outgoing / audio incoming.
        expect(setClipTransitionOut([{ clips: [tclip("c1", 0, 3, { kind: "audio" }), tclip("c2", 3, 2)] }], "c1", 1, srcDur)).toBe(null)
        expect(setClipTransitionOut([{ clips: [tclip("c1", 0, 3), tclip("c2", 3, 2, { kind: "audio" })] }], "c1", 1, srcDur)).toBe(null)
        // Outgoing consumed its whole source (gB is 4 s; clip uses 0..4): zero handle.
        const spent: TimelineTrack[] = [{ clips: [tclip("c1", 0, 4, { sourceGuid: "gB" }), tclip("c2", 4, 2)] }]
        expect(setClipTransitionOut(spent, "c1", 1, srcDur)).toBe(null)
        expect(setClipTransitionOut(pair(), "nope", 1, srcDur)).toBe(null)
    })

    test("clear removes the field; clearing a bare clip is a no-op null", () => {
        const withT = setClipTransitionOut(pair(), "c1", 1, srcDur)!
        const cleared = setClipTransitionOut(withT, "c1", null, srcDur)!
        expect(transOf(cleared, "c1")).toBe(undefined)
        expect(setClipTransitionOut(pair(), "c1", null, srcDur)).toBe(null)
    })

    test("adjacentNextClip picks the flush clip, not a later one", () => {
        const track: TimelineTrack = { clips: [tclip("c1", 0, 3), tclip("c2", 3, 2), tclip("c3", 6, 1)] }
        expect(adjacentNextClip(track, track.clips[0])?.id).toBe("c2")
        expect(adjacentNextClip(track, track.clips[1])).toBe(null)   // gap before c3
    })
})

describe("Transitions (#446): normalize across edits", () => {
    const withT = () => setClipTransitionOut(pair(), "c1", 1.5, srcDur)!

    test("no-op returns the SAME reference", () => {
        const t = withT()
        expect(normalizeTransitions(t, srcDur)).toBe(t)
    })

    test("moving the incoming clip away drops the dissolve", () => {
        const moved = moveClip(withT(), "c2", 5, 0)!
        expect(transOf(normalizeTransitions(moved, srcDur), "c1")).toBe(undefined)
    })

    test("deleting the incoming clip drops the dissolve", () => {
        const del = deleteClip(withT(), "c2")!
        expect(transOf(normalizeTransitions(del, srcDur), "c1")).toBe(undefined)
    })

    test("trimming the outgoing end off the junction drops the dissolve", () => {
        const trimmed = trimClipEnd(withT(), "c1", 2.5)!   // end pulls to 2.5, c2 starts at 3
        expect(transOf(normalizeTransitions(trimmed, srcDur), "c1")).toBe(undefined)
    })

    test("a start-trim that shrinks the outgoing clip re-clamps; a speed change breaks the junction", () => {
        // trimClipStart keeps the clip END fixed: the junction holds, but the
        // outgoing duration drops 3 -> 1 below the 1.5 s dissolve -> re-clamp.
        const trimmed = trimClipStart(withT(), "c1", 2)!
        expect(transOf(normalizeTransitions(trimmed, srcDur), "c1")!.durationSec).toBe(1)
        // setClipSpeed holds the SOURCE SPAN constant, so the clip's DURATION
        // changes and the junction breaks -> the dissolve is dropped.
        const fast = setClipSpeed(withT(), "c1", 3)!
        expect(transOf(normalizeTransitions(fast, srcDur), "c1")).toBe(undefined)
    })

    test("split: the dissolve rides the ORIGINAL out edge (second half), not the fresh cut", () => {
        const split = splitClipAt(withT(), "c1", 1.5)!
        const norm = normalizeTransitions(split, srcDur)
        expect(transOf(norm, "c1")).toBe(undefined)          // first half keeps the id, loses the dissolve
        const second = norm[0].clips[1]
        expect(second.transitionOut).toEqual({ type: "dissolve", durationSec: 1.5 })
    })

    test("merge: the seam dissolve dies; the right clip's out-edge dissolve survives", () => {
        // c1 -> c2 -> c3 all flush + source-contiguous on gA at 1x.
        const tracks: TimelineTrack[] = [{ clips: [
            tclip("c1", 0, 2),
            tclip("c2", 2, 2, { sourceIn: 2 }),
            tclip("c3", 4, 2, { sourceIn: 4 }),
        ] }]
        let t = setClipTransitionOut(tracks, "c1", 0.5, srcDur)!   // seam dissolve c1->c2
        t = setClipTransitionOut(t, "c2", 0.75, srcDur)!           // out-edge dissolve c2->c3
        const merged = mergeClips(t, "c1", "c2")!
        const norm = normalizeTransitions(merged, srcDur)
        expect(transOf(norm, "c1")).toEqual({ type: "dissolve", durationSec: 0.75 })
    })
})

describe("Lane flags survive clip edits (withTrackClips fix)", () => {
    test("moving a clip on a muted/solo/disabled lane keeps the flags", () => {
        const tracks: TimelineTrack[] = [{ clips: [tclip("c1", 0, 3)], muted: true, solo: true, enabled: false }]
        const moved = moveClip(tracks, "c1", 1, 0)!
        expect(moved[0].muted).toBe(true)
        expect(moved[0].solo).toBe(true)
        expect(moved[0].enabled).toBe(false)
    })
})

// Real-engine e2e: the dissolve lowering as pixels (Mac reference)
// Red clip [0,1) dissolves 0.5 s into blue [1,2). Mid-window the frame must be
// a red/blue MIX with brightness roughly conserved (the incoming ramps in ON
// TOP of a still-opaque outgoing tail) - a dual-fade dip toward black would
// halve the channel sum. Windows-gated until the compositor mirror lands
// (the descriptor field is ignored there today = hard cut).


const EW = 64
const EH = 36
const EFPS = 8

const R_OFF = isWindowsPlatform() ? 0 : 2
const B_OFF = isWindowsPlatform() ? 2 : 0
interface Px { red: number; green: number; blue: number }
function sampleAt(data: Uint8Array, width: number, x: number, y: number): Px {
    const i = (y * width + x) * 4
    return { red: data[i + R_OFF], green: data[i + 1], blue: data[i + B_OFF] }
}

// Budget scales with shard count (#590): under --parallel N this test encodes
// two H.264 files and decodes three sessions while N-1 sibling processes share
// the same GPU and video codec, and a flat 8s becomes a coin flip. The settled
// predicate below is the correctness gate; this is only how long we wait.
async function pollUntil(check: () => boolean, timeoutMs = pollBudget(8000)): Promise<boolean> {
    const start = Date.now()
    while (!check()) {
        if (Date.now() - start > timeoutMs) return false
        await wallSleep(10)
    }
    return true
}

const writeSolid = (path: string, rgb: [number, number, number], seconds: number) =>
    writeTestVideo(path, solidFrame(EW, EH, rgb), { width: EW, height: EH, fps: EFPS, frames: seconds * EFPS })

// `settled` must describe the frame the caller EXPECTS at t. A bare
// "non-black" gate is not enough: right after a seek the session can present
// an intermediate frame (the outgoing clip alone, before the transition
// composite lands), and on a fast idle machine the first poll catches it -
// pure red at the dissolve midpoint. The full-suite load used to hide this
// race. On timeout the last non-black frame is returned so the caller's
// assertions fail with the actual stale content, and the non-black gate
// stays as the liveness check (a session that never decodes returns null).
async function samplePlaybackAt(descJson: string, t: number, settled: (px: Px) => boolean): Promise<Px | null> {
    const sid = magerie.video.createSession(descJson)
    if (!sid) return null
    try {
        magerie.video.seek(sid, t)
        let out: Px | null = null
        await pollUntil(() => {
            const s = magerie.video.getStatus(sid)
            if (!s || !s.textureId) return false
            const rb = magerie.gpu?.readbackTexture(s.textureId)
            if (!rb || rb.width !== EW) return false
            const px = sampleAt(rb.data, rb.width, 16, 18)
            if (px.red + px.green + px.blue < 40) return false   // black init frame
            out = px
            return settled(px)
        })
        return out
    } finally {
        magerie.video.destroySession(sid)
    }
}

describe("Transitions (#446): dissolve lowering e2e (pixels)", () => {
    test("mid-dissolve is a red/blue mix with conserved brightness; edges are pure", async () => {
        if (!magerie.video.isAvailable() || !magerie.gpu) return skip(missing("video", "gpu"))
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-transitions-446")
        magerie.fs.mkdir(dir, true)
        const stamp = String(Date.now())
        // Red runs 2 s so the [0,1) clip has a full second of tail handle.
        const redPath = await writeSolid(magerie.fs.join(dir, `red-${stamp}.mp4`), [200, 0, 0], 2)
        const bluePath = await writeSolid(magerie.fs.join(dir, `blue-${stamp}.mp4`), [0, 0, 200], 1)
        expect(redPath.length > 0 && bluePath.length > 0).toBe(true)
        const desc = JSON.stringify({
            schemaVersion: 2, width: EW, height: EH, fps: EFPS, duration: 2,
            tracks: [{ clips: [
                { sourceRef: { path: redPath, guid: "gR" }, timelineStart: 0, duration: 1, sourceIn: 0, speed: 1,
                  transitionOut: { type: "dissolve", durationSec: 0.5 } },
                { sourceRef: { path: bluePath, guid: "gB" }, timelineStart: 1, duration: 1, sourceIn: 0, speed: 1 },
            ] }],
        })
        try {
            const before = await samplePlaybackAt(desc, 0.5, (px) => px.red > 140 && px.blue < 60)
            expect(before).not.toBe(null)
            expect(before!.red > 140).toBe(true)
            expect(before!.blue < 60).toBe(true)

            // Dissolve midpoint: settled = both sources present.
            const mid = await samplePlaybackAt(desc, 1.25, (px) => px.red > 40 && px.blue > 40)
            expect(mid).not.toBe(null)
            // A true dissolve: both sources present...
            expect(mid!.red > 40 && mid!.red < 170).toBe(true)
            expect(mid!.blue > 40 && mid!.blue < 170).toBe(true)
            // ...and brightness conserved (dual-fade dip would halve the sum).
            expect(mid!.red + mid!.blue > 150).toBe(true)

            const after = await samplePlaybackAt(desc, 1.9, (px) => px.blue > 140 && px.red < 60)
            expect(after).not.toBe(null)
            expect(after!.blue > 140).toBe(true)
            expect(after!.red < 60).toBe(true)
        } finally {
            [redPath, bluePath].forEach(p => { try { magerie.fs.delete(p) } catch { /* temp sweep */ } })
        }
    })
})

// Junction UI (#446 Phase C): diamond -> wedge -> menu -> Inspector


function junctionGraph(): Graph {
    return {
        nodes: [{
            id: "vt1",
            type: "videoTimeline",
            x: 60, y: 60, width: 520, height: 260,
            label: "Video Timeline",
            inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
            outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
            params: {
                width: 1280, height: 720, fps: 30,
                tracks: [{ clips: [
                    { id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 2, sourceIn: 0, speed: 1 },
                    { id: "c2", sourceGuid: "gA", timelineStart: 2, duration: 2, sourceIn: 2, speed: 1 },
                ] }],
            } as unknown as Record<string, unknown>,
        }],
        connections: [],
    }
}

const transitionsDebug = () => getText("timeline-debug-transitions-vt1")

describe("Transitions (#446): junction UI", () => {
    test("diamond adds the default dissolve; wedge menu retimes; Inspector removes", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={junctionGraph()} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-clip-c1').width > 0", () => getRect("timeline-clip-c1").width > 0)
        expect(transitionsDebug()).toBe("none")

        // The bare junction renders its (hover-revealed) diamond; click = add.
        expect(elementExists("timeline-junction-c1")).toBe(true)
        click("timeline-junction-c1")
        expect(transitionsDebug()).toBe("c1:0.5")

        // The wedge replaces the diamond; right-click -> preset retimes.
        expect(elementExists("timeline-junction-c1")).toBe(false)
        expect(elementExists("timeline-wedge-c1")).toBe(true)
        rightClick("timeline-wedge-c1")
        await settle("getRect('context-menu').width > 0", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
        click("context-menu-item-2")   // "Dissolve 1s" (pre-separator, index-stable)
        expect(transitionsDebug()).toBe("c1:1")

        // Inspector: select the outgoing clip -> Dissolve section -> Remove.
        click("timeline-clip-c1")
        click("timeline-inspector-badge-vt1")
        await settle("elementExists('timeline-inspector-transition-remove-vt1')", () => elementExists("timeline-inspector-transition-remove-vt1"), { budgetMs: 2000 })
        click("timeline-inspector-transition-remove-vt1")
        expect(transitionsDebug()).toBe("none")
        // Diamond returns on the bare junction.
        expect(elementExists("timeline-junction-c1")).toBe(true)
    })
})

// Custom transition graphs (#456 / #419 V3b): data layer

describe("Transitions (#456): custom graph entries", () => {
    const CUSTOM = { type: "custom" as const, durationSec: 1.0, graphRef: "sg-wipe" }

    test("full-entry set installs a clamped custom transition", () => {
        const out = setClipTransitionOut(pair(), "c1", CUSTOM, srcDur)
        expect(out).not.toBe(null)
        expect(transOf(out!, "c1")).toEqual({ type: "custom", durationSec: 1.0, graphRef: "sg-wipe" })
        // Clamping applies the same handle math as dissolve.
        const big = setClipTransitionOut(pair(), "c1", { ...CUSTOM, durationSec: 60 }, srcDur)
        expect(transOf(big!, "c1")).toEqual({ type: "custom", durationSec: 2, graphRef: "sg-wipe" })
    })

    test("number form preserves kind + graphRef (Inspector duration slider)", () => {
        const withCustom = setClipTransitionOut(pair(), "c1", CUSTOM, srcDur)!
        const retimed = setClipTransitionOut(withCustom, "c1", 0.25, srcDur)!
        expect(transOf(retimed, "c1")).toEqual({ type: "custom", durationSec: 0.25, graphRef: "sg-wipe" })
        // On a bare junction the number form still creates a dissolve (#446 behavior).
        const fresh = setClipTransitionOut(pair(), "c1", 0.25, srcDur)!
        expect(transOf(fresh, "c1")).toEqual({ type: "dissolve", durationSec: 0.25 })
    })

    test("preset entry converts custom back to dissolve", () => {
        const withCustom = setClipTransitionOut(pair(), "c1", CUSTOM, srcDur)!
        const back = setClipTransitionOut(withCustom, "c1", { type: "dissolve", durationSec: 0.5 }, srcDur)!
        expect(transOf(back, "c1")).toEqual({ type: "dissolve", durationSec: 0.5 })
    })

    test("normalize re-clamp KEEPS graphRef; adjacency break drops the entry", () => {
        const withCustom = setClipTransitionOut(pair(), "c1", { ...CUSTOM, durationSec: 2 }, srcDur)!
        // Shrink the incoming clip so max tightens below the stored duration.
        const shrunk = trimClipEnd(withCustom, "c2", 4)!   // c2 [3,4) -> 1 s
        const norm = normalizeTransitions(shrunk, srcDur)
        expect(transOf(norm, "c1")).toEqual({ type: "custom", durationSec: 1, graphRef: "sg-wipe" })
        // Moving the incoming away drops it entirely, like dissolve.
        const moved = moveClip(withCustom, "c2", 6, 0)!
        expect(transOf(normalizeTransitions(moved, srcDur), "c1")).toBe(undefined)
    })
})

describe("Transition graphs (#456): subgraph shape predicate", () => {
    const slot = (nodeId: string, type: string, direction: string) => ({ nodeId, type, direction })

    test("2 image in + progress number + 1 image out qualifies; interface resolves in slot order", () => {
        const manifest = [
            slot("iA", "image", "input"),
            slot("iB", "image", "input"),
            slot("p", "number", "input"),
            slot("o", "image", "output"),
        ]
        expect(isValidTransitionSubgraph(manifest)).toBe(true)
        expect(transitionGraphInterface(manifest)).toEqual({ outNodeId: "iA", inNodeId: "iB", progressNodeId: "p" })
    })

    test("extra number inputs keep the FIRST as progress; extras stay untouched knobs", () => {
        const manifest = [
            slot("iA", "image", "input"), slot("p", "number", "input"),
            slot("iB", "image", "input"), slot("soft", "number", "input"),
            slot("o", "image", "output"),
        ]
        expect(transitionGraphInterface(manifest)).toEqual({ outNodeId: "iA", inNodeId: "iB", progressNodeId: "p" })
    })

    test("rejects: filter shape (1 image in), no progress, 2 outputs, empty", () => {
        expect(isValidTransitionSubgraph([
            slot("i", "image", "input"), slot("p", "number", "input"), slot("o", "image", "output"),
        ])).toBe(false)
        expect(isValidTransitionSubgraph([
            slot("iA", "image", "input"), slot("iB", "image", "input"), slot("o", "image", "output"),
        ])).toBe(false)
        expect(isValidTransitionSubgraph([
            slot("iA", "image", "input"), slot("iB", "image", "input"), slot("p", "number", "input"),
            slot("o1", "image", "output"), slot("o2", "image", "output"),
        ])).toBe(false)
        expect(isValidTransitionSubgraph([])).toBe(false)
        // A transition graph is deliberately NOT a valid filter (disjoint gates).
        expect(isValidFilterSubgraph([
            slot("iA", "image", "input"), slot("iB", "image", "input"), slot("p", "number", "input"),
            slot("o", "image", "output"),
        ])).toBe(false)
    })
})

// Custom transition graphs (#456): junction alt-drop + wedge registry

/** junctionGraph plus a board subgraph shaped as a transition graph. */
function transitionDragGraph(): Graph {
    const g = junctionGraph()
    g.nodes.push({
        id: "subT", type: "subgraph", x: 700, y: 60, width: 160, height: 100,
        label: "Wipe",
        inputs: [], outputs: [],
        params: {
            portSlots: [
                { nodeId: "0-inA", label: "Out Frame", type: "image", direction: "input" },
                { nodeId: "0-inB", label: "In Frame", type: "image", direction: "input" },
                { nodeId: "0-p", label: "Progress", type: "number", direction: "input" },
                { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
            ],
            assetSlots: [],
        },
    } as unknown as Graph["nodes"][number])
    return g
}

describe("Transitions (#456): junction alt-drop installs a custom graph", () => {
    test("alt-drag onto the junction commits transitionOut custom with the canonical ref", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={transitionDragGraph()} />
            </ContextMenuProvider>,
        )
        await settle("the junction and the transition node", () => getRect("timeline-junction-c1").width > 0 && getRect("node-subT").width > 0)
        expect(transitionsDebug()).toBe("none")

        const sub = getRect("node-subT")
        const jx = getRect("timeline-junction-c1")
        const sx = sub.x + sub.width / 2
        const sy = sub.y + sub.height / 2
        const tx = jx.x + jx.width / 2
        const ty = jx.y + jx.height / 2
        pointerSequence([
            { type: "down", x: sx, y: sy, modifiers: magerie.Modifier.Alt },
            { type: "move", x: (sx + tx) / 2, y: (sy + ty) / 2, modifiers: magerie.Modifier.Alt },
            { type: "move", x: tx, y: ty, modifiers: magerie.Modifier.Alt },
            { type: "up", x: tx, y: ty, modifiers: magerie.Modifier.Alt },
        ])
        await settle("transitionsDebug() === 'c1:0.5#subT'", () => transitionsDebug() === "c1:0.5#subT")
        // The wedge replaced the diamond; the custom glyph wedge is live.
        expect(elementExists("timeline-wedge-c1")).toBe(true)
    })

    test("wedge menu lists the registered graph; presets convert back to dissolve", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={transitionDragGraph()} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-junction-c1').width > 0", () => getRect("timeline-junction-c1").width > 0)

        // Diamond click installs the default dissolve, then the wedge menu
        // swaps it for the registered graph (duration carries over).
        click("timeline-junction-c1")
        expect(transitionsDebug()).toBe("c1:0.5")
        const openMenu = async () => {
            rightClick("timeline-wedge-c1")
            await settle("getRect('context-menu').width > 0", () => getRect("context-menu").width > 0, { budgetMs: 2000 })
        }
        // Indices count separators: 0-2 = kind-preserving duration presets,
        // sep-3, 4 = Dissolve, 5 = the registered graph ("Wipe"), sep-6,
        // 7 = Remove Transition. The commits below prove each index's role.
        await openMenu()
        expect(elementExists("context-menu-item-5")).toBe(true)
        click("context-menu-item-5")   // install the graph (duration carries)
        expect(transitionsDebug()).toBe("c1:0.5#subT")

        // Duration presets PRESERVE the graph (#456 K5).
        await openMenu()
        click("context-menu-item-2")   // "Duration 1s"
        expect(transitionsDebug()).toBe("c1:1#subT")

        // The Dissolve entry converts the TYPE, keeping the duration.
        await openMenu()
        click("context-menu-item-4")   // "Dissolve"
        expect(transitionsDebug()).toBe("c1:1")
    })

    test("wedge drag re-times (kind-preserving); a plain click still opens the menu", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={transitionDragGraph()} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-junction-c1').width > 0", () => getRect("timeline-junction-c1").width > 0)
        click("timeline-junction-c1")
        expect(transitionsDebug()).toBe("c1:0.5")

        // Drag the wedge right: duration grows (dx / pxPerSec), no menu.
        const wr = getRect("timeline-wedge-c1")
        const wx = wr.x + wr.width / 2
        const wy = wr.y + wr.height / 2
        pointerSequence([
            { type: "down", x: wx, y: wy },
            { type: "move", x: wx + 12, y: wy },
            { type: "move", x: wx + 30, y: wy },
            { type: "up", x: wx + 30, y: wy },
        ])
        const dragged = parseFloat(transitionsDebug().split(":")[1])
        expect(dragged > 0.5).toBe(true)
        expect(elementExists("context-menu")).toBe(false)

        // Drag LEFT to shrink: the wedge recedes from the cursor, so the
        // -60px move lands OUTSIDE the pill and is only delivered if the
        // pointer-down CAPTURED (the user-reported "can't drag" bug). Assert
        // the FULL shrink arrived, not just some - a capture-less drag still
        // gets the first in-wedge move and shrinks a little.
        const wr1 = getRect("timeline-wedge-c1")
        const lx = wr1.x + wr1.width / 2
        const screenPxPerSec = wr1.width / dragged   // folds board scale
        pointerSequence([
            { type: "down", x: lx, y: wy },
            { type: "move", x: lx - 12, y: wy },
            { type: "move", x: lx - 60, y: wy },
            { type: "up", x: lx - 60, y: wy },
        ])
        const shrunk = parseFloat(transitionsDebug().split(":")[1])
        const expected = Math.max(0.1, dragged - 60 / screenPxPerSec)
        expect(Math.abs(shrunk - expected) < 0.05).toBe(true)
        expect(elementExists("context-menu")).toBe(false)

        // A no-move click still opens the menu (threshold not crossed).
        const wr2 = getRect("timeline-wedge-c1")
        pointerSequence([
            { type: "down", x: wr2.x + wr2.width / 2, y: wr2.y + wr2.height / 2 },
            { type: "up", x: wr2.x + wr2.width / 2, y: wr2.y + wr2.height / 2 },
        ])
        await settle("elementExists('context-menu')", () => elementExists("context-menu"), { budgetMs: 2000 })
    })

    test("wedge drag event routing: interim preview, release, jitter threshold, node isolation", async () => {
        magerie.setWindowSize(1400, 1200)
        mountTestHarness(
            <ContextMenuProvider>
                <NodeGraphWithProviders initialGraph={transitionDragGraph()} />
            </ContextMenuProvider>,
        )
        await settle("getRect('timeline-junction-c1').width > 0", () => getRect("timeline-junction-c1").width > 0)
        click("timeline-junction-c1")
        expect(transitionsDebug()).toBe("c1:0.5")
        const nodeBefore = getRect("node-vt1")

        // MID-DRAG (no up yet): the interim duration already shows - the
        // resize rides workingTracks live, like the fade sliders.
        const wr = getRect("timeline-wedge-c1")
        const wx = wr.x + wr.width / 2
        const wy = wr.y + wr.height / 2
        pointerSequence([
            { type: "down", x: wx, y: wy },
            { type: "move", x: wx + 40, y: wy },
        ])
        const interim = parseFloat(transitionsDebug().split(":")[1])
        expect(interim > 0.5).toBe(true)

        // Release commits; a STRAY move afterwards must not keep resizing
        // (drag state cleared on up; capture does not leak past the gesture).
        pointerSequence([{ type: "up", x: wx + 40, y: wy }])
        const committed = parseFloat(transitionsDebug().split(":")[1])
        pointerSequence([{ type: "move", x: wx + 200, y: wy }])
        expect(parseFloat(transitionsDebug().split(":")[1])).toBe(committed)

        // The wedge gesture never leaks into a NODE drag (stopPropagation
        // on the down): the timeline node did not move.
        const nodeAfter = getRect("node-vt1")
        expect(nodeAfter.x).toBe(nodeBefore.x)
        expect(nodeAfter.y).toBe(nodeBefore.y)

        // Sub-threshold jitter (2px) is a CLICK: no re-time, menu opens.
        const wr2 = getRect("timeline-wedge-c1")
        const jx = wr2.x + wr2.width / 2
        const jy = wr2.y + wr2.height / 2
        pointerSequence([
            { type: "down", x: jx, y: jy },
            { type: "move", x: jx + 2, y: jy },
            { type: "up", x: jx + 2, y: jy },
        ])
        expect(parseFloat(transitionsDebug().split(":")[1])).toBe(committed)
        await settle("elementExists('context-menu')", () => elementExists("context-menu"), { budgetMs: 2000 })
    })
})

describe("Transitions (#446): blocked junctions (no tail handle)", () => {
    test("computeJunctions flags full-source outgoing clips; handle clips stay live", () => {
        // gB is 4 s and c1 consumes all of it -> zero tail -> blocked.
        const spent: TimelineTrack[] = [{ clips: [
            tclip("c1", 0, 4, { sourceGuid: "gB" }),
            tclip("c2", 4, 2),
        ] }]
        const lane0 = () => 0
        const blockedJ = computeJunctions(spent, 40, 0, 4000, lane0, 30, srcDur)
        expect(blockedJ.length).toBe(1)
        expect(blockedJ[0].blocked).toBe(true)
        // pair() outgoing has 7 s of tail -> live.
        const liveJ = computeJunctions(pair(), 40, 0, 4000, lane0, 30, srcDur)
        expect(liveJ.length).toBe(1)
        expect(liveJ[0].blocked).toBe(false)
        // Unknown source duration = permissive (never blocked).
        const unknownJ = computeJunctions(spent, 40, 0, 4000, lane0, 30, () => undefined)
        expect(unknownJ[0].blocked).toBe(false)
    })
})
