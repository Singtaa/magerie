// Which Magerie this is. Several can run at once (a dev build beside the real
// one, two windows' processes), so an agent that finds a port, or reads the
// board, is told which one it reached. The same three facts the runtime file
// carries (app=, version=, pid=, src/core/runtime/AgentRuntimeFile.h), for GET /
// and magerie://windows, plus where its native output goes (logPath, #1079),
// so a live watch reads the right file without guessing.

import type { MagerieInstance } from "./types"

/** A path the native side put in the environment, or null. */
function envPath(name: string): string | null {
    const m = typeof magerie !== "undefined" ? magerie : undefined
    const v = typeof m?.getenv === "function" ? m.getenv(name) : ""
    return v ? v : null
}

export function currentInstance(): MagerieInstance {
    const m = typeof magerie !== "undefined" ? magerie : undefined
    const pid = typeof m?.mcp?.getPid === "function" ? m.mcp.getPid() : 0
    const windowId = typeof m?.mcp?.getWindowId === "function" ? m.mcp.getWindowId() : ""
    return {
        app: "Magerie",
        version: typeof m?.version === "string" ? m.version : null,
        pid: pid > 0 ? pid : null,
        windowId: windowId ? windowId : null,
        logPath: envPath("MAGERIE_SESSION_LOG") ?? envPath("MAGERIE_TEST_LOG"),
    }
}

/** "Magerie 0.1.31 (pid 4242)", leaving out what the build lacks. */
export function instanceLabel(i: MagerieInstance = currentInstance()): string {
    return i.app + (i.version ? ` ${i.version}` : "") + (i.pid ? ` (pid ${i.pid})` : "")
}

/** "4242/w2": what `magerie list` and `--target` call this window. */
export function targetId(i: MagerieInstance = currentInstance()): string {
    if (!i.pid) return i.windowId ?? ""
    return i.windowId ? `${i.pid}/${i.windowId}` : String(i.pid)
}
