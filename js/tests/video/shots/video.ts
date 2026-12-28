// Shot data for the "Video" Handbook clip: two clips on a timeline, a trim,
// a dissolve, and playback across the cut.
//
// Beat sheet: docs/video-demos/video.md
//
// The footage is made in Magerie (../footage.ts, rendered by
// ../../video-footage.test.tsx): run that first, or the proxies point at
// nothing and the take records empty pills.
//
// Proxies built in a shot are never probed (only a file drop or a Relink runs
// probeVideoParams), so their params carry the probe's answer by hand, from
// the footage spec. A proxy with no sourceGuid silently refuses the Alt-drop,
// and one with duration 0 outputs nothing.

import { createGraphNode } from "../../../src/node-graph"
import type { GraphNode } from "../../../src/node-graph"
import { FOOTAGE, footagePath } from "../footage"
import type { Shot, Target } from "../types"

const spec = (name: string) => {
    const f = FOOTAGE.find(x => x.name === name)
    if (!f) throw new Error(`video shot: no footage named ${name}`)
    return f
}

function proxy(id: string, name: string, label: string, x: number, y: number): GraphNode {
    const f = spec(name)
    return {
        ...createGraphNode({ type: "videoProxy", x, y, id }),
        label,
        params: {
            sourcePath: footagePath(name), sourceGuid: `g-${name}`,
            duration: f.seconds, fps: f.fps, width: f.width, height: f.height,
            rotation: 0, hasAudio: false, codec: "avc1",
            proxyRef: "", proxyEnabled: true, proxyHeight: 540,
        },
    }
}

const EMBERS = proxy("embers", "embers", "Embers", 0, 0)
const TIDE = proxy("tide", "tide", "Tide", 0, 190)
const TIMELINE: GraphNode = {
    ...createGraphNode({ type: "videoTimeline", x: 320, y: 0, id: "timeline" }),
    label: "Timeline",
    params: { tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 },
}
const MONITOR: GraphNode = {
    ...createGraphNode({ type: "videoMonitor", x: 320, y: 200, id: "monitor" }),
    label: "Monitor",
}
const NODES = [EMBERS, TIDE, TIMELINE, MONITOR]
const WIRES = [{
    id: "w-timeline-monitor",
    fromNodeId: "timeline", fromPortId: "timeline-out-video",
    toNodeId: "monitor", toPortId: "monitor-in-video",
}]

const LAYOUT: Shot["layout"] = Object.fromEntries(NODES.map(n => [n.id,
    { x: n.x, y: n.y, w: n.width ?? 0, h: n.height ?? 0 }]))

const HOME: Target = { kind: "xy", x: 1150, y: 660 }
const LANES: Target = { kind: "testId", testId: "timeline-lanes-timeline" }
/** Where in the lanes, as fractions of that element. The bottom lane is the
 *  first track. Measured off a take, not guessed: see video.md. */
const lane = (u: number): Target => ({ ...LANES, u, v: 0.78 })

export const videoShot: Shot = {
    name: "video",
    fps: 60,
    duration: 15.0,
    layout: LAYOUT,

    brush: { size: 10, color: { r: 0, g: 0, b: 0 }, opacity: 1, spacing: 0.1, blendMode: "normal" },
    paintInset: 0,
    verifyOutputs: [],

    initialGraph: { nodes: [], connections: [] },
    setup: c => {
        for (const n of NODES) c.dispatch({ type: "addNode", node: n })
        for (const w of WIRES) c.dispatch({ type: "addConnection", connection: w })
    },

    events: [],
    tracks: [],

    pointerHome: { x: 1150, y: 660 },
    pointer: [
        // 1. Alt-drag the Embers proxy onto the timeline: it wires itself and
        //    lands a clip. Pressed off-centre - the centre is the proxy's own
        //    preview Play button, which would start a preview instead.
        { kind: "move", at: 0.5, dur: 0.7, to: { kind: "node", nodeId: "embers", u: 0.22, v: 0.35 }, ease: "outCubic" },
        //    Dropped at the lanes' very start so it snaps to t = 0 (the playhead
        //    is a snap candidate within 8 px). At u = 0.08 it landed at 0.09 s,
        //    leaving a gap at t = 0: the paused Monitor shows that gap, black.
        { kind: "drag", at: 1.4, dur: 1.2, from: { kind: "node", nodeId: "embers", u: 0.22, v: 0.35 }, to: lane(0.01), ease: "inOut", mods: { alt: true } },

        // 2. Trim its right edge in: the unused tail is what a dissolve eats.
        { kind: "move", at: 3.0, dur: 0.5, to: lane(0.975), ease: "outCubic" },
        { kind: "drag", at: 3.7, dur: 0.9, from: lane(0.975), to: lane(0.52), ease: "inOut" },

        // 3. Alt-drag Tide onto the first clip: it lands flush against it.
        { kind: "move", at: 5.0, dur: 0.7, to: { kind: "node", nodeId: "tide", u: 0.22, v: 0.35 }, ease: "outCubic" },
        { kind: "drag", at: 5.9, dur: 1.2, from: { kind: "node", nodeId: "tide", u: 0.22, v: 0.35 }, to: lane(0.3), ease: "inOut", mods: { alt: true } },

        // 4. The diamond at the cut: one click adds a Dissolve.
        { kind: "move", at: 7.5, dur: 0.6, to: lane(0.52), ease: "outCubic" },
        { kind: "click", at: 8.4, target: lane(0.52) },

        // 5. Play on the Monitor; it plays across the cut.
        { kind: "move", at: 9.0, dur: 0.7, to: { kind: "testId", testId: "video-play-monitor" }, ease: "outCubic" },
        { kind: "click", at: 9.9, target: { kind: "testId", testId: "video-play-monitor" } },
        { kind: "move", at: 10.3, dur: 0.6, to: HOME, ease: "outCubic" },
    ],

    camera: [
        { at: 0.0, dur: 0.0, frame: ["embers", "tide", "timeline", "monitor"], pad: 0.06 },
    ],

    captions: [
        { at: 0.5, until: 2.8, text: "Alt-drag a clip onto the Timeline" },
        { at: 3.0, until: 4.8, text: "Trim its end" },
        { at: 5.0, until: 7.3, text: "A second clip snaps against it" },
        { at: 7.5, until: 8.9, text: "Click the cut: Dissolve" },
        { at: 9.9, until: 12.5, text: "Play on the Monitor" },
    ],
}
