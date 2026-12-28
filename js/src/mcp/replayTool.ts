// export_replay: a headless Magerie opened on a take (.mgr) writes the
// take's video, stepped a frame at a time at the take's own pace, never the
// wall's (docs/design/record-mode.md, "Headless export"). `magerie
// export-take` starts the headless app at the take's size and calls it.
// Not in tools.ts, whose size is capped.

import type { ToolHandler, ToolCallResult, MCPContext } from "./types"
import { access } from "./pathPolicy"
import { exportReplay, exportSettings, exportAvailable, replayWindow } from "../record"
import { jsonResult, errorResult } from "./toolResults"

export const exportReplayTool: ToolHandler = {
    // The replay changes the board, as the take's person did: no agent sign in the video.
    changesBoard: false,
    definition: {
        name: "export_replay",
        title: "Export the Take's Video",
        description:
            "Write the open take's replay to an .mp4, the whole take from its start: the board as it played, at the size " +
            "Magerie was started at (`magerie export-take` starts it at the take's). Only in a headless Magerie opened " +
            "on a .mgr; it plays the take a frame at a time, so the video is the take's length however long it takes. " +
            "The reply comes when the file is written. The file goes in `folder` (default Movies/Magerie Takes) named " +
            "after the take, never over another.",
        inputSchema: {
            type: "object",
            properties: {
                folder: { type: "string", description: "Absolute folder for the .mp4. Default: Magerie Takes in Movies." },
                fps: { type: "number", enum: [60, 30], description: "Frames a second. Default 60." },
                cursor: { type: "boolean", description: "Draw the take's cursor into the frames. Default true." },
                keys: { type: "boolean", description: "Draw the keys pressed into the frames. Default true." },
            },
        },
        outputSchema: {
            type: "object",
            properties: {
                success: { type: "boolean" },
                path: { type: "string", description: "The .mp4 written." },
                endedBy: { type: "string", description: "\"end\" when the take played to its end." },
            },
            required: ["success"],
        },
        annotations: { readOnlyHint: false, destructiveHint: false },
    },

    async handle(args: Record<string, unknown>, ctx: MCPContext): Promise<ToolCallResult> {
        if (!ctx.isHeadless()) return errorResult("export_replay runs in a headless Magerie: `magerie export-take <take.mgr>`. In a window, Export is on the replay's card.")
        if (!replayWindow()) return errorResult("No take is open: start Magerie on a .mgr (`magerie export-take <take.mgr>`).")
        if (!exportAvailable()) return errorResult("Export is not available in this build.")
        const base = exportSettings()
        const folder = typeof args.folder === "string" && args.folder ? args.folder : base.folder
        const check = access(magerie.fs.join(folder, "take.mp4"), "write", { extensions: ["mp4"] })
        if (!check.ok) return errorResult(check.error ?? "That folder is not allowed.")
        const fps = args.fps === 30 ? 30 : 60
        const result = await exportReplay({
            size: base.size,
            fps,
            cursor: args.cursor !== false,
            keys: args.keys !== false,
            folder,
        })
        if (!result.ok) return errorResult(result.error)
        return jsonResult({ success: true, path: result.path, endedBy: result.endedBy })
    },
}
