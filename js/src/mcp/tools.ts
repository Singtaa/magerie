import { getUiTools, uiSurface } from "./uiTools"
import { feedbackLive } from "../feedback"
import type { MeshOp } from "../magerie"
import type { ToolHandler, ToolCallResult, MCPContext, GraphMutationAction, StoredActionRow, ContentBlock, PaintRequest, PaintResult, MeshEditResult } from "./types"
import type { ButtonPressOutcome } from "../node-graph"
import { pathsEqual } from "./createContext"
import { isGraphVerb, createsReferable, resolveBatchRefs, resolveNodeLabels } from "./graphVerbs"
import { validateActionShape } from "./actionShape"
import { EXPORT_FORMATS, NODE_CATEGORIES } from "../nodes"
import { EXPORT_EXTENSIONS, exportFormatFor, exportPixels } from "./exportFormat"
import { PORT_TYPES } from "../graph-model"
import { base64Decode } from "../document"
import { access } from "./pathPolicy"
import { pictureBoardTool } from "./pictureBoard"
import { MESH_VIEWS, MESH_OVERSAMPLES } from "./pictureMesh"
import { MESH_LIGHTS, meshLightIds, meshLightNamed } from "../mesh"
import { pictureSheetTool } from "./pictureSheet"
import { PICTURE_PIXELS_MAX } from "./bakeMaps"
import { waitTool } from "./waitIdle"
import { jsonResult, errorResult, resolveWindowId, requireString } from "./toolResults"
import { resolveNodeArg, noSuchNode, noPictureOf } from "./nodeArg"
import { saveDocumentTool, newDocumentTool, renameBoardTool, workingSizeTool, openDocumentTool, recoverDocumentTool } from "./documentTools"
import { EXTENSION_TOOLS } from "./extensionTools"
import { feedbackTool } from "./feedbackTool"
import { importImagesTool } from "./importTool"
import { libraryTool } from "./libraryTool"
import { logsTool } from "./logsTool"
import { changesTool } from "./changesTool"
import { undoRedoTool } from "./undoRedoTool"
import { conformTool } from "./conformTool"
import { retargetTool } from "./retargetTool"
import { sceneTool } from "./sceneTool"
import { sheetTool } from "./sheetTool"
import { exportReplayTool } from "./replayTool"
import { createRunScriptTool } from "./runScript"
import { getAllResourceHandlers } from "./resources"
import { whyEmpty } from "./codeRun"

/** Upper bound on actions in a single graph_action batch — the loop runs
 *  synchronously on the main thread, so an unbounded batch would freeze the UI. */
const MAX_BATCH_ACTIONS = 500

export const graphActionTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "graph_action",
        title: "Modify Node Graph",
        description:
            "Apply one or more mutations to the node graph. " +
            // A worked example up front: without one, agents guessed field names
            // (`nodeType`, a missing `position`), and some clients truncate long
            // descriptions.
            'Example: {"actions":[{"action":"addNode","type":"noise","position":{"x":0,"y":0}},' +
            '{"action":"addNode","type":"blur","position":{"x":300,"y":0}},' +
            '{"action":"addConnection","fromNode":"$0","fromPort":"out-image","toNode":"$1","toPort":"in-image"},' +
            '{"action":"setParams","nodeId":"$1","params":{"radius":15}}]} ' +
            "(addNode requires type. Omit position to fit the visible board when there is room. $N is the id the Nth action created). " +
            "Use this to add nodes, remove nodes, connect ports, change parameters, " +
            "move/rename/resize/duplicate nodes, hide/unhide nodes, select nodes (setSelection), " +
            "trigger node buttons, and frame the viewport (zoomToFit). " +
            "To READ current board state before mutating (node ids, params, connections, selection), " +
            "read the magerie://window/{windowId}/graph resource - windowId comes from magerie://windows, " +
            "and each window entry there carries its graphUri. " +
            "Exact per-action field shapes (skip the guess-and-retry loop): the magerie://docs/graph-actions resource. " +
            "Valid buttonKeys per node type are listed in the search_nodes catalog (`buttons`); unknown keys fail. " +
            "For buttons that start asynchronous work (bakes, script runs), pass awaitCompletion: true on the triggerButton " +
            "action to block until the work finishes (timeoutSec, default 120, max 300); the result row then carries " +
            "`completion` = { completed, timedOut?, elapsedMs, param?, pipeline? }. On timeout the operation keeps running. " +
            "Some buttons take arguments on triggerButton's `args` object, as their search_nodes entry says " +
            "(e.g. a Frame's exportLottieButton: \"args\": { \"path\": \"<absolute .json path>\" }). " +
            "resizeNode works on user-sizable nodes only and clamps to the content minimum. " +
            "duplicateNodes copies the nodes, the connections among them, and Image nodes' painted layers (not Flipbook frames or Frame members); its result carries the new ids. " +
            "Subgraphs: convertToSubgraph { nodeIds } wraps those nodes in one Subgraph node (Cmd+G); wires crossing the boundary become its ports, " +
            "and the result's id is the wrapper (\"$N\" works too). A wrapper only has the ports its wires gave it: to give it outputs (or inputs), " +
            "run exportOpenPorts { nodeIds } INSIDE it (graphPath [wrapperId]) on the interior nodes whose open ports should face out (Cmd+Shift+G); " +
            "its result's ids are the interface nodes it made. At the user's level, both fail while they have a paint tool active. Ids not found on the level are skipped and named in the result's warnings. " +
            "Accepts an array of actions that execute in order. Each action is its own undo step; " +
            "a setParams or moveNodes action that changes several keys/nodes collapses into one undo step. " +
            "addConnection is validated (port type, direction, cycles): an invalid wire fails with an error. " +
            "zoomToFit frames the given nodeIds (or the current selection / all nodes when omitted) so you can " +
            "bring what you built into the user's view; it changes only the viewport, not the document. " +
            "When adding nodes, subsequent actions in the same batch can reference the new node " +
            'using "$N" where N is the 0-based index of the addNode action in the batch (works for zoomToFit nodeIds too). ' +
            "Pass graphPath (a chain of subgraph node ids) to edit a subgraph INTERIOR; omit for the root board. " +
            "While the user is navigated inside a subgraph, only their current level accepts mutations (others fail with their location). " +
            "Script nodes (javascript, plot): BEFORE writing `code`, read the magerie://docs/script-api " +
            "resource - it documents the //@input directives that create tweakable, port-wired controls " +
            "(sliders, colors, checkboxes - how users tune your script without touching code), //@output, " +
            "//@resolution, //@duration, the canvas2d draw surface, and the magerie.anim motion helpers " +
            "(pure functions of the clock, so video bakes reproduce Play exactly). " +
            "Shader nodes (sl): BEFORE writing `code`, read the magerie://docs/sl resource (SL, the OneJS shader language). " +
            "Writing the `code` param (via setParams or addNode params) " +
            "auto-syncs the node's directive ports and compile-checks the source, exactly like " +
            "the in-app editor. The action's result then carries `codeSync` = { error, inputs, outputs }: a non-null " +
            "`error` is the compile/directive failure to fix; `inputs`/`outputs` are the rebuilt ports (stale wires " +
            'are pruned automatically). JavaScript nodes execute manually: trigger buttonKey "run" to execute, then ' +
            "read the result with the read_output tool (renderer2d outputs render to a visual there).",
        inputSchema: {
            type: "object",
            properties: {
                windowId: {
                    type: "string",
                    description: "Target window ID. Omit to use the active window.",
                },
                graphPath: {
                    type: "array",
                    items: { type: "string" },
                    description: "Target graph: omit/[] for the ROOT board; a chain of subgraph node ids to edit a subgraph interior. Non-live targets apply as one undoable step; view/async actions (setSelection, zoomToFit, triggerButton, duplicateNodes) need the user's current level.",
                },
                actions: {
                    type: "array",
                    description: "Array of mutation actions to apply in order.",
                    items: {
                        type: "object",
                        properties: {
                            action: {
                                type: "string",
                                enum: ["addNode", "removeNodes", "moveNodes", "setParams", "addConnection", "removeConnections", "setHidden", "setExported", "triggerButton", "zoomToFit", "renameNode", "resizeNode", "duplicateNodes", "setSelection", "convertToSubgraph", "exportOpenPorts", "layerAction"],
                            },
                            args: {
                                type: "object",
                                description: "triggerButton only: arguments for the pressed button, as its search_nodes entry describes (e.g. { path }).",
                            },
                        },
                        required: ["action"],
                    },
                },
            },
            required: ["actions"],
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean", description: "True only if every action succeeded." },
                results: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            index: { type: "number" },
                            action: { type: "string" },
                            success: { type: "boolean" },
                            id: { type: "string", description: "Created node/connection id, when applicable." },
                            ids: { type: "array", items: { type: "string" }, description: "Created node ids (duplicateNodes, exportOpenPorts)." },
                            warnings: { type: "array", items: { type: "string" }, description: "Non-fatal notes (convertToSubgraph, exportOpenPorts): e.g. a wire of a type no port can carry was dropped." },
                            error: { type: "string" },
                            completion: {
                                type: "object",
                                description: "Awaited triggerButton outcome: completed, timedOut?, elapsedMs, param? (watched param + new value), pipeline? (status + errors).",
                            },
                            codeSync: {
                                type: "object",
                                description: "After a `code` write on a script node: compile/directive error (null = clean) + the rebuilt directive ports.",
                                properties: {
                                    error: { type: ["string", "null"] },
                                    inputs: { type: "array", items: { type: "object" } },
                                    outputs: { type: "array", items: { type: "object" } },
                                },
                            },
                        },
                        required: ["index", "action", "success"],
                    },
                },
            },
            required: ["success", "results"],
        },
        annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult | Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        const actions = args.actions as GraphMutationAction[]
        if (!Array.isArray(actions) || actions.length === 0) {
            return errorResult("actions must be a non-empty array")
        }
        // Cap it; agents can split larger builds.
        if (actions.length > MAX_BATCH_ACTIONS) {
            return errorResult(`Too many actions: ${actions.length} (max ${MAX_BATCH_ACTIONS}). Split into multiple graph_action calls.`)
        }

        // Graph addressing: [] / omitted = the ROOT graph. When the target is
        // not the level the user is viewing, the batch routes through the
        // stored-graph applier (pure reducer + subgraph commit, one undoable
        // setGraph) instead of the live dispatch loop below.
        const graphPath = args.graphPath as string[] | undefined
        if (graphPath !== undefined && (!Array.isArray(graphPath) || graphPath.some(p => typeof p !== "string"))) {
            return errorResult("graphPath must be an array of subgraph node ids")
        }
        const targetPath = graphPath ?? []
        if (!pathsEqual(targetPath, ctx.getUserGraphPath(windowId))) {
            const rows = ctx.applyStoredGraphActions(windowId, targetPath, actions)
            return jsonResult({ success: rows.every(r => r.success), results: rows })
        }

        const createdIds = new Map<number, string>()
        const results: Array<{ index: number; action: string; success: boolean; undoSteps?: number; id?: string; ids?: string[]; warnings?: string[]; rect?: StoredActionRow["rect"]; error?: string; codeSync?: StoredActionRow["codeSync"]; completion?: Record<string, unknown> }> = []

        // Apply one action. Returns a Promise only for an awaited triggerButton
        // (the batch then runs on the async path and the transport defers the
        // HTTP response); everything else applies synchronously.
        const applyOne = (i: number): void | Promise<void> => {
            try {
                const refd = resolveBatchRefs(actions[i], createdIds) as GraphMutationAction

                // Reject misshapen actions before dispatch: a misplaced key can
                // otherwise HALF-succeed (addNode with top-level `code` creates
                // the node and silently drops the code).
                const shapeError = validateActionShape(refd as unknown as Record<string, unknown>)
                if (shapeError) {
                    results.push({ index: i, action: (refd as { action?: string }).action ?? "unknown", success: false, error: shapeError })
                    return
                }

                // A node named by its label, as `magerie picture` takes it.
                const level = ctx.levelNodes(windowId, targetPath)
                const named = level ? resolveNodeLabels({ nodes: level }, refd) : { ok: true as const, action: refd }
                if (!named.ok) {
                    results.push({ index: i, action: refd.action, success: false, error: named.error })
                    return
                }
                const raw = named.action

                // The graph verbs: decided in graphVerbs.ts, shared with stored
                // interiors and the board's rules.
                if (isGraphVerb(raw)) {
                    const row = ctx.applyGraphVerb(windowId, raw)
                    if (row.success && row.id !== undefined && createsReferable(raw.action)) createdIds.set(i, row.id)
                    results.push({ index: i, ...row })
                    return
                }

                switch (raw.action) {
                    case "triggerButton": {
                        if (raw.awaitCompletion) {
                            // Long-running press: resolve when the button's
                            // completion contract fires (or the timeout).
                            const timeoutMs = Math.min(Math.max(raw.timeoutSec ?? 120, 1), 300) * 1000
                            return ctx.triggerNodeButtonAndWait(windowId, raw.nodeId, raw.buttonKey, timeoutMs, raw.args).then(r => {
                                const { triggered, outcome, ...completion } = r
                                const told = triggered && outcome ? pressAnswer(ctx, windowId, raw.nodeId, outcome) : null
                                results.push({
                                    index: i, action: "triggerButton", success: triggered && (told?.success ?? true),
                                    ...(triggered
                                        ? { completion, ...(told?.error ? { error: told.error } : {}) }
                                        : { error: `Node not found or unknown buttonKey "${raw.buttonKey}" (valid keys: search_nodes catalog "buttons")` }),
                                })
                            })
                        }
                        const pressed = ctx.pressNodeButton(windowId, raw.nodeId, raw.buttonKey, raw.args)
                        const told = pressed.triggered && pressed.outcome ? pressAnswer(ctx, windowId, raw.nodeId, pressed.outcome) : null
                        results.push({
                            index: i, action: "triggerButton", success: pressed.triggered && (told?.success ?? true),
                            ...(pressed.triggered
                                ? (told?.error ? { error: told.error } : {})
                                : { error: `Node not found or unknown buttonKey "${raw.buttonKey}" (valid keys: search_nodes catalog "buttons")` }),
                        })
                        break
                    }
                    case "zoomToFit": {
                        const ok = ctx.frameNodes(windowId, raw.nodeIds)
                        results.push({ index: i, action: "zoomToFit", success: ok })
                        break
                    }
                    case "duplicateNodes": {
                        const ids = ctx.duplicateNodes(windowId, raw.nodeIds, raw.offset)
                        if (ids) {
                            results.push({ index: i, action: "duplicateNodes", success: true, ids })
                        } else {
                            results.push({ index: i, action: "duplicateNodes", success: false, error: "No matching nodes to duplicate" })
                        }
                        break
                    }
                    case "setSelection": {
                        const ok = ctx.setSelection(windowId, raw.nodeIds)
                        results.push({ index: i, action: "setSelection", success: ok, ...(ok ? {} : { error: "No graph bridge available" }) })
                        break
                    }
                    case "layerAction": {
                        const r = ctx.imageLayerAction(windowId, raw.nodeId, raw.op)
                        results.push(r.ok
                            ? { index: i, action: "layerAction", success: true, undoSteps: r.undoSteps }
                            : { index: i, action: "layerAction", success: false, error: r.error })
                        break
                    }
                    default: {
                        results.push({ index: i, action: (raw as { action: string }).action, success: false, error: "Unknown action type" })
                    }
                }
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e)
                const actionName = (actions[i] as { action?: string })?.action ?? "unknown"
                results.push({ index: i, action: actionName, success: false, error: msg })
            }
        }

        const finish = (): ToolCallResult => jsonResult({
            success: results.every(r => r.success),
            results,
        })

        // Fast path: nothing awaits, so the batch stays fully synchronous and
        // the transport responds inline (no socket parking).
        const needsAwait = actions.some(a =>
            (a as { action?: string; awaitCompletion?: boolean }).action === "triggerButton" &&
            (a as { awaitCompletion?: boolean }).awaitCompletion === true)
        if (!needsAwait) {
            for (let i = 0; i < actions.length; i++) {
                applyOne(i)
            }
            return finish()
        }

        // Awaited path: actions still run strictly in order; only awaited
        // triggerButton presses suspend the batch.
        return (async () => {
            for (let i = 0; i < actions.length; i++) {
                const pending = applyOne(i)
                if (pending) await pending
            }
            return finish()
        })()
    },
}

const readOutputTool: ToolHandler = {
    definition: {
        name: "read_output",
        title: "Read Node Output",
        description:
            "Read the cached output value of a node's port. " +
            "Node ids come from the magerie://window/{windowId}/graph resource (the board snapshot) or a subgraph's " +
            "inside (magerie://window/{windowId}/graph/{subgraphNodeId}): a node on the level the user is viewing, or " +
            "inside a subgraph below it, reads as the board's pass made it. A node on a level above or beside the " +
            "user's is not running while they are there, and returns type \"error\" saying so. " +
            "For image outputs: returns width, height, and an optional base64 JPEG thumbnail. " +
            "For renderer2d outputs (script draw recipes from JavaScript/Plot nodes): renders the recipe " +
            "offscreen at its declared //@resolution and the given `time`, and returns width, height, and a " +
            "thumbnail - no Renderer 2D node needs to be on the board. " +
            "For video outputs: returns a composition summary (size, fps, duration, track/clip counts, hasAudio) " +
            "PLUS a decoded frame thumbnail at the given `time` (video.frameTime says which time was captured; " +
            "the frame is the topmost clip's source frame - no multi-track compositing). Use the transport tool " +
            "to align what the user's Monitors show with the time you capture. " +
            "For imageArray outputs (a Flipbook's frames: pass portId \"out-frames\"; a Flipbook's default port is " +
            "out-video, empty until its video is rendered): returns the frame count and size, and ONE contact-sheet " +
            "image of the frames in a row-major grid (imageArray.columns wide, up to 36 frames). " +
            "For number outputs: returns the numeric value. " +
            "For color outputs: returns RGBA values (0-1) and hex string. " +
            "For text outputs: returns the string value. " +
            "The pipeline auto-executes after parameter changes, so outputs are usually current " +
            '(JavaScript nodes execute manually - trigger buttonKey "run" first). ' +
            "If the node hasn't executed yet, returns null.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: {
                    type: "string",
                    description: "Target window ID. Omit to use the active window.",
                },
                nodeId: {
                    type: "string",
                    description: "The node whose output to read.",
                },
                portId: {
                    type: "string",
                    description: 'Output port ID (e.g., "out-image"). Omit to read the first output port.',
                },
                thumbnailSize: {
                    type: "number",
                    description: "Max thumbnail dimension in pixels for image outputs. Default 256. Set to 0 to skip thumbnail.",
                },
                time: {
                    type: "number",
                    description: "Clock time in seconds at which to render a renderer2d recipe (animated scripts are pure functions of the clock) or decode a video frame. Default 0. Ignored for other output types.",
                },
            },
            required: ["nodeId"],
        },
        outputSchema: {
            type: "object",
            description: "An OutputSnapshot, or { output: null } when the node has no cached output.",
            properties: {
                nodeId: { type: "string" },
                portId: { type: ["string", "null"] },
                type: { type: "string", enum: ["image", "number", "vector2", "vector3", "vector4", "color", "text", "renderer2d", "video", "imageArray", "empty", "error"] },
                value: { type: "number" },
                text: { type: "string" },
                color: { type: "object" },
                vector: { type: "object" },
                image: {
                    type: "object",
                    description: "Populated for image outputs, renderer2d outputs (recipe rendered offscreen), and video outputs (frame decoded at `time`).",
                    properties: {
                        width: { type: "number" },
                        height: { type: "number" },
                        thumbnail: { type: "string", description: "Base64 image bytes." },
                        thumbnailMime: { type: "string" },
                    },
                },
                video: {
                    type: "object",
                    description: "Composition summary for video outputs. frameTime is set when a frame was decoded at `time` (see `image`).",
                    properties: {
                        width: { type: "number" },
                        height: { type: "number" },
                        fps: { type: "number" },
                        duration: { type: "number" },
                        trackCount: { type: "number" },
                        clipCount: { type: "number" },
                        hasAudio: { type: "boolean" },
                        frameTime: { type: "number" },
                    },
                },
                imageArray: {
                    type: "object",
                    description: "imageArray outputs: frameCount, width/height, per-frame holds; columns/shown describe the contact sheet in `image`.",
                    properties: {
                        width: { type: "number" },
                        height: { type: "number" },
                        frameCount: { type: "number" },
                        frames: { type: "array" },
                        columns: { type: "number" },
                        shown: { type: "number" },
                    },
                },
                error: { type: "string" },
                output: { type: "null" },
            },
        },
        annotations: {
            readOnlyHint: true,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult | Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        const nodeId = requireString(args, "nodeId")
        const portId = args.portId as string | undefined
        const thumbnailSize = typeof args.thumbnailSize === "number" ? args.thumbnailSize : 256
        const time = typeof args.time === "number" ? args.time : 0

        const build = (output: Awaited<ReturnType<MCPContext["getNodeOutput"]>>): ToolCallResult => {
            if (!output) {
                return jsonResult({ nodeId, portId: portId ?? null, output: null })
            }

            // The text leaves the base64 out: the image block carries it, and
            // a shell (/cli) prints text, where it was kilobytes of noise.
            const text = JSON.stringify(output, (key, value) => (key === "thumbnail" ? undefined : value), 2)
            const content: ContentBlock[] = [{ type: "text", text }]

            if (output.image?.thumbnail) {
                content.push({
                    type: "image",
                    data: output.image.thumbnail,
                    mimeType: output.image.thumbnailMime ?? "image/png",
                })
            }

            return {
                content,
                structuredContent: output as unknown as Record<string, unknown>,
            }
        }

        // Video frame captures decode asynchronously (native worker) — the
        // context then returns a Promise and the transport defers the HTTP
        // response. Every other output type stays fully synchronous.
        const output = ctx.getNodeOutput(windowId, nodeId, portId, thumbnailSize, time)
        return output instanceof Promise ? output.then(build) : build(output)
    },
}

const transportTool: ToolHandler = {
    definition: {
        name: "transport",
        title: "Playback Transport",
        description:
            "Control the board's playback clock: play, pause, seek to a time, step by frames, or read status. " +
            "This is the clock Time nodes and animated scripts sample, and the transport Video Monitors follow. " +
            "seek/step pause the clock, re-execute the pipeline deterministically at the new time, and park every " +
            "live Video Monitor session at the same time, so a subsequent read_output (including video frame " +
            "captures at `time`) agrees with what the user sees. " +
            "Every action returns { isPlaying, time, monitors } - `monitors` lists each Video Monitor session's own " +
            "playhead (native monitor seeks are coalesced, so a reading taken immediately after a seek may briefly lag). " +
            "Note: onFrame-stateful JavaScript nodes accumulate state per tick and are not pure functions of the " +
            "clock, so a seek re-runs them at the new time but cannot replay their history.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: {
                    type: "string",
                    description: "Target window ID. Omit to use the active window.",
                },
                action: {
                    type: "string",
                    enum: ["play", "pause", "seek", "step", "status"],
                    description: "play/pause the clock, seek to `time`, step by `frames`, or read status (no change).",
                },
                time: {
                    type: "number",
                    description: "seek only: target clock time in seconds (>= 0). Required for seek.",
                },
                frames: {
                    type: "number",
                    description: "step only: frames to advance (negative steps back). Default 1.",
                },
                fps: {
                    type: "number",
                    description: "step only: frame rate that defines one frame. Default 30.",
                },
            },
            required: ["action"],
        },
        outputSchema: {
            type: "object",
            properties: {
                isPlaying: { type: "boolean" },
                time: { type: "number", description: "Board clock in seconds." },
                monitors: {
                    type: "array",
                    description: "Live Video Monitor sessions: per-session playhead time, duration, playing, soundFailure (why its sound stopped for good) and frameFailure (why its picture could not be read; a seek or play tries again) when it has.",
                    items: {
                        type: "object",
                        properties: {
                            nodeId: { type: "string" },
                            time: { type: "number" },
                            duration: { type: "number" },
                            playing: { type: "boolean" },
                            soundFailure: { type: "string" },
                            frameFailure: { type: "string" },
                        },
                        required: ["nodeId", "time", "duration", "playing"],
                    },
                },
            },
            required: ["isPlaying", "time", "monitors"],
        },
        annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult | Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        const action = args.action
        if (action !== "play" && action !== "pause" && action !== "seek" && action !== "step" && action !== "status") {
            return errorResult(`Unknown transport action "${String(action)}" - expected play, pause, seek, step, or status.`)
        }
        // Untyped JSON callers: reject misshapen numerics loudly instead of
        // silently coercing (a seek without `time` would land at 0).
        if (action === "seek" && (typeof args.time !== "number" || !Number.isFinite(args.time) || args.time < 0)) {
            return errorResult("seek requires `time`: a finite number of seconds >= 0.")
        }
        if (args.frames !== undefined && (typeof args.frames !== "number" || !Number.isFinite(args.frames))) {
            return errorResult("`frames` must be a finite number (negative steps back).")
        }
        if (args.fps !== undefined && (typeof args.fps !== "number" || !Number.isFinite(args.fps) || args.fps <= 0)) {
            return errorResult("`fps` must be a finite number > 0.")
        }

        const outcome = ctx.transportAction(windowId, action, {
            time: args.time as number | undefined,
            frames: args.frames as number | undefined,
            fps: args.fps as number | undefined,
        })
        const build = (snap: Awaited<typeof outcome>): ToolCallResult =>
            snap
                ? jsonResult(snap as unknown as Record<string, unknown>)
                : errorResult(`Window not found: ${windowId}`)
        return outcome instanceof Promise ? outcome.then(build) : build(outcome)
    },
}

const searchNodesTool: ToolHandler = {
    definition: {
        name: "search_nodes",
        title: "Search Node Types",
        description:
            "Search the catalog of available node types. Use this to discover what nodes exist, " +
            "what parameters they accept (including custom-body params the auto-UI doesn't render), " +
            "and what buttons they expose (`buttons`: the valid buttonKeys for graph_action triggerButton) " +
            "before adding them to the graph with graph_action. " +
            "Filter by keyword, category, or port type compatibility. " +
            "Omit all filters to get the full catalog.",
        inputSchema: {
            type: "object",
            properties: {
                query: {
                    type: "string",
                    description: 'Keyword search across node names and descriptions (e.g., "blur", "color", "combine images").',
                },
                category: {
                    type: "string",
                    // Derived from the runtime catalogs so the filter enums can't
                    // drift from the real unions.
                    enum: [...NODE_CATEGORIES],
                    description: "Filter by node category.",
                },
                inputType: {
                    type: "string",
                    enum: [...PORT_TYPES],
                    description: "Filter to nodes that accept this input port type.",
                },
                outputType: {
                    type: "string",
                    enum: [...PORT_TYPES],
                    description: "Filter to nodes that produce this output port type.",
                },
            },
        },
        outputSchema: {
            type: "object",
            properties: {
                count: { type: "number" },
                nodes: { type: "array", items: { type: "object" }, description: "Matching node-catalog entries." },
            },
            required: ["count", "nodes"],
        },
        annotations: {
            readOnlyHint: true,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const results = ctx.searchNodes(
            args.query as string | undefined,
            args.category as string | undefined,
            args.inputType as string | undefined,
            args.outputType as string | undefined,
        )
        return jsonResult({ count: results.length, nodes: results })
    },
}

export const paintTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "paint",
        title: "Paint Strokes",
        description:
            "Draw brush strokes on an Image node, or on a Flipbook frame, through Magerie's real brush pipeline - the same path " +
            "a human stroke takes (brush dynamics, lasso masks, layer locks; each stroke is one undo entry). " +
            "READ the magerie://docs/paint-api resource before your first paint call: it documents the " +
            "coordinate contract, tools, and a worked example. " +
            "Coordinates are CANVAS PIXELS on the node's texture (origin top-left; the result reports texW/texH; " +
            "read_output also reports the node's dimensions). " +
            "Tools: brush (default), eraser, smudge. size is the brush RADIUS in canvas pixels. " +
            "color is \"#rrggbb\". Pressure (0-1, default 0.5) shapes dab size: effective radius = size x (0.3 + 0.7 x pressure) " +
            "with the default dynamics, so vary it along a stroke for organic lines. " +
            "EACH STROKE may override tool/size/color/opacity/spacing, so a multi-color, multi-tool drawing " +
            "fits in ONE call - no need to split calls just to change color. " +
            "FILLS: a stroke with fill: true treats its points as a CLOSED polygon and fills the interior " +
            "(outline + scan lines, generated server-side) - no hand-computed zigzags. Scan lines sit one brush radius apart, " +
            "so a bigger size fills a large region with fewer of them; the outline is drawn ON the points with the same brush, " +
            "so the fill spreads one radius past them (inset the points by size for an exact edge). " +
            "A stroke with flood: {x, y} runs the Color Drop flood fill from that canvas-pixel seed " +
            "(requires a color; respects region edges; threshold 0-1, default 0.15, raises edge crossing). " +
            "FLIPBOOKS: strokes land on the active frame. frame: \"new\" first adds a BLANK frame after the active one " +
            "and paints it (one extra undo entry); frame: <index> (0-based) switches to that frame and paints it. " +
            "So a Flipbook is drawn one paint call per frame. The result's frame says {index, count, added}. " +
            "Flood fill is refused on a Flipbook: use fill: true with the region's outline. " +
            "To see every frame, read_output the Flipbook with portId \"out-frames\". " +
            "Each fill / stroke is ONE undo entry however many engine strokes it expands to; the result's "
            + "undoEntries feeds undo_redo steps to revert the call; undo_redo takes at most 50 steps per call, so revert a bigger call in chunks. " +
            "The user watches the drawing only if the node is in view: call graph_action zoomToFit the node BEFORE painting (painting never moves the view). " +
            "In the running app strokes DRAW LIVE, one after another at about 1200 canvas px/s (each at least " +
            "0.15 s; a fill sweeps down in the time its outline would take; floods are instant), so the user watches them being drawn; " +
            "keep that live pace while a person watches (it is the point); pace: \"instant\" lands the whole call at once, for when " +
            "no one watches or the user asks for speed; speed changes the rate. The call returns after the " +
            "last stroke, complete, with a refreshed thumbnail of the painted node so you can see what you drew " +
            "without a second call. The output is final only then: a read_output sent mid-call can show the node as it was before the call. " +
            "If the user takes over mid-call (a press on the board or a node, or a held control such as a slider; a pan or zoom does not count) " +
            "you yield: the result says interrupted " +
            "and how many strokes landed. " +
            "Point cap: a LIVE call (the app's default) takes up to 10000 of YOUR points (polyline points and polygon vertices; " +
            "fill expansion does not count), so a whole traced drawing - hundreds of fills - fits in one call. An instant call " +
            "(pace: \"instant\", tests, headless) takes up to 2000 points with fill scan lines counted. Split anything bigger " +
            "across calls (state persists between calls). " +
            "A big drawing need not travel as an argument: write the strokes array to a .json file and pass its absolute path as " +
            "strokesFile instead of strokes (the file holds the array, or {\"strokes\": [...]}; same caps and rules). " +
            "Targets the graph level the user is viewing; fails while the user is mid-stroke. " +
            "Node ids come from the magerie://window/{windowId}/graph resource.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: {
                    type: "string",
                    description: "Target window ID. Omit to use the active window.",
                },
                nodeId: {
                    type: "string",
                    description: "The Image or Flipbook node to paint on.",
                },
                frame: {
                    type: ["string", "number"],
                    description: 'Flipbook only. "new": add a blank frame after the active one and paint it. A number: switch to that frame (0-based) and paint it. Omit to paint the active frame.',
                },
                tool: {
                    type: "string",
                    enum: ["brush", "eraser", "smudge"],
                    description: "Paint tool. Default brush.",
                },
                size: {
                    type: "number",
                    description: "Brush radius in canvas pixels. Defaults per tool (brush 12, eraser/smudge 30).",
                },
                color: {
                    type: "string",
                    description: 'Stroke color as "#rrggbb". Ignored by eraser/smudge.',
                },
                opacity: {
                    type: "number",
                    description: "Stroke opacity 0-1. Default: tool default.",
                },
                spacing: {
                    type: "number",
                    description: "Dab spacing as a fraction of brush diameter. Default 0.15.",
                },
                strokes: {
                    type: "array",
                    description: "Operations applied in order: a polyline stroke ({points}), a polygon fill ({points, fill: true}), or a flood fill ({flood: {x, y}, color}). Per-op tool/size/color/opacity/spacing override the call-level values. Required unless strokesFile.",
                    items: {
                        type: "object",
                        properties: {
                            points: {
                                type: "array",
                                description: "Polyline (or, with fill: true, closed-polygon) canvas-pixel points. Omit for flood ops.",
                                items: {
                                    type: "object",
                                    properties: {
                                        x: { type: "number" },
                                        y: { type: "number" },
                                        pressure: { type: "number", description: "0-1, default 0.5." },
                                        tiltX: { type: "number" },
                                        tiltY: { type: "number" },
                                    },
                                    required: ["x", "y"],
                                },
                            },
                            fill: { type: "boolean", description: "Treat points as a CLOSED polygon and fill its interior." },
                            flood: {
                                type: "object",
                                description: "Color Drop flood fill from this canvas-pixel seed (requires a color; no points).",
                                properties: { x: { type: "number" }, y: { type: "number" } },
                                required: ["x", "y"],
                            },
                            threshold: { type: "number", description: "flood only: barrier threshold 0-1 (default 0.15)." },
                            tool: { type: "string", enum: ["brush", "eraser", "smudge"], description: "Override the call-level tool for this stroke." },
                            size: { type: "number", description: "Override radius (canvas px) for this stroke." },
                            color: { type: "string", description: 'Override color ("#rrggbb") for this stroke.' },
                            opacity: { type: "number" },
                            spacing: { type: "number" },
                        },
                    },
                },
                strokesFile: {
                    type: "string",
                    description: 'Instead of strokes: absolute path to a .json file holding the strokes array (or {"strokes": [...]}). Same caps and validation as inline strokes.',
                },
                thumbnailSize: {
                    type: "number",
                    description: "Max dimension of the result thumbnail. Default 256. 0 skips it.",
                },
                pace: {
                    type: "string",
                    enum: ["live", "instant"],
                    description: "live (default in the app): strokes draw over frames and the call returns after the last one; keep it while a person watches. instant: the whole call lands at once.",
                },
                speed: {
                    type: "number",
                    description: "Live drawing speed along the path, canvas px per second. Default 1200.",
                },
            },
            required: ["nodeId"],
        },
        outputSchema: {
            type: "object",
            properties: {
                ok: { type: "boolean" },
                strokes: { type: "number" },
                points: { type: "number" },
                undoEntries: { type: "number", description: "Undo steps this call created; feed to undo_redo steps to revert it all." },
                texW: { type: "number", description: "Painted texture width (the request coordinate space)." },
                texH: { type: "number" },
                paced: { type: "boolean", description: "True when the strokes drew live over frames." },
                interrupted: { type: "boolean", description: "The user took over mid-call (a press on the board or a node, or a held control); only landed strokes were drawn." },
                landed: { type: "number", description: "Strokes that landed (paced calls)." },
                durationMs: { type: "number", description: "Paced calls: time the drawing took." },
                frame: {
                    type: "object",
                    description: "Flipbook calls: the frame painted (0-based index), the frame count after the call, and whether the call added it.",
                    properties: { index: { type: "number" }, count: { type: "number" }, added: { type: "boolean" } },
                },
            },
            required: ["ok"],
        },
        annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult | Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        requireString(args, "nodeId")
        const out = ctx.paintStrokes(windowId, args as unknown as PaintRequest)
        // Paced in the running app: the call answers after the last stroke
        // (the transport defers the HTTP response meanwhile).
        return out instanceof Promise ? out.then(paintToolResult) : paintToolResult(out)
    },
}

function paintToolResult(result: PaintResult): ToolCallResult {
    if (!result.ok) {
        return errorResult(result.error ?? "Paint failed.")
    }

    const summary: Record<string, unknown> = {
        ok: true, strokes: result.strokes, points: result.points,
        undoEntries: result.undoEntries,
        texW: result.texW, texH: result.texH,
        ...(result.paced ? { paced: true, landed: result.landed, durationMs: result.durationMs } : {}),
        ...(result.frame ? { frame: result.frame } : {}),
        ...(result.interrupted ? { interrupted: true, note: `The user took over: ${result.landed} of ${result.strokes} strokes landed. Ask before painting again; with no one to ask, stop and report what landed.` } : {}),
    }
    const content: ContentBlock[] = [{ type: "text", text: JSON.stringify(summary, null, 2) }]
    // Immediate visual feedback: the context thumbnails the LIVE session
    // composite post-stroke (the cached pipeline output lags the very
    // first stroke on a node).
    if (result.thumbnail) {
        content.push({
            type: "image",
            data: result.thumbnail,
            mimeType: result.thumbnailMime ?? "image/jpeg",
        })
    }

    return { content, structuredContent: summary }
}

const addPictureTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "add_picture",
        title: "Add a Picture from Pixels",
        description:
            "A new Image node holding the pixels given: rgba is the base64 of width * height * 4 bytes, straight " +
            "(not premultiplied) red, green, blue, alpha, row 0 the top of the picture. The picture is kept in the " +
            `document as a dropped file is. Up to ${PICTURE_PIXELS_MAX} pixels a side. For a picture worked out by rule, such as a ` +
            "texture painted from a mesh's bake maps (magerie://window/{windowId}/mesh/{nodeId}?bake); a file on disk goes through import_images.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                width: { type: "number", description: "Pixels across." },
                height: { type: "number", description: "Pixels down." },
                rgba: { type: "string", description: "Base64 of the bytes, 4 a pixel, row 0 the top." },
                position: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, description: "Position on the board. Omit for automatic placement on a visible board, or the origin without a view." },
                label: { type: "string", description: "Display label for the node." },
            },
            required: ["width", "height", "rgba"],
        },
        outputSchema: {
            type: "object",
            properties: { nodeId: { type: "string" }, width: { type: "number" }, height: { type: "number" } },
            required: ["nodeId", "width", "height"],
        },
        annotations: { readOnlyHint: false },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const { width, height } = args
        if (typeof width !== "number" || typeof height !== "number") return errorResult("width and height are numbers of pixels.")
        // An agent sends rgba as base64 text; a build script, as bytes (an
        // ArrayBuffer, through the script bridge: runScript.ts callTool).
        const bytes = args.rgba instanceof ArrayBuffer ? args.rgba : typeof args.rgba === "string" ? base64Decode(args.rgba) : null
        if (!bytes) return errorResult("rgba is the base64 of width * height * 4 bytes.")
        const position = args.position as { x: number; y: number } | undefined
        const made = ctx.addPicture(windowId, width, height, new Uint8Array(bytes), position, typeof args.label === "string" ? args.label : undefined)
        if ("error" in made) return errorResult(made.error)
        return jsonResult({ nodeId: made.nodeId, width, height })
    },
}

/** A press's answer to the agent, from what it did (ButtonPressOutcome):
 *  success only when it wrote. A dialog waits on a person and no file
 *  exists yet; it names the way an agent exports without one. */
function pressAnswer(ctx: MCPContext, windowId: string, nodeId: string, outcome: ButtonPressOutcome): { success: boolean; error?: string } {
    if (outcome.kind === "wrote") return { success: true }
    if (outcome.kind === "refused") return { success: false, error: outcome.message }
    const wired = ctx.getGraph(windowId)?.connections.find(c => c.toNodeId === nodeId && c.toPortId === `${nodeId}-in-image`)
    const instead = wired
        ? `call export_image with nodeId "${wired.fromNodeId}" (wired into its Image input) and a filePath`
        : "call export_image with the node whose picture you want and a filePath"
    return {
        success: false,
        error: `The press opened "${outcome.dialog}" on the person's screen and waits for them: no file is written until they answer it. To export without a person, ${instead}.`,
    }
}

const exportImageTool: ToolHandler = {
    definition: {
        name: "export_image",
        title: "Export Image",
        description:
            "Export a node's image output to a file on disk. " +
            "Supports PNG, JPEG, WebP, TIFF, and EXR (macOS only; Windows cannot write EXR yet). " +
            "The folder must exist: an export makes no folders. The answer says the size written (width, height). " +
            "Node ids come from the magerie://window/{windowId}/graph resource (the board snapshot).",
        inputSchema: {
            type: "object",
            properties: {
                windowId: {
                    type: "string",
                    description: "Target window ID. Omit to use the active window.",
                },
                nodeId: {
                    type: "string",
                    description: "The node whose output to export.",
                },
                filePath: {
                    type: "string",
                    description: `Destination file: an absolute path ending in ${EXPORT_EXTENSIONS}; any other ending is refused.`,
                },
                format: {
                    type: "string",
                    enum: [...EXPORT_FORMATS],
                    description: "Image format. Default: the file's extension. Given, it must agree with the extension.",
                },
                quality: {
                    type: "number",
                    description: "Quality 1-100 for lossy formats (JPEG, WebP). Default: 90.",
                },
            },
            required: ["nodeId", "filePath"],
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean" },
                filePath: { type: "string" },
                format: { type: "string" },
                width: { type: "number" },
                height: { type: "number" },
            },
            required: ["success"],
        },
        annotations: {
            readOnlyHint: false,
        },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        // A script's pixels (its rgba bytes through the bridge) in place of a node.
        if (args.rgba instanceof ArrayBuffer) return exportPixels(args, requireString(args, "filePath"))
        const given = requireString(args, "nodeId")
        const filePath = requireString(args, "filePath")
        const node = resolveNodeArg(ctx, windowId, given)
        if (!node.ok) return errorResult(node.error)
        if (!node.known) return errorResult(noSuchNode(given))
        const nodeId = node.id
        const never = noPictureOf(ctx, windowId, nodeId)
        if (never) return errorResult(never)
        const chosen = exportFormatFor(filePath, args.format)
        if ("error" in chosen) return errorResult(chosen.error)
        const format = chosen.format
        const quality = typeof args.quality === "number" ? args.quality : 90

        const result = ctx.exportNodeOutput(windowId, nodeId, filePath, format, quality)
        if (!result.success) {
            return errorResult(result.error ?? `Export failed for node "${nodeId}".`)
        }
        return jsonResult({ success: true, filePath, format, ...(result.width !== undefined ? { width: result.width, height: result.height } : {}) })
    },
}

/** A mesh call runs synchronously on the main thread: a bound, as graph_action's. */
const MAX_MESH_OPS = 100

const meshTool: ToolHandler = {
    changesBoard: true,
    definition: {
        name: "mesh",
        title: "Edit a Mesh",
        description:
            "Run ops on a Mesh node's 3D mesh (add one with graph_action addNode type \"mesh\": it starts as a 1 m Cube). " +
            "All the ops of one call are ONE undo step. A Mesh node wired from another's Mesh output (a Terrain, a body part) follows it until an edit; " +
            "an edit holds it: the edits are saved with the board, and a changed input waits (the answer's inputWaiting) until {op:\"takeInput\"} replaces the mesh with it (one undo step: undo brings the edits back). " +
            "Elements are named by stable ids, never indices: read them from " +
            "the resource magerie://window/{windowId}/mesh/{nodeId}?full. Units are metres, +Y up. Ops: " +
            "{op:\"primitive\", shape:\"cube\"|\"sphere\"|\"cylinder\"|\"cone\"|\"torus\"|\"plane\", settings?:{size,radius,height,tube,segments,rings,subdivisions}} " +
            "replaces the mesh, resting on the ground (its lowest point at y = 0, centred across x and z: a 1 m cube spans y 0 to 1); {op:\"transform\", verts?:[ids], translate:[x,y,z]} or {op:\"transform\", verts?, matrix:[16 numbers, column-major], pivot?} " +
            "moves the named vertices (none = the whole mesh, which keeps a primitive a primitive); {op:\"select\", verts?, edges?, faces?, mode?:\"set\"|\"add\"|\"remove\"} " +
            "changes the selection (no undo step): each kind takes ids or \"all\", edges also {loop: id} or {ring: id} (an id or an array); " +
            "{op:\"select\", grow|shrink|linked|invert: \"verts\"|\"edges\"|\"faces\"} changes that kind's selection; {op:\"clear\"} empties it; {op:\"import\", filePath:\"<absolute path>.glb\"} replaces the mesh with a binary glTF file's (every mesh of its scene, as triangles, corners at one place welded, UVs kept; a file Magerie wrote comes back with its quads and n-gons and its welds as they were; its first skin comes too, as the mesh's skeleton, weights and a clip an animation, each sampled a frame; its base colour picture becomes an Image node and a Material node wired into this node's material input, answered as picture and material, unless a material is wired in already). UVs: every primitive has them (a cube's side holds the whole picture; a sphere's and a cylinder's wall wrap it once), the modeling ops carry them, and {op:\"uv\", projection:\"box\"|\"cylinder\", faces?, size?, rect?, axis?} lays them out again: box takes each face from the side of a box it faces, cylinder wraps the faces round axis (\"x\"|\"y\"|\"z\", default y; u the angle, v along it); one picture every size metres (default 1), or rect:[u0,v0,u1,v1] fits the named faces together into that part of the picture (an atlas: one island a call); {op:\"pack\", faces?, rect?:[u0,v0,u1,v1], margin?, rotate?, density?} lays the UV islands out again in rect (default the whole picture), every island at the same size a metre, the largest that fits or density (the part of the picture's width a metre spans), margin (default 0.01) apart, turned a quarter where that packs tighter; its answer's packed: {islands, density, fill, skipped} says what it did (skipped: faces with no area in the picture, left alone; density times the sheet's pixels is texels a metre); {op:\"part\", part:n|\"new\", faces?, name?} sets the faces' part (a whole number, 0 until set, or \"new\" for the next free one; the Bake node's Part map shows it, elements and arrays read it back); {op:\"parts\", set?:[{part, name?, group?, variant?, visible?, locked?}], order?:[parts], merge?:{into, parts}, remove?:[parts], reset?:true, setDefault?:true} manages a model's pieces (reset: each shown as its default; setDefault: what shows now becomes the default, which the .glb export writes) (info's parts lists them: visible, locked, shownByDefault, faces, triangles, selected); one rule: an edit changes only shown, unlocked parts (a hidden part is kept and exported but never drawn, picked or edited; a locked one is drawn, never picked or edited); {op:\"select\", parts:[n]} selects those parts' faces; {op:\"shade\", smooth?:true|false, faces?, sharp?:[edges], soft?:[edges], angle?} draws faces smooth or flat (a primitive is flat but the sphere and torus) and marks hard edges inside smooth faces: sharp marks edges, soft unmarks, or angle (degrees) marks every edge whose two faces turn by more and unmarks the rest; a smooth corner takes the normals only of the faces it reaches without crossing a hard edge, in the picture and the .glb (elements' edges[].sharp reads them); {op:\"normals\", mode:\"radiate\"|\"lean\"|\"angle\"|\"clear\", from?, direction?, blend?, lift?, angle?, faces?} sets the corners' normals themselves, drawn over shade's (a game prop's rounded lighting on flat faces): radiate points each corner out from the point from (default the faces' middle), blend (0..1, default 1) of the way, plus lift up; lean tips them toward direction by blend; angle averages each corner over its vertex's faces within angle degrees (default 30); clear gives back shade's; each starts from what the corner draws now, so they stack; cuts, mirror, join, a whole-mesh transform and poses carry them, and shade smooth or flat on a face clears its; {op:\"primitive\", ..., add:true} adds the shape beside what is there and answers its ids; read them as faces[].uvs in ?full (u right, v up). Modeling (each selects what it made; ids that survive are kept): " +
            "Building from points (each adds beside what is there and answers the new ids in made): {op:\"build\", verts?:[[x,y,z]], faces:[[corner,...]], join?:[vertex ids], uvs?:[[[u,v],...]], smooth?} makes vertices and faces, a corner counting into verts from 0 then on into join (the mesh's own vertices, so new faces share edges with old ones), wound counter-clockwise from the front; " +
            "{op:\"loft\", rings:[ring, ring, ...], closed?:true, caps?:\"none\"|\"start\"|\"end\"|\"both\", loop?, skip?:[[gap,column]], flip?, mirror?, seam?:column, fan?:number|[start,end], rect?:[u0,v0,u1,v1], smooth?} skins quads through rings of equal length, a ring being points [[x,y,z],...] or ids of vertices the mesh has; loop joins the last ring to the first (a closed band), skip leaves quads out as holes (gap 0 between the first two rings, column 0 from a ring's first point), made.verts runs ring by ring, point by point; both take vertex layers as they build: weights (a skin's joints, [[joint,weight],...] with a joint its index in the skeleton or its name, an entry for each vertex of build or each ring of loft, where an entry is one list for the ring, a list a point, or null) and attributes ({name:[...]} of numbers the same way); {op:\"weights\", verts:[ids], weights} and {op:\"attribute\", name, verts:[ids], values} set them afterwards (one for all, or one each), the modeling ops carry them (a cut vertex blends its edge's two ends) and ?full reads them as verts[].weights and verts[].attributes; {op:\"skeleton\", joints:[{name, parent?, at:[x,y,z]}]} gives the mesh its joints (a parent named before its children, at the rest place in the mesh's space, no rest rotation; joints:[] removes it; one in use keeps its joints first and in order) and {op:\"clip\", name, fps?:30, loop?, markers?:{name:seconds}, rotations?:{joint:[[x,y,z,w],...]}, translations?:{joint:[[x,y,z],...]}} a clip on it (a key a frame, every track one length, a rotation relative to the joint's parent, a translation its place relative to its parent; the same name replaces, remove:true drops), both read back as the reply's mesh.skeleton and mesh.clips; {op:\"join\", from:\"<a Mesh node's id>\", joint?, at?:[x,y,z], turn?:[x,y,z,w], scale?} adds that node's mesh beside this one as its own piece under new ids, with its UVs, hard edges and named numbers (scaled, turned, then moved to at): with joint (a name or index) it is a thing carried, at measured from that joint's rest place and every vertex of it riding that joint alone; without, a piece with weights and a skeleton keeps them, joints matched by name; {op:\"shell\", by:\"<attribute>\", lift, at?:0.5, keep?:\"above\"|\"below\", taper?, part?, faces?} adds a second skin (hair, a beard) over where that vertex attribute is at or over at, cut along the line where it crosses, lifted lift metres along the normals (taper over 0 brings the rim down onto the skin; liftBy:\"<attribute>\" scales the lift a vertex; crossings:[[a,b,t],...] puts the cut between vertices a and b at t, 0 at a to 1 at b, where a rule finer than the mesh says), carrying weights, attributes and UVs, the mesh under it kept; closed rings face outward whichever way they are listed, UVs come with it (u round the ring from its first point, v along the skin by length, fitted into rect), made.faces runs ring by ring, column by column, then the caps. " +
            "{op:\"extrude\", faces, distance?} out along their mean normal; {op:\"inset\", faces, thickness?, depth?}; " +
            "{op:\"bevel\", edges, width} one segment, no open-border edges; {op:\"loopCut\", edge, cuts?, factor?:0..1} across the ring of quads; " +
            "{op:\"merge\", verts, at?:\"centre\"|\"distance\", distance?}; {op:\"bridge\", faces:[two]} or {op:\"bridge\", edges} of two open loops of one length; " +
            "{op:\"dissolve\", verts|edges|faces} merges the faces round them; {op:\"delete\", verts|edges|faces} and the faces using them. " +
            "{op:\"fill\", edges?} each closed loop of open-border edges a face (none: every hole); {op:\"flip\", faces} wound the other way; {op:\"duplicate\", faces} a copy apart from the mesh; {op:\"subdivide\", faces} quads round each face's middle; {op:\"connect\", edges|verts} an edge across each face with two of them; {op:\"knife\", path:[{edge, factor}|{vert}, ...]} a cut through each face two points in a row share; {op:\"edgeSlide\", edges, face, factor:0..0.98} the edges' vertices along their rails toward face. " +
            "Shaping (vertices move, UVs, parts, weights and hard edges stay): {op:\"shrinkFatten\", verts, distance} each vertex along its own normal (negative: in); {op:\"smooth\", verts, factor?:0.5, repeat?:1} toward the neighbours' middle without shrinking, borders and hard edges keeping their line; {op:\"relax\", verts, factor?, repeat?} the spacing evened within the surface, the shape kept; {op:\"vertexSlide\", verts, toward:[a neighbour each], factor:0..1} each vertex along its edge to that neighbour. " +
            "Soft selection: transform and shrinkFatten take soft:{radius:metres, falloff?:\"smooth\"|\"sphere\"|\"root\"|\"inverseSquare\"|\"sharp\"|\"linear\"|\"constant\", connected?:false} and move every vertex within radius of the named ones by a share (connected: measured along the edges). " +
            "Symmetry: transform and every modeling op take symmetry:\"x\"|\"y\"|\"z\" and run mirrored across that plane through the origin (a vertex's twin sits at its mirror; the twins of moved vertices follow, ones on the plane stay on it; an op runs again on the mirror of what it named, one step); {op:\"mirror\", axis?:\"x\", side?:\"+\"|\"-\", weld?:0.0001} keeps the faces on side, drops the rest and adds their mirror, welded on the plane (UVs, hard edges and seams copied, parts swapped by name, joints by name (LeftArm/RightArm, hand.L/hand.R, ThighL/ThighR, EXP_L1_/EXP_R1_) else by mirrored rest place (Head.01/Head.02); answers pairs {byName, byPosition, centre, unpaired, unpairedNames}, and a weight on an unpaired joint is copied as it is, said in the label); {op:\"symmetrize\", axis?:\"x\", side?:\"+\"|\"-\", snap?:0.001, faces?} is mirror for a mesh whose halves differ: vertices within snap of the plane put on it, faces across it cut along it, and with faces only those made whole (their border must run along vertices with twins); {op:\"select\", unpaired:\"verts\"|\"faces\", axis?:\"x\", tolerance?} selects where the sides differ (shown parts only; answers unpaired, places with no twin, and near, twins off by a hair); {op:\"snapSymmetry\", axis?:\"x\", tolerance?, hidden?:false} puts every near twin exactly on its mirror, moving vertices only (twins one to one, a mirror-named part first, then the nearest; the shown, unlocked parts only unless hidden; answers snapped and largest); symmetrize, select unpaired, snapSymmetry and trisToQuads pair by one rule: tolerance metres, default info's pairTolerance (0.0008 a metre of the mesh's size, about 1 mm on a 1.3 m body); {op:\"triangulate\", faces?} cuts faces of four corners or more into triangles. Each op's counts come back in results, in order. Read the mesh's health from ?check: shown parts only (&hidden=true for all), as held and welded across parts; &symmetry=x adds unpaired vertices, unpairedFaces and offPlane, centre points off the plane. " +
            "Weights: {op:\"paintWeights\", joint: id|name, verts, values: share|[share each]} sets one joint's share (0 to 1) of each vertex, its other joints scaled to fill the rest (none: the joint's parent takes it), one undo step; the 3D editor's weight brush lands as it with weights:[[[joint index, weight], ..] each] in place of values and twin: the mirrored joint's id. " +
            "Rig: {op:\"conformSkeleton\", template:{name?, joints, orient?, rotateOrder?, poses?}, map:{prefix?, joints:{templateJoint: bodyJoint | {at, weights?} | {between:[a,b], t?, weights?} | {weights} | null}, keep?:[bodyJoint | \"pattern*\" | {under:bodyJoint}]}, symmetric?:true, matchRest?:false} swaps the mesh's own skeleton (an imported one) for a skeleton template's (its file in assets/skeleton-templates, as is), placed on the body through the map (the right side from the left's entries, sides swapped), oriented, the weights moved across; its answer's conform reports the fit, the joints the map left unplaced, the weights lost, split and merged, the kept extra joints (keep: a face, tail or cloth chain held on to with its weights and motion) and the unnamed bones folded into their limb, grouped (the skeleton carries the template, its poses too when given; matchRest turns the body's limbs to the template's rest pose, skin and clips with them); read the result's weight faults from ?poses. " +
            "Joints (one undo step each; a joint is named by its id, from the mesh resource's skeleton; every field in magerie run --types mesh): " +
            "{op:\"addJoint\", name?, parent?:id, at:[x,y,z], mirror?:true}; {op:\"moveJoints\", joints:[ids], by:[x,y,z] | to:[x,y,z], children?:\"follow\"|\"stay\", mirror?}; " +
            "{op:\"renameJoint\", joint:id, name} (a joint with a twin across X stays a pair: given a name with a side, such as .L, .R, _l or _r, the twin takes the same name with the other side in the same op, " +
            "so renaming thigh.L to thigh_l makes thigh.R thigh_r; rename one joint of each pair, and the middle ones); {op:\"parentJoint\", joint:id, parent:id|null}; {op:\"jointMotion\", joint:id, motion:\"hinge\"|\"ball\", axis?:\"x\"|\"y\"|\"z\", min?, max?} sets how a joint may turn: a hinge about one axis of its orient frame, min and max in degrees (a desk lamp's elbow, a robot's wrist), a ball within [x,y,z] min and max; posing and IK hold the joint in it; {op:\"jointMotion\", joint:id, motion:\"ball\"} frees it; {op:\"bindParts\", parts?:[{part, joint:id|name}]} makes each submesh follow one joint whole, weight 1 (a lamp's arm, a robot's forearm; with no parts, every shown, unlocked submesh goes to the joint whose bone runs furthest inside it, answered in bindParts.parts with guessed); {op:\"removeJoints\", joints:[ids], mirror?}. " +
            "Weights, clips and controls follow a joint by its id, so a rename keeps them. To rename or edit a rig the mesh has, use these, not {op:\"skeleton\"}, which sets joints with no rest rotation. " +
            "Check Body: {op:\"checkBody\", profileFile:\"<absolute path>.json\" | profile:{..}, body?:\"m\", select?:\"<rule id>\"} measures the mesh against a profile, a standard as data (docs/design/check-body.md; Magerie ships assets/check-body/example-humanoid.json): groups of rules {id, check:<kind>, ..numbers}; no undo step; the answer's checkBody holds passed, failed, notChecked, each row (id, status pass|fail|notChecked, measured, line, count, kind, the first 64 offenders, note) and text, the report as lines; a kind this Magerie cannot measure says notChecked with the reason, never pass; body picks per-body targets ({m:1.8, f:1.7}); select sets the selection to that rule's offenders (answers selected); the skeleton templates the rules name are filled from assets/skeleton-templates or the profile's templateFile. " +
            "Stops at the first op that fails; the ones before it stay, as one step. " +
            "File out, last in a call (it is not an edit, so it comes after them): {op:\"export\", filePath:\"<absolute path>.glb\", thin?, attributes?:[names]} writes the mesh as binary glTF 2.0, the one model format Magerie writes (no FBX or OBJ; game engines and Blender import .glb) " +
            "(attributes: the named numbers to write a vertex, each as the custom attribute _NAME, a float, so a game can tell a merged mesh's parts apart) " +
            "(triangulated, as glTF holds only triangles; each primitive's extras.magerie.faces keeps the faces and welds for Magerie's own import; positions and normals, metres, +Y up, one plain material, the corners' UVs as TEXCOORD_0 when the mesh has them; with a skeleton and weights also JOINTS_0, WEIGHTS_0, a node a joint, a skin and an animation a clip with loop and markers in its extras, thin above 0 dropping keys their neighbours give back to within it). The reply's `exported` lists each file with its bytes, vertices and triangles, and for a skinned one its joints, clips, keys and unweighted vertices (they ride joint 0).",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                nodeId: { type: "string", description: "The Mesh node." },
                ops: {
                    type: "array",
                    items: { type: "object" },
                    description: `The ops, in order (at most ${MAX_MESH_OPS}). One op may be passed as \`op\` instead.`,
                },
                op: { type: "object", description: "A single op; the same as ops: [op]." },
            },
            required: ["nodeId"],
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean" },
                error: { type: "string" },
                opsApplied: { type: "number" },
                undoSteps: { type: "number", description: "1 when the call is an undo step, 0 for selections alone." },
                made: { type: "object", description: "New element ids by kind (verts, edges, faces) over every op." },
                results: { type: "array", items: { type: "object" }, description: "Each op that ran, in order: op, label and the counts it reports (trisToQuads quads {joined, left}, symmetrize {kept, mirrored, cut, snapped}, snapSymmetry snapped and largest in metres, pack, unwrap, triangulate, select unpaired)." },
                mesh: { type: "object", description: "Counts, bounds, content hash, selection and origin after the call." },
                exported: { type: "array", items: { type: "object" }, description: "Each file an export op wrote: filePath, bytes, vertices, triangles." },
            },
            required: ["success", "opsApplied", "undoSteps", "made"],
        },
        annotations: { readOnlyHint: false },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const nodeId = requireString(args, "nodeId")
        const raw = Array.isArray(args.ops) ? args.ops : args.op !== undefined ? [args.op] : null
        if (raw === null || raw.length === 0) return errorResult("Pass ops: [ ... ] (or one op as op).")
        if (raw.length > MAX_MESH_OPS) return errorResult(`At most ${MAX_MESH_OPS} ops in one call; this one has ${raw.length}.`)
        const bad = raw.findIndex(op => typeof op !== "object" || op === null || typeof (op as { op?: unknown }).op !== "string")
        if (bad >= 0) return errorResult(`Op ${bad} is not an object with a string "op".`)
        // Exports close a call: the edits are one undo step, then the files.
        const isExport = (op: unknown) => (op as { op: string }).op === "export"
        const firstExport = raw.findIndex(isExport)
        const edits = (firstExport < 0 ? raw : raw.slice(0, firstExport)) as MeshOp[]
        const exports = firstExport < 0 ? [] : raw.slice(firstExport) as Array<{ op: string; filePath?: unknown; thin?: unknown; attributes?: unknown }>
        const late = exports.findIndex(op => !isExport(op))
        if (late >= 0) return errorResult(`Op ${firstExport + late} (${exports[late].op}) comes after an export. An export writes the mesh as the call leaves it: put every edit before it.`)
        const noPath = exports.findIndex(op => typeof op.filePath !== "string" || op.filePath.length === 0)
        if (noPath >= 0) return errorResult(`Op ${firstExport + noPath} (export) needs filePath: an absolute path ending in .glb.`)

        const none: MeshEditResult = { success: true, opsApplied: 0, undoSteps: 0, made: { verts: [], edges: [], faces: [] }, results: [] }
        const result = edits.length > 0 ? ctx.editMesh(windowId, nodeId, edits) : none
        if (!result.success && result.opsApplied === 0) return errorResult(result.error ?? "The mesh edit failed.")
        if (!result.success || exports.length === 0) return jsonResult(result as unknown as Record<string, unknown>)
        const exported: Array<Record<string, unknown>> = []
        for (const [i, op] of exports.entries()) {
            const out = ctx.exportMesh(windowId, nodeId, op.filePath as string, typeof op.thin === "number" && op.thin > 0 ? op.thin : undefined,
                Array.isArray(op.attributes) ? op.attributes.filter((a): a is string => typeof a === "string") : undefined)
            if (!out.success) {
                const error = `Op ${firstExport + i} (export): ${out.error}`
                if (result.opsApplied === 0 && exported.length === 0) return errorResult(error)
                return jsonResult({ ...result, success: false, error, exported })
            }
            const { success: _ok, ...facts } = out
            exported.push(facts)
        }
        const read = result.mesh ? null : ctx.readMesh(windowId, nodeId)
        return jsonResult({ ...result, ...(read && !("error" in read) ? { mesh: read } : {}), exported })
    },
}

const quitAppTool: ToolHandler = {
    definition: {
        name: "quit_app",
        title: "Quit Headless Magerie",
        description:
            "Quit this Magerie, cleanly: its agent server closes and it leaves no runtime file behind. Only a " +
            "headless instance (started with `magerie start`) quits; a board in a person's window refuses. " +
            "Refused when the board has unsaved changes, unless save is true (saves to the document's own file " +
            "first; an untitled board needs save_document with a filePath) or discard is true. " +
            "The reply comes back before the process exits.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                save: { type: "boolean", description: "Save unsaved changes to the document's file first. Default false." },
                discard: { type: "boolean", description: "Quit without saving unsaved changes. Default false." },
            },
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean" },
                saved: { type: "string", description: "The file saved before quitting, when save ran." },
            },
            required: ["success"],
        },
        annotations: { readOnlyHint: false, destructiveHint: true },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
        const windowId = resolveWindowId(args, ctx)
        const result = ctx.quitApp(windowId, { save: args.save === true, discard: args.discard === true })
        if (!result.success) return errorResult(result.error ?? "Quit failed.")
        return jsonResult(result.saved ? { success: true, saved: result.saved } : { success: true })
    },
}

/** picture's default longest edge: enough to check colours, edges and
 *  layout, small enough for a client's image budget. */
const PICTURE_DEFAULT_SIZE = 1024
const PICTURE_MAX_SIZE = 4096

const pictureTool: ToolHandler = {
    definition: {
        name: "picture",
        title: "Picture of a Node's Output",
        description:
            "A lossless PNG of a node's output, to look at what it makes: an image port as it is, a renderer2d " +
            "recipe rendered offscreen, a video frame at `time`, an image array as one contact sheet (a Flipbook with no port asked: its drawn frames until its video is rendered), a Mesh node's " +
            "mesh from `view` (a square of `size` pixels, transparent behind). Scaled so the " +
            "longest edge is at most `size` (default 1024), never upscaled. For an image, width and height are the " +
            "node's output size and pictureWidth and pictureHeight the picture's own. Returns the image inline; with filePath " +
            "it writes the PNG there instead (hidden folders, system folders and app data are refused) and returns " +
            "the path. read_output's small JPEG thumbnail is the quicker glance; this is the one to check colours " +
            "and edges with. Node ids come from magerie://window/{windowId}/graph.",
        inputSchema: {
            type: "object",
            properties: {
                windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                nodeId: { type: "string", description: "The node whose output to picture: its id, or a label one node on the person's level has." },
                portId: { type: "string", description: "Output port ID. Omit for the first output port." },
                size: { type: "number", description: `Longest edge in pixels, 16-${PICTURE_MAX_SIZE}. Default ${PICTURE_DEFAULT_SIZE}.` },
                time: { type: "number", description: "Clock time in seconds for a renderer2d recipe or a video frame, or a Mesh node's place in its clip (only with clip: without one a mesh is drawn at rest). Default 0." },
                view: {
                    description: `A Mesh node only: where to look from. One of ${MESH_VIEWS.map(v => `"${v}"`).join(", ")} (iso, the default, is the framed three-quarter view; front to bottom are orthographic, front looking at the +Z side; uv is the UV layout: the material's picture, dimmed where no face uses it, with every face's outline over it and a mirrored face tinted), or a camera { yaw, pitch, distance, fovY, ortho, target } in degrees and metres, any member left out framed. The eye is distance metres from target: yaw 0 looks from +Z (as front), 90 from +X (as right), -90 from -X (as left), 180 from behind; pitch 90 looks down from above, -90 up from below; fovY is the height of the view in degrees (35 by default), and with ortho true the picture shows 2 x distance x tan(fovY / 2) metres top to bottom at the target. Leave distance out and the mesh is framed. A camera's frame member, a box { min: [x, y, z], max: [x, y, z] } in metres, aims it at the box and fits the box's outline as seen from that yaw and pitch, a twentieth to spare, straight on (orthographic) unless ortho is false, in place of target and distance: a part of the mesh alone, such as a head. The picture is the surface alone: what is selected is not marked.`,
                },
                wire: { type: "boolean", description: "A Mesh node only: every edge drawn as a line over the surface (the wireframe)." },
                oversample: { type: "number", description: `A Mesh node only: how many times the size the mesh is drawn at before the picture is averaged down, one of ${MESH_OVERSAMPLES.join(", ")} (default 2). For a small picture that must read cleanly, such as a 40 px head: size 40, oversample 8 draws 320 px and averages 8 by 8.` },
                checker: { type: "boolean", description: "A Mesh node only: a UV checker on the surface in place of the material's picture (8 by 8 cells, a hue a column, brighter up the picture, a dark notch in each cell's corner nearest UV 0,0), to see stretch, seams and mirrored islands. With view \"uv\" the checker is the sheet. Mac only so far: Windows draws the plain surface." },
                clip: { type: "string", description: "A Mesh node only: draw it posed, at `time` seconds (default 0) of this clip of its rig (the mesh resource lists its clips). The camera frames the pose; wire, checker and the views work as at rest." },
                light: { type: "string", description: `A Mesh node only: the named light to draw it under, as its views draw it with that Light row picked: one of ${MESH_LIGHTS.map(r => `"${r.id}"`).join(", ")} (studio, the default, is the editor's light; warm-noon a warm sun 55 degrees up over a cool sky ambient, the light clamped before the surface colour takes it).` },
                filePath: { type: "string", description: "Write the PNG here (an absolute path ending in .png) instead of returning it inline." },
            },
            required: ["nodeId"],
        },
        outputSchema: {
            type: "object",
            properties: {
                nodeId: { type: "string" },
                portId: { type: "string" },
                width: { type: "number", description: "The output's own width." },
                height: { type: "number", description: "The output's own height." },
                filePath: { type: "string", description: "Where the PNG went, with filePath." },
                camera: { type: "object", description: "A Mesh node: the camera the picture was drawn from." },
            },
        },
        annotations: { readOnlyHint: true },
    },

    handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult | Promise<ToolCallResult> {
        const windowId = resolveWindowId(args, ctx)
        const node = resolveNodeArg(ctx, windowId, requireString(args, "nodeId"))
        if (!node.ok) return errorResult(node.error)
        const nodeId = node.id
        const portId = args.portId as string | undefined
        const rawSize = typeof args.size === "number" && Number.isFinite(args.size) ? Math.round(args.size) : PICTURE_DEFAULT_SIZE
        const size = Math.min(PICTURE_MAX_SIZE, Math.max(16, rawSize))
        const time = typeof args.time === "number" ? args.time : 0
        const filePath = typeof args.filePath === "string" && args.filePath.length > 0 ? args.filePath : undefined
        if (filePath) {
            const check = access(filePath, "write", { extensions: ["png"] })
            if (!check.ok) return errorResult(check.error ?? "Path not allowed.")
        }

        const write = (data: string, facts: Record<string, unknown>, mime: string): ToolCallResult => {
            if (filePath) {
                const bytes = base64Decode(data)
                const written = bytes ? magerie.fs.writeFileBuffer(filePath, bytes) : null
                if (!written || !written.ok) return errorResult(`Could not write ${filePath}${written && !written.ok ? `: ${written.error.message}` : "."}`)
                return jsonResult({ ...facts, filePath })
            }
            return {
                content: [
                    { type: "text", text: JSON.stringify(facts, null, 2) },
                    { type: "image", data, mimeType: mime },
                ],
                structuredContent: facts,
            }
        }

        for (const key of ["wire", "checker"]) {
            if (args[key] !== undefined && typeof args[key] !== "boolean") return errorResult(`${key} is true or false.`)
        }
        if (args.clip !== undefined && (typeof args.clip !== "string" || args.clip.length === 0)) return errorResult("clip is a clip's name.")
        const pose = typeof args.clip === "string" ? { clip: args.clip, time } : {}
        if (args.oversample !== undefined && typeof args.oversample !== "number") return errorResult(`oversample is one of ${MESH_OVERSAMPLES.join(", ")}.`)
        const oversample = typeof args.oversample === "number" ? { oversample: args.oversample } : {}
        const named = args.light === undefined ? null : typeof args.light === "string" ? meshLightNamed(args.light) : undefined
        if (named === undefined) return errorResult(`light is one of ${meshLightIds().map(id => `"${id}"`).join(", ")}.`)
        const light = named ? { light: named } : {}
        const mesh = ctx.pictureMesh(windowId, nodeId, size, args.view, { wire: args.wire === true, checker: args.checker === true, ...pose, ...oversample, ...light })
        if (mesh) {
            if (!mesh.ok) return errorResult(mesh.error)
            return write(mesh.base64, { nodeId, portId: "out-mesh", width: mesh.width, height: mesh.height, camera: mesh.camera }, mesh.mime)
        }
        if (!node.known && args.view !== undefined) return errorResult(noSuchNode(nodeId))
        const never = noPictureOf(ctx, windowId, nodeId)
        if (never) return errorResult(never)
        if (args.view !== undefined) return errorResult(`view is for a Mesh node; node "${nodeId}" is not one. Leave view out to picture its output.`)
        if (args.clip !== undefined) return errorResult(`clip is for a Mesh node; node "${nodeId}" is not one.`)
        for (const key of ["wire", "checker"]) {
            if (args[key] === true) return errorResult(`${key} is for a Mesh node; node "${nodeId}" is not one.`)
        }
        if (args.oversample !== undefined) return errorResult(`oversample is for a Mesh node; node "${nodeId}" is not one.`)
        if (args.light !== undefined) return errorResult(`light is for a Mesh node; node "${nodeId}" is not one.`)

        const build = (output: Awaited<ReturnType<MCPContext["getNodeOutput"]>>): ToolCallResult => {
            if (!output && !node.known) return errorResult(noSuchNode(nodeId))
            if (!output) return errorResult(`Node "${nodeId}" has no output yet. Its pipeline runs after a change; read magerie://window/${windowId}/pipeline for its state.`)
            if (output.type === "error") return errorResult(output.error ?? `Node "${nodeId}" failed.`)
            const data = output.image?.thumbnail
            if (!data) {
                const empty = output.type === "empty" ? whyEmpty(ctx, windowId, nodeId) : null
                return errorResult(empty ?? `Node "${nodeId}" port "${output.portId}" is ${/^[aeiou]/.test(output.type) ? "an" : "a"} ${output.type} output, which has no picture. read_output reads its value.`)
            }
            // Both sizes, named: the node's output (width, height) and the
            // picture made from it, read off its own PNG header, so "size 512"
            // beside "width 1536" reads as what it is.
            const made = pngSize(data)
            const facts: Record<string, unknown> = {
                nodeId, portId: output.portId, width: output.image?.width, height: output.image?.height,
                ...(made ? { pictureWidth: made.width, pictureHeight: made.height } : {}),
            }
            return write(data, facts, output.image?.thumbnailMime ?? "image/png")
        }
        // A Flipbook's first port is its video, pictureless until rendered: with no
        // port asked, a picture of it means its drawn frames (cold run r1,
        // 3 Dec 2026: an agent's bare picture of the Flipbook it drew failed).
        // The facts name the port pictured.
        const orFrames = (first: Awaited<ReturnType<MCPContext["getNodeOutput"]>>): ToolCallResult | Promise<ToolCallResult> => {
            if (portId !== undefined || first?.image?.thumbnail || first?.type === "error" || ctx.getNodeSnapshot(windowId, nodeId)?.type !== "flipbook") return build(first)
            const frames = ctx.getNodeOutput(windowId, nodeId, "out-frames", size, time, "png")
            return frames instanceof Promise ? frames.then(build) : build(frames)
        }
        const output = ctx.getNodeOutput(windowId, nodeId, portId, size, time, "png")
        return output instanceof Promise ? output.then(orFrames) : orFrames(output)
    },
}

/** A base64 PNG's IHDR width and height, or null when it is not a PNG. */
function pngSize(base64: string): { width: number; height: number } | null {
    const buf = base64Decode(base64.slice(0, 44))
    const b = buf ? new Uint8Array(buf) : null
    if (!b || b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null
    const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0
    return { width: u32(16), height: u32(20) }
}

const runScriptTool = createRunScriptTool(() => getAllTools(), () => getAllResourceHandlers())

export function getAllTools(): ToolHandler[] {
    // The UI control group (ui_tree, ui_click, ...) exists only when the
    // native injection surface does: under --test, or a --dev-ui launch.
    // Production builds never advertise it (uiTools.ts).
    const ui = uiSurface() ? getUiTools() : []
    return [
        ...ui,
        graphActionTool,
        readOutputTool,
        transportTool,
        searchNodesTool,
        paintTool,
        importImagesTool,
        addPictureTool,
        undoRedoTool,
        exportImageTool,
        saveDocumentTool,
        newDocumentTool,
        renameBoardTool,
        workingSizeTool,
        openDocumentTool,
        quitAppTool,
        recoverDocumentTool,
        exportReplayTool,
        pictureTool,
        pictureSheetTool,
        meshTool,
        conformTool,
        retargetTool,
        sceneTool,
        sheetTool,
        runScriptTool,
        pictureBoardTool,
        waitTool,
        logsTool,
        changesTool,
        ...EXTENSION_TOOLS,
        // Dark until the api route is live (feedback/live.ts).
        ...(feedbackLive() ? [feedbackTool] : []),
        libraryTool,
    ]
}
