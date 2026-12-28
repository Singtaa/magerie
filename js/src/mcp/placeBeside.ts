// A new node beside one the board already has: an agent's answer to a voice
// note lands next to the node the note named, so the person sees before and
// after side by side (`magerie import <file> --beside <node>`).

import { NODE_WIDTH, NODE_HEIGHT } from "../graph-model"
import type { Graph, GraphNode } from "../graph-model"
import { nearestFreeSpot } from "../node-graph"

const GAP = 80

/** The node `which` names: its id, else its label (whole, any case).
 *  Throws the refusal when none, or several, have that name. */
export function besideNode(graph: Graph, which: string): GraphNode {
    const found = findBeside(graph, which)
    if (typeof found === "string") throw new Error(found)
    return found
}

function findBeside(graph: Graph, which: string): GraphNode | string {
    const byId = graph.nodes.find(n => n.id === which)
    if (byId) return byId
    const want = which.trim().toLowerCase()
    const named = graph.nodes.filter(n => (n.label ?? "").trim().toLowerCase() === want)
    if (named.length === 1) return named[0]
    if (named.length > 1) return `${named.length} nodes are named "${which}" (${named.map(n => n.id).join(", ")}): name one by its id.`
    return `There is no node named "${which}" on this board. Name it by its label or its id.`
}

/** Right of `anchor`, level with its top; the nearest clear spot when that
 *  is taken (an earlier answer beside it). */
export function placeBeside(graph: Graph, node: GraphNode, anchor: GraphNode): void {
    const width = node.width ?? NODE_WIDTH
    const height = node.height ?? NODE_HEIGHT
    const asked = { x: anchor.x + (anchor.width ?? NODE_WIDTH) + GAP, y: anchor.y, width, height }
    const occupied = graph.nodes.map(n => ({ x: n.x, y: n.y, width: n.width ?? NODE_WIDTH, height: n.height ?? NODE_HEIGHT }))
    // Rightward and down from the anchor, with room for a row of answers.
    const reach = Math.max(...occupied.map(o => o.x + o.width), asked.x + width) + width + GAP
    const area = { x: asked.x, y: anchor.y - height, width: reach - asked.x, height: Math.max(...occupied.map(o => o.y + o.height), asked.y + height) + 2 * height - (anchor.y - height) }
    const spot = nearestFreeSpot(asked, occupied, area)
    node.x = Math.round(spot.x)
    node.y = Math.round(spot.y)
}
