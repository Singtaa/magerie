// The one lookup for a node an agent names (#1342): picture, export_image and
// the mesh resource (`magerie picture | export | mesh <node>`) each take a
// node's id, or a label one node on the person's level has.

import type { MCPContext, NodeSnapshot } from "./types"

/** The node `given` names. An id is looked for on every level; a label on
 *  the person's level, where they are looking. Two nodes with that label are
 *  refused with their ids. `known: false` is a name no node has, for the
 *  caller to refuse where its own answer would name something else. */
export function resolveNodeArg(ctx: MCPContext, windowId: string, given: string): { ok: true; id: string; known: boolean } | { ok: false; error: string } {
    if (ctx.getNodeSnapshot(windowId, given)) return { ok: true, id: given, known: true }
    const level = ctx.getGraph(windowId, ctx.getUserGraphPath(windowId))
    const labelled = level ? level.nodes.filter(n => n.label === given) : []
    if (labelled.length === 1) return { ok: true, id: labelled[0].id, known: true }
    if (labelled.length > 1) return { ok: false, error: `${labelled.length} nodes are labelled "${given}": ${labelled.map(n => n.id).join(", ")}. Give one's id.` }
    return { ok: true, id: given, known: false }
}

/** Why a node can never be pictured or exported as an image, or null: a
 *  Scene, whose objects are drawn by its own view and reach no output port.
 *  Said before any reason about a view or a pipeline that has not run yet,
 *  which would send an agent to drop the view or to wait (artist-want try
 *  D10, 24 Nov 2026). A Scene's answer names what can be pictured: the Mesh
 *  nodes wired into it, a character's through its Skeleton. */
export function noPictureOf(ctx: MCPContext, windowId: string, nodeId: string): string | null {
    const node = ctx.getNodeSnapshot(windowId, nodeId)
    if (!node) return null
    const name = node.label ? `"${node.label}"` : `Node "${nodeId}"`
    if (node.type === "scene") {
        const level = ctx.getGraph(windowId, node.graphPath ?? [])
        const byId = new Map((level?.nodes ?? []).map(n => [n.id, n]))
        const into = (id: string) => (level?.connections ?? []).filter(c => c.toNodeId === id).map(c => byId.get(c.fromNodeId)).filter((n): n is NodeSnapshot => n !== undefined)
        const meshes = into(node.id).flatMap(n => n.type === "skeleton" ? into(n.id).filter(m => m.type === "mesh") : n.type === "mesh" ? [n] : [])
        const which = meshes.length > 0 ? ` (${meshes.map(m => `"${m.label || m.id}"`).join(", ")})` : ""
        return `${name} is a Scene, and a Scene cannot be pictured yet: no tool, script or export reaches what it shows. ` +
            `Its meshes can be: picture each Mesh node wired into it${which} with view "front", "left", "top" and the rest, or a camera { yaw, pitch, distance }.`
    }
    return null
}

/** The refusal for a name no node has. */
export function noSuchNode(given: string): string {
    return `No node has the id or label "${given}". magerie board (or the graph resource) lists each node with its id and name; either one works here.`
}
