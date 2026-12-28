// Video bytes never enter the `.mage` (js/src/video/README.md), so on another
// machine, or after footage moved, `sourcePath` params point at nothing. Each
// Video Proxy checks only itself, and only once rendered; this scans the whole
// graph on open so one relink can fix them all.
//
// `sourceGuid` cannot find a moved file: it is minted at drop time and says
// nothing about the bytes or name. It only makes a relink carry to every clip
// of that source (js/src/video/timelineOps.ts). Matching is by basename in a
// folder the user picks; grouping is by `sourcePath`, since two drops of one
// file get different guids.
//
// Every level (#894): a proxy inside a Subgraph is reported and relinked
// too, its entry carrying the path to it.

import type { Graph } from "../graph-model"
import { forEachLevel } from "../graph-model"
import type { MissingMediaEntry, MissingMediaReport } from "./types"

interface ProxyParamsShape {
    sourcePath?: unknown
    sourceGuid?: unknown
    proxyKey?: unknown
    proxyRef?: unknown
}

/** Either separator. */
export function baseName(path: string): string {
    const parts = path.split(/[\\/]/)
    return parts[parts.length - 1] ?? path
}

/** `exists` and `cachedProxy` are injected, not `magerie.fs` / the cache, so
 *  the scan stays pure. `cachedProxy(key)`: this machine's cache holds it. */
export function scanMissingMedia(
    graph: Graph,
    exists: (path: string) => boolean,
    cachedProxy: (key: string) => boolean = () => false,
): MissingMediaReport {
    const missing: MissingMediaEntry[] = []
    const proxyOnly: MissingMediaEntry[] = []
    let totalSources = 0

    forEachLevel(graph, (level, path) => {
        for (const node of level.nodes) {
            if (node.type !== "videoProxy") continue
            const params = (node.params ?? {}) as ProxyParamsShape
            const sourcePath = typeof params.sourcePath === "string" ? params.sourcePath : ""
            // An un-probed proxy is empty, not broken.
            if (!sourcePath) continue
            totalSources++
            if (exists(sourcePath)) continue

            const entry: MissingMediaEntry = {
                nodeId: node.id,
                path: [...path],
                label: node.label || "Video Proxy",
                sourcePath,
                fileName: baseName(sourcePath),
                sourceGuid: typeof params.sourceGuid === "string" ? params.sourceGuid : "",
                playableFromProxy: (typeof params.proxyKey === "string" && params.proxyKey.length > 0 && cachedProxy(params.proxyKey))
                    || (typeof params.proxyRef === "string" && params.proxyRef.length > 0),
            }
            if (entry.playableFromProxy) proxyOnly.push(entry)
            else missing.push(entry)
        }
    })

    return { missing, proxyOnly, totalSources }
}

/** Proxy-only entries alone do not count. */
export function hasMissingMedia(report: MissingMediaReport): boolean {
    return report.missing.length > 0
}

export function describeMissingMedia(report: MissingMediaReport): string {
    const n = report.missing.length
    const of = report.totalSources
    const head = n === 1
        ? `1 of ${of} video sources is missing.`
        : `${n} of ${of} video sources are missing.`
    if (report.proxyOnly.length === 0) return head
    const p = report.proxyOnly.length
    return `${head} ${p} more ${p === 1 ? "plays" : "play"} from optimized media.`
}

/** nodeId -> new path, by basename. `listDir` returns file names. */
export function resolveRelinkCandidates(
    entries: readonly MissingMediaEntry[],
    folder: string,
    listDir: (dir: string) => string[],
    join: (dir: string, name: string) => string,
): Map<string, string> {
    const out = new Map<string, string>()
    if (entries.length === 0) return out
    const present = new Set(listDir(folder))
    for (const e of entries) {
        if (present.has(e.fileName)) out.set(e.nodeId, join(folder, e.fileName))
    }
    return out
}
