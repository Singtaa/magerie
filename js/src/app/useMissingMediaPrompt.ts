// One message and one folder pick at open, only when something is missing.
// MATCHING IS BY NAME: `sourceGuid` is minted at drop and says nothing about
// the file; the basename is what survives a move (document/missingMedia.ts).

import { useCallback } from "react"
import {
    describeMissingMedia,
    resolveRelinkCandidates,
    type MissingMediaEntry,
    type MissingMediaReport,
} from "../document"
import type { MissingMediaPromptDeps } from "./types"

/** A moved footage folder keeps its shape; the bound stops a mis-click on a
 *  home directory scanning everything. */
const RELINK_SEARCH_MAX_DEPTH = 4

/** From the walk, not joined: `namesUnder` flattens subdirectories. */
function pathsByName(folder: string): Map<string, string> {
    const out = new Map<string, string>()
    const res = magerie.fs?.readDir(folder, { recursive: true, maxDepth: RELINK_SEARCH_MAX_DEPTH })
    if (!res || !res.ok) return out
    for (const e of res.value) {
        // First match wins: no basis to prefer a deeper duplicate.
        if (e.isFile && !out.has(e.name)) out.set(e.name, e.path)
    }
    return out
}

export function useMissingMediaPrompt(deps: MissingMediaPromptDeps) {
    const { relinkNodes } = deps

    const runFolderRelink = useCallback((entries: readonly MissingMediaEntry[]) => {
        magerie.dialog.showOpenDialog(
            {
                title: "Choose the folder containing the missing files",
                directory: true,
            },
            (paths) => {
                const folder = paths[0]
                if (!folder) return
                const byName = pathsByName(folder)
                const found = resolveRelinkCandidates(
                    entries,
                    folder,
                    () => [...byName.keys()],
                    (_dir, name) => byName.get(name) ?? "",
                )
                const byId = new Map(entries.map(e => [e.nodeId, e]))
                const relinks: Array<{ path: string[]; nodeId: string; sourcePath: string }> = []
                for (const [nodeId, newPath] of found) {
                    const entry = byId.get(nodeId)
                    if (newPath && entry) relinks.push({ path: entry.path, nodeId, sourcePath: newPath })
                }
                // What was written, not what matched: a node gone since the
                // open is still missing.
                const n = relinks.length > 0 ? relinkNodes(relinks) : 0
                const missed = entries.length - n
                magerie.dialog.showAlert({
                    title: n > 0 ? "Relinked" : "Nothing Found",
                    message: n === 0
                        ? "None of the missing files are in that folder."
                        : missed === 0
                            ? `Relinked ${n} ${n === 1 ? "source" : "sources"}.`
                            : `Relinked ${n} of ${entries.length}. ${missed} still missing.`,
                    buttons: ["OK"],
                }, () => {})
            },
        )
    }, [relinkNodes])

    return useCallback((report: MissingMediaReport) => {
        const shown = report.missing.slice(0, 5).map(e => e.fileName)
        const rest = report.missing.length - shown.length
        const list = rest > 0 ? `${shown.join(", ")} and ${rest} more` : shown.join(", ")
        magerie.dialog.showAlert(
            {
                title: "Missing Media",
                message: `${describeMissingMedia(report)}\n\n${list}`,
                buttons: ["Relink...", "Later"],
            },
            (index) => {
                if (index === 0) runFolderRelink(report.missing)
            },
        )
    }, [runFolderRelink])
}
