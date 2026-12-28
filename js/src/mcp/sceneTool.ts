// The scene tool and the Scene resource (docs/design/3d-scene-node.md 8): an
// agent's Scene ops land as one undo step on the board the person sees,
// through the editor's own path (scene-editor sceneOpsWithResults, reached
// as MCPAppRefs.sceneOps), so their Cmd+Z takes the agent's step back and the
// agent's next read sees their edits. A model lands as a Scene by
// import_images; this tool moves, hangs, keys and lights its objects.

import type { SceneOp } from "../magerie"
import { liveSceneForNode } from "../scene"
import type { MCPAppRefs, MCPContext, NodeSnapshot, ResourceContent, ResourceHandler, SceneEditResult, SceneSnapshot, ToolCallResult, ToolHandler } from "./types"
import { resolveNodeArg, noSuchNode } from "./nodeArg"
import { errorResult, jsonResult, requireString, resolveWindowId } from "./toolResults"

function jsonContent(uri: string, data: unknown): ResourceContent {
    return { uri, mimeType: "application/json", text: JSON.stringify(data, null, 2) }
}

/** At most this many ops in one call (one undo step). */
const MAX_SCENE_OPS = 2000

/** Why `nodeId` is no Scene node an agent can edit, or null. */
function sceneNodeError(node: NodeSnapshot | null, nodeId: string): string | null {
    if (!node) return `Node not found: ${nodeId}`
    if (node.type !== "scene") return `Node ${nodeId} is a ${node.type}, not a Scene node.`
    return null
}

function sceneSnapshot(nodeId: string, full: boolean): SceneSnapshot | { error: string } {
    const scene = magerie.scene
    const id = liveSceneForNode(nodeId)
    if (!scene || id === undefined) return { error: "This Scene node has no scene loaded." }
    return {
        nodeId,
        info: scene.info(id),
        dump: scene.dump(id) ?? "",
        ...(full ? { objects: scene.objects(id) ?? [] } : {}),
    }
}

function editScene(refs: Pick<MCPAppRefs, "sceneOps">, node: NodeSnapshot | null, nodeId: string, ops: SceneOp[]): SceneEditResult {
    const refuse = (error: string, failedOp?: number): SceneEditResult => ({ success: false, error, opsApplied: 0, undoSteps: 0, ...(failedOp !== undefined ? { failedOp } : {}) })
    const notScene = sceneNodeError(node, nodeId)
    if (notScene) return refuse(notScene)
    if (!refs.sceneOps) return refuse("Scene editing is unavailable here.")
    const done = refs.sceneOps(nodeId, ops)
    if ("error" in done) return refuse(done.index !== undefined ? `Op ${done.index} (${ops[done.index]?.op}): ${done.error}. Nothing changed.` : done.error, done.index)
    const snap = sceneSnapshot(nodeId, false)
    if ("error" in snap) return refuse(snap.error)
    return { success: true, opsApplied: ops.length, undoSteps: done.stepped ? 1 : 0, results: done.results, scene: snap }
}

/** MCPContext's editScene and readScene, for createContext. */
export function sceneContext(
    refs: Pick<MCPAppRefs, "sceneOps">,
    validateWindow: (windowId: string) => boolean,
    nodeOf: (windowId: string, nodeId: string) => NodeSnapshot | null,
): Pick<MCPContext, "editScene" | "readScene"> {
    return {
        editScene(windowId, nodeId, ops) {
            if (!validateWindow(windowId)) return { success: false, error: `Window not found: ${windowId}`, opsApplied: 0, undoSteps: 0 }
            return editScene(refs, nodeOf(windowId, nodeId), nodeId, ops)
        },
        readScene(windowId, nodeId, full) {
            if (!validateWindow(windowId)) return { error: `Window not found: ${windowId}` }
            const notScene = sceneNodeError(nodeOf(windowId, nodeId), nodeId)
            return notScene ? { error: notScene } : sceneSnapshot(nodeId, full === true)
        },
    }
}

export const sceneTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "scene",
        title: "Edit a Scene",
        description:
            "Run a Scene node's ops (src/core/scene/SceneOps.h; the same records the Scene editor makes) as ONE undo step on the board the person sees: " +
            "all or nothing, a refused op names its index and why, and nothing changes. An object is its id or its name. " +
            "Ops: set moves an object ({op:\"set\", object, field, value}; fields position [x,y,z] metres, turn degrees or [x,y,z], size, shown) or, with no object, lights the scene: " +
            "{op:\"set\", field:\"preset\", value:\"studio\"|\"day\"|\"dusk\"|\"night\"}, then any of sun.heading and sun.elevation (degrees), sun.strength, sun.colour, " +
            "sky.zenith, sky.horizon, sky.below, ambient.sky, ambient.ground ([r,g,b], 0 to 1 as on screen, not linear); studio ignores those, so set day first. " +
            "The tile's view is the node's param camera (graph_action setParams): {yaw, pitch, distance, fovY, target:[x,y,z]}, degrees and metres, yaw 0 from +Z. More ops: " +
            "add (type Effect or Light), effect, light, parent (hangsFrom, joint, sit), key (field, at, value, ease), play (clip, at), fire, mark, renameClip, time (at, fps), dump. Times are frames at the scene's fps. " +
            "A .glb becomes a Scene with import_images; a Mesh, Character or Effect node joins one by a wire into its Objects input. " +
            "Read the scene with magerie://window/{windowId}/scene/{nodeId} (?full for every object).",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                nodeId: { type: "string", description: "The Scene node (id or label)." },
                ops: { type: "array", items: { type: "object" }, description: `The ops, in order (at most ${MAX_SCENE_OPS}). One op may be passed as \`op\` instead.` },
                op: { type: "object", description: "A single op; the same as ops: [op]." },
            },
            required: ["nodeId"],
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean" },
                error: { type: "string" },
                failedOp: { type: "number", description: "The index of the refused op." },
                opsApplied: { type: "number" },
                undoSteps: { type: "number", description: "1 when the call is an undo step, 0 for reads alone." },
                results: { type: "array", items: { type: "object" }, description: "What each op made or read, in order (object: an added object's id; text: a dump)." },
                scene: { type: "object", description: "The scene after the call: info (sources, placements, bounds) and the dump's text." },
            },
            required: ["success", "opsApplied", "undoSteps"],
        },
        annotations: { readOnlyHint: false },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const given = requireString(args, "nodeId")
        const raw = Array.isArray(args.ops) ? args.ops : args.op !== undefined ? [args.op] : null
        if (raw === null || raw.length === 0) return errorResult("Pass ops: [ ... ] (or one op as op).")
        if (raw.length > MAX_SCENE_OPS) return errorResult(`At most ${MAX_SCENE_OPS} ops in one call; this one has ${raw.length}.`)
        const bad = raw.findIndex(op => typeof op !== "object" || op === null || typeof (op as { op?: unknown }).op !== "string")
        if (bad >= 0) return errorResult(`Op ${bad} is not an object with a string "op".`)
        const node = resolveNodeArg(ctx, windowId, given)
        if (!node.ok) return errorResult(node.error)
        if (!node.known) return errorResult(noSuchNode(given))
        const result = ctx.editScene(windowId, node.id, raw as SceneOp[])
        if (!result.success) return errorResult(result.error)
        return jsonResult(result as unknown as Record<string, unknown>)
    },
}

const SCENE_URI = /^magerie:\/\/window\/([^/]+)\/scene\/([^/?]+)(\?full)?$/

export const sceneResource: ResourceHandler = {
    templates: [
        {
            uriTemplate: "magerie://window/{windowId}/scene/{nodeId}",
            name: "Scene",
            description:
                "A Scene node's scene: info (sources, placements, bounds in metres) and dump, the scene as text (its time and light, then an object a line: " +
                "#id, name, kind, what it hangs from, place, keys, blocks). Add ?full for every object as a row (id, parent, name, kind, shown, " +
                "position, rotation, scale, world). Reads the live scene, the person's edits included.",
            mimeType: "application/json",
        },
    ],

    matches(uri: string): boolean {
        return SCENE_URI.test(uri)
    },

    read(uri: string, ctx: MCPContext): ResourceContent[] {
        const found = uri.match(SCENE_URI)
        if (!found) return []
        let given = found[2]
        try { given = decodeURIComponent(given) } catch { /* kept as sent */ }
        const node = resolveNodeArg(ctx, found[1], given)
        if (!node.ok) return [jsonContent(uri, { error: node.error })]
        if (!node.known) return [jsonContent(uri, { error: noSuchNode(given) })]
        return [jsonContent(uri, ctx.readScene(found[1], node.id, found[3] !== undefined))]
    },
}
