// `magerie library` (docs/develop-your-own-tool.md Part 7, item 6): what the
// brush picker and the Library offer, from the libraries the app has loaded:
// each item's kind, name and the file it comes from. It answers "did the
// brush I saved land?" without a screenshot.

import type { Graph } from "../graph-model"
import { LIBRARY_ASSET_TYPES, buildDocumentAssetRegistry } from "../library"
import type { LibraryAssetMeta, LibraryRegistry } from "../library"
import { getMalSingleton } from "../mal"
import { USER_LIBRARY_FILE_EXT, getUserLibraryDir, getUserLibrarySingletons } from "../user-library"
import type { MCPContext, ToolCallResult, ToolHandler } from "./types"
import { errorResult } from "./toolResults"

type Source = "doc" | "mal" | "userLib"

/** The Omni Library's section names (node-graph/OmniAssetsTab.tsx). */
const SOURCE_LABELS: Record<Source, string> = { doc: "In Document", mal: "Magerie Library", userLib: "User Library" }

/** The brush picker shows the document's brushes and the Magerie Library's;
 *  a User Library brush is dragged in from the Library. */
const inPicker = (source: Source, meta: LibraryAssetMeta) => meta.type === "brush" && source !== "userLib"

interface Section {
    source: Source
    label: string
    file: string
    items: Array<{ kind: string; name: string; id: string; brushPicker: boolean }>
}

/** A library's file by its real path, as a shell can open it. */
const realPath = (path: string) => magerie.fs.exists(path) ? magerie.fs.resolve(path) : path

function section(source: Source, file: string, registry: LibraryRegistry): Section {
    return {
        source, label: SOURCE_LABELS[source], file: source === "doc" ? file : realPath(file),
        items: registry.list().map(m => ({ kind: m.type, name: m.label, id: m.id, brushPicker: inPicker(source, m) })),
    }
}

/** What the libraries the app has loaded offer, in words and as data. */
function describeLibrary(board: { graph: Graph; file: string | null } | null): { text: string; data: Record<string, unknown> } {
    const sections: Section[] = []
    if (board) sections.push(section("doc", board.file ?? "this board, not saved yet", buildDocumentAssetRegistry(board.graph, null)))
    const mal = getMalSingleton()
    if (mal) sections.push(section("mal", mal.sourcePath, mal))
    const userLibs = getUserLibrarySingletons()
    for (const lib of userLibs) sections.push(section("userLib", lib.sourcePath, lib))

    // A library file the app has not loaded: it reads the folder at start.
    const folder = getUserLibraryDir()
    const loaded = new Set(userLibs.map(l => magerie.fs.resolve(l.sourcePath)))
    const listing = folder ? magerie.fs.readDir(folder) : null
    const notLoaded = listing?.ok
        ? listing.value.filter(e => !e.isDirectory && e.name.endsWith(USER_LIBRARY_FILE_EXT)).map(e => magerie.fs.join(folder!, e.name)).filter(p => !loaded.has(magerie.fs.resolve(p)))
        : []
    // An asset node left unexported is in neither.
    const unexported = (board?.graph.nodes ?? []).filter(n => (LIBRARY_ASSET_TYPES as readonly string[]).includes(n.type) && !n.exported).map(n => ({ kind: n.type, name: n.label ?? n.id }))

    const lines: string[] = []
    for (const s of sections) {
        lines.push(`${s.label} (${s.file}):`)
        if (s.items.length === 0) lines.push("  nothing exported")
        for (const i of s.items) lines.push(`  ${i.kind.padEnd(8)} ${i.name}${i.brushPicker ? "  (brush picker too)" : ""}`)
    }
    if (unexported.length > 0) lines.push(`Not exported, so neither shows them: ${unexported.map(u => `${u.kind} "${u.name}"`).join(", ")}. Each one's Export switch puts it in.`)
    for (const p of notLoaded) lines.push(`Not loaded yet: ${p}. Magerie reads the User Library folder when it starts.`)
    if (!folder) lines.push("No User Library folder here.")
    return {
        text: lines.join("\n"),
        data: { sections, unexported, notLoaded, userLibraryFolder: folder },
    }
}

export const libraryTool: ToolHandler = {
    definition: {
        name: "library",
        title: "The Library",
        description:
            "What the brush picker and the Library offer: the open board's exported assets (In Document), the " +
            "Magerie Library, and each User Library file, as the app has loaded them. Each item's kind (brush, image, " +
            "subgraph), its name, the file it comes from, and whether the brush picker shows it (the board's brushes " +
            "and the Magerie Library's; a User Library brush is dragged in from the Library). Also the asset nodes left " +
            "unexported, and a User Library file the app has not loaded yet.",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: true },
    },
    handle(_args, ctx: MCPContext): ToolCallResult {
        try {
            const { text, data } = describeLibrary(ctx.documentBoard?.() ?? null)
            return { content: [{ type: "text", text }], structuredContent: data }
        } catch (e) {
            return errorResult(`library: ${e instanceof Error ? e.message : String(e)}`)
        }
    },
}
