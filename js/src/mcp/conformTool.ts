// conform_skeleton: a body rigged elsewhere put on a skeleton template, as
// an agent does it (mesh/conformAgent.ts). The recipe is in
// assets/skeleton-templates/README.md, "Conform, by an agent".

import type { ToolCallResult, ToolHandler, MCPContext, ConformMeshRequest } from "./types"
import { jsonResult, errorResult, resolveWindowId, requireString } from "./toolResults"

const optionalString = (args: Record<string, unknown>, key: string) => typeof args[key] === "string" ? args[key] as string : undefined
const optionalBool = (args: Record<string, unknown>, key: string) => typeof args[key] === "boolean" ? args[key] as boolean : undefined

export const conformTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "conform_skeleton",
        title: "Conform a Body to a Skeleton Template",
        description:
            "Put a Mesh node's body, rigged elsewhere (a glb import's own skeleton), on a skeleton template's joints: placed on the body, the weights and clips moved across, one undo step. " +
            "With no map, one is proposed from the body's joint names, chains and places and written to writeMap as a map file (assets/skeleton-templates/maps shows the format): read it, correct it, and pass it back as mapFile. " +
            "dryRun conforms a copy and leaves the mesh as it is. The answer: proposal (how each entry was found: by name, chain or position, its distance from the template's place as a share of the height; unplaced template joints, unused body joints, alternatives), " +
            "card (counts and the card's lines), faults (each with its kind and joint names: emptyFed, clipMotionLost, clipDrift, skinDrift, centreFromPair, lostWeight, missingBodyJoint), " +
            "checks (mirror, clipDrift and skinDrift in mm with ok, emptyFed, poseCheck: each stock pose's faults before and after and the vertices the conform added) and from (template joint to body joint). " +
            "Recipe: dryRun with writeMap; read the proposal and fix the map file; dryRun with mapFile until faults is empty or understood; run it for real with mapFile; then hand the body to the person.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                nodeId: { type: "string", description: "The Mesh node." },
                template: { type: "string", description: "A shipped skeleton template's id. Default \"humanoid\"." },
                templateFile: { type: "string", description: "A skeleton template file of one's own (absolute path, .json), over template." },
                map: { description: "A shipped map's id (\"mixamo\"), or the map: { joints: { templateJoint: bodyJoint | {at, weights?} | {between:[a,b], t?, weights?} | {weights} | null }, keep?, prefix? }." },
                mapFile: { type: "string", description: "A map file (absolute path, .json), over map." },
                writeMap: { type: "string", description: "No map given: where the proposed map is written (absolute path, .json)." },
                dryRun: { type: "boolean", description: "Conform a copy and answer; the mesh is untouched. Default false." },
                symmetric: { type: "boolean", description: "Make the fit symmetric (default true)." },
                matchRest: { type: "boolean", description: "Turn the limbs to the template's rest pose (bakes the skin; refused with clips unless dropClips)." },
                dropClips: { type: "boolean", description: "With matchRest: drop the body's clips." },
            },
            required: ["nodeId"],
        },
        annotations: { readOnlyHint: false },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const nodeId = requireString(args, "nodeId")
        const map = args.map
        if (map !== undefined && typeof map !== "string" && (typeof map !== "object" || map === null)) return errorResult("map is a shipped map's id or { joints, keep?, prefix? }.")
        const request: ConformMeshRequest = {
            template: optionalString(args, "template"),
            templateFile: optionalString(args, "templateFile"),
            map: map as ConformMeshRequest["map"],
            mapFile: optionalString(args, "mapFile"),
            writeMap: optionalString(args, "writeMap"),
            dryRun: optionalBool(args, "dryRun"),
            symmetric: optionalBool(args, "symmetric"),
            matchRest: optionalBool(args, "matchRest"),
            dropClips: optionalBool(args, "dropClips"),
        }
        const answer = ctx.conformMesh(windowId, nodeId, request)
        if (!answer.success) return errorResult(answer.error ?? "The conform failed.")
        return jsonResult(answer as unknown as Record<string, unknown>)
    },
}
