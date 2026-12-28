// A built Frame, for any vector-frame clip.
//
// This is the part of a frames clip that is NOT the pointer script, and it is
// why the shot list's `frames-states` sat unstarted: a Frame has to exist with
// members on it before a single beat can be driven, and a Frame's members are
// not node params.
//
// Two facts shape everything here, both from js/src/nodes/io/vectorFrame:
//
//  1. **Membership is tagged, not owned.** A member is an ordinary world-space
//     annotation - `graph.annotations.paths[]` for a vector, `.texts[]` for
//     text - that carries `frameId === <the frame node's id>`. So a fixture
//     builds a GRAPH, not a node.
//
//  2. **The executor reads `params._members`, not the annotations.** The app
//     computes that with `computeFrameMembers` and pushes it into the node's
//     params on every membership or geometry change
//     (`useGraphPipelineSync.syncFrameMembers`). The recorder Stage runs a
//     much smaller graph->pipeline mirror and has no equivalent, so a frame
//     dispatched into a take without `_members` rasters EMPTY while the board
//     overlay - which reads the annotations directly - draws the members
//     perfectly. That divergence is the `layerOp` failure in another costume:
//     right on camera, wrong in every measurement.
//
//     `injectFrameMembers` is the production helper for exactly this, so the
//     fixture calls it rather than reimplementing the walk.

import { createGraphNode, injectFrameMembers } from "../../src/node-graph"
import { ellipseAnchors } from "../../src/vector"
import type { Graph, GraphNode } from "../../src/node-graph"
import type { VectorPath, TextObject } from "../../src/graph-model"

/** Where a member sits inside the frame, as a fraction of the frame's rect.
 *
 *  A shot aims at members through THIS and the frame node's element
 *  (`node-frame`), not through `vector-path-<id>`. Measured: that element's
 *  screen rect is the whole vector LAYER - 515x349 for a member 124 across -
 *  so its centre is wherever the layer's middle happens to be, which on the
 *  first take was empty frame. The press landed on the node instead and
 *  dragged the whole frame off screen, and the only thing that said so was
 *  the take report's `MIRROR-DROPPED(moveSelectionx1)`.
 *
 *  The frame node's rect IS the frame's coordinate extent (members are
 *  world-space vectors, so the on-board rect equals it), which makes these
 *  fractions exact rather than approximate. */
export interface MemberSpot { u: number; v: number }

/** Ids and aim points a shot needs. */
export interface FrameFixture {
    node: GraphNode
    ellipse: VectorPath
    text: TextObject
    /** Centre of each member, as a fraction of the frame rect. */
    at: { ellipse: MemberSpot; text: MemberSpot }
    /** The frame node plus its annotations, ready to hand to a Shot. */
    graph: Graph
}

export interface FrameFixtureOptions {
    id?: string
    x?: number
    y?: number
    /** World-space extent. The on-board rect EQUALS this, because members are
     *  world-space vectors: a vector drawn inside the frame maps 1:1 into the
     *  raster. */
    width?: number
    height?: number
    backgroundColor?: string
}

/**
 * A Frame carrying one ellipse and one text member, the two the `frames-states`
 * beat moves.
 *
 * Deliberately TWO KINDS of member, not two ellipses: the raster route treats
 * them differently (a run of consecutive vector members goes through one
 * native `renderVectorPathsToTexture` call, while a text member breaks the run
 * and takes the text-shim route), so a fixture with both exercises the
 * interleaving a single-kind one would not.
 */
export function buildFrameFixture(opts: FrameFixtureOptions = {}): FrameFixture {
    const id = opts.id ?? "frame"
    const x = opts.x ?? 0
    const y = opts.y ?? 0
    const width = opts.width ?? 520
    const height = opts.height ?? 360

    const base = createGraphNode({ type: "vectorFrame", x, y, id })
    const node: GraphNode = {
        ...base,
        width,
        height,
        label: "Frame",
        params: {
            ...base.params,
            width,
            height,
            backgroundColor: opts.backgroundColor ?? "#ffffff",
            clipContents: true,
        },
    }

    // World space, so the anchors are the frame's own coordinates offset by
    // its position. Upper left, well clear of the edges: the clip drags it
    // ACROSS the frame, and a member that starts near an edge either leaves
    // the frame (clipped away, so the state reads as "it vanished") or has
    // nowhere to travel.
    const ELLIPSE_AT: MemberSpot = { u: 0.26, v: 0.36 }
    const ellipse: VectorPath = {
        id: `${id}-ellipse`,
        anchors: ellipseAnchors(x + width * ELLIPSE_AT.u, y + height * ELLIPSE_AT.v, 62, 62),
        closed: true,
        style: {
            fill: "#2f6df6",
            stroke: "none",
            strokeWidth: 0,
        },
        frameId: id,
        order: 0,
    }

    // TextObject.x/y is the block's TOP-LEFT, so its aim point is offset from
    // it by roughly half the rendered glyph run.
    const TEXT_SIZE = 54
    const TEXT_LEFT = 0.17
    const TEXT_TOP = 0.63
    const text: TextObject = {
        id: `${id}-text`,
        x: x + width * TEXT_LEFT,
        y: y + height * TEXT_TOP,
        text: "Frame",
        fontFamily: "Helvetica",
        fontSize: TEXT_SIZE,
        color: "#16181d",
        fontWeight: 700,
        frameId: id,
        order: 1,
    }

    // Mutates `node.params._members` in place, the same call and the same
    // argument order the app's syncFrameMembers makes.
    injectFrameMembers([node], [ellipse], [], [], [text])

    return {
        node,
        ellipse,
        text,
        at: {
            ellipse: ELLIPSE_AT,
            // "Frame" at 54pt bold runs about 155 world units wide and sits on
            // a line about 54 tall.
            text: {
                u: TEXT_LEFT + (155 / 2) / width,
                v: TEXT_TOP + (TEXT_SIZE / 2) / height,
            },
        },
        graph: {
            nodes: [],
            connections: [],
            // The node is NOT in `nodes` here: a shot dispatches it through
            // `addNode` in `setup` so the pipeline learns about it the same
            // way it learns about every other node. The annotations ride in
            // the initial graph because nothing in the pipeline owns them -
            // they are document state the board overlay reads directly.
            annotations: { strokes: [], paths: [ellipse], texts: [text] },
        },
    }
}
