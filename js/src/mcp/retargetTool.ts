import type { MeshRetargetProfile } from "../magerie"
import { meshForNode, retargetClip } from "../mesh"
import type { MCPContext, ToolHandler } from "./types"
import { errorResult, jsonResult, requireString, resolveWindowId } from "./toolResults"

export function checkRetargetSource(
    windowId: string,
    sourceNode: unknown,
    meshNodeError: (windowId: string, id: string) => string | null,
    bringUpToDate: (id: string) => string | null,
): string | null {
    if (typeof sourceNode !== "string" || !sourceNode) return "choose a source Mesh node."
    return meshNodeError(windowId, sourceNode) ?? bringUpToDate(sourceNode)
}

export function retargetMesh(
    ctx: Pick<MCPContext, "editMesh">,
    validateWindow: (windowId: string) => boolean,
    meshNodeError: (windowId: string, id: string) => string | null,
    bringUpToDate: (id: string) => string | null,
    windowId: string, nodeId: string, profile: MeshRetargetProfile & { sourceNode: string }, apply: boolean,
): ReturnType<MCPContext["retargetMesh"]> {
    if (!validateWindow(windowId)) return { error: `Window not found: ${windowId}` }
    if (nodeId === profile.sourceNode) return { error: "Choose a different Mesh node for the source." }
    const why = meshNodeError(windowId, nodeId) ?? meshNodeError(windowId, profile.sourceNode)
        ?? (profile.referenceNode ? meshNodeError(windowId, profile.referenceNode) : null)
    if (why) return { error: why }
    if (apply) {
        const done = ctx.editMesh(windowId, nodeId, [{ op: "retargetClip", profile }])
        return done.results[0]?.retarget ?? { error: done.error ?? "The clip could not be retargeted." }
    }
    const waiting = bringUpToDate(profile.sourceNode) ?? bringUpToDate(nodeId)
    if (waiting) return { error: waiting }
    const id = meshForNode(nodeId)
    if (id === null) return { error: "The target mesh is unavailable." }
    const result = retargetClip(id, profile, "inspect")
    return result.report ?? { error: result.error }
}

export const retargetTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "retarget_clip",
        title: "Retarget an Animation Clip",
        description: "Map an existing Mesh node's complete clip to another Mesh node. Inspect the humanoid chain map or bake a clip in one undo step. " +
            "The target Mesh editor can adjust its saved settings during playback. Optionally attach a comparison Mesh node and clip for synchronized review.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string" },
                nodeId: { type: "string", description: "Target Mesh node." },
                sourceNode: { type: "string", description: "Mesh node with the original clip." },
                clip: { type: "string", description: "Original clip name." },
                name: { type: "string", description: "Target clip name. Defaults to the original name." },
                apply: { type: "boolean", description: "Bake the clip and save its settings. Defaults to false, which inspects the map." },
                sourceMap: { type: "object", description: "Optional conform map with joints and prefix." },
                targetMap: { type: "object", description: "Optional conform map with joints and prefix." },
                template: { type: "object", description: "Override the stock Humanoid role template." },
                chains: { type: "object", description: "body, head, arm.L, arm.R, leg.L and leg.R settings. Use fk, reach, matchSource and orientation (0 to 1), offset (XYZ metres), or limb swivel (-180 to 180 degrees)." },
                retargetPose: { type: "object", description: "Mapped joint roles to XYZ degrees over the auto-aligned target pose." },
                grips: { type: "object", description: "Optional arm.L and arm.R source prop goals: { joint, offset?: [x,y,z] metres in joint space }." },
                toolGrip: { type: "object", description: "Left wrist goal on the target's right wrist: { offset: [x,y,z] metres, rotation?: [x,y,z,w] } in the target's bind axes." },
                handPose: { type: "boolean", description: "Copy the source's animated support-hand position and rotation relative to the solved right hand. Choose one of handPose, toolGrip or holdGrip." },
                holdGrip: { type: "boolean", description: "Keep the source's two-hand spacing and direction by moving both hand goals together within reach." },
                alignRest: { type: "boolean", description: "Align the bind poses by chain directions. Defaults to true." },
                groundYaw: { type: "number", description: "Source-to-target world yaw in degrees. Set it when a clip-only rig's rest hips already face into the motion." },
                hipsScale: { type: "number", description: "Override the computed ratio of leg lengths." },
                loop: { type: "boolean", description: "Override the source clip's loop setting." },
                inPlace: { type: "boolean", description: "Remove horizontal root travel." },
                referenceNode: { type: "string", description: "Optional Mesh node with the baked reference." },
                referenceClip: { type: "string", description: "Reference clip name. Defaults to source clip name." },
            },
            required: ["nodeId", "sourceNode", "clip"],
        },
        annotations: { readOnlyHint: false },
    },
    handle(args, ctx) {
        const { windowId: _windowId, nodeId: _nodeId, apply, ...settings } = args
        const profile = { ...settings, sourceNode: requireString(args, "sourceNode"), clip: requireString(args, "clip") } as MeshRetargetProfile & { sourceNode: string }
        const result = ctx.retargetMesh(resolveWindowId(args, ctx), requireString(args, "nodeId"), profile, apply === true)
        return "error" in result ? errorResult(result.error) : jsonResult({ ...result, undoSteps: apply === true ? 1 : 0 })
    },
}
