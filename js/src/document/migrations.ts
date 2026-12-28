import type { SchemaVersion, MagerieDocument } from "./types"
import { CURRENT_SCHEMA_VERSION } from "./types"

type MigrationFn = (doc: unknown) => unknown

interface Migration {
    from: SchemaVersion
    to: SchemaVersion
    migrate: MigrationFn
}

/** Everything but `schemaVersion` is opaque until migrated. */
interface RawDocument {
    schemaVersion?: SchemaVersion
    [key: string]: unknown
}

function asRawDocument(doc: unknown): RawDocument {
    return (doc ?? {}) as RawDocument
}

export function compareVersions(a: SchemaVersion, b: SchemaVersion): number {
    const [aMajor, aMinor, aPatch] = a.split(".").map(Number)
    const [bMajor, bMinor, bPatch] = b.split(".").map(Number)

    if (aMajor !== bMajor) return aMajor - bMajor
    if (aMinor !== bMinor) return aMinor - bMinor
    return aPatch - bPatch
}

export function isVersionLessThan(a: SchemaVersion, b: SchemaVersion): boolean {
    return compareVersions(a, b) < 0
}

function isVersionGreaterThan(a: SchemaVersion, b: SchemaVersion): boolean {
    return compareVersions(a, b) > 0
}

/**
 * In order, one version to the next. A new migration also bumps
 * CURRENT_SCHEMA_VERSION in types.ts. Major: breaking (renames, type changes);
 * minor: additive (new optional fields); patch: serialization fixes.
 */
const migrations: Migration[] = [
    {
        from: "2.0.0",
        to: "2.1.0",
        migrate: shaderStepVersionBump,
    },
    {
        from: "2.1.0",
        to: "2.2.0",
        migrate: markdownToRendererMigration,
    },
    {
        from: "2.2.0",
        to: "2.3.0",
        migrate: geometryToMaterialPreviewMigration,
    },
    {
        from: "2.3.0",
        to: "2.4.0",
        migrate: selectionGroupsToActionBarMigration,
    },
    {
        from: "2.4.0",
        to: "2.5.0",
        // Optional workspace.thumbnails (dropped at the next save since
        // 2026-10-19: nothing shows them).
        migrate: (doc: unknown): unknown => {
            const d = asRawDocument(doc)
            d.schemaVersion = "2.5.0"
            return d
        },
    },
    {
        from: "2.5.0",
        to: "2.6.0",
        // Timelapse recordings in segments (docs/archive/design/timelapse-segments-design.md);
        // a single-blob recording loads as before and converts on the next
        // save. The bump makes an older build refuse a 2.6.0 file instead of
        // misreading it.
        migrate: (doc: unknown): unknown => {
            const d = asRawDocument(doc)
            d.schemaVersion = "2.6.0"
            return d
        },
    },
    {
        from: "2.6.0",
        to: "2.7.0",
        // Timelapse manifest v4, which may hold masked patches (the changed
        // pixels only, docs/archive/design/timelapse-segments-design.md); a v3 recording
        // loads as before. The bump makes an older build refuse a 2.7.0 file
        // instead of opening it without its recording and saving over it.
        migrate: (doc: unknown): unknown => {
            const d = asRawDocument(doc)
            d.schemaVersion = "2.7.0"
            return d
        },
    },
    {
        from: "2.7.0",
        to: "2.8.0",
        // Mesh nodes, their meshes in `mesh` assets (docs/design/3d-mesh.md
        // section 5). The bump makes an older build refuse a 2.8.0 file
        // instead of opening it without its meshes and saving over them.
        migrate: (doc: unknown): unknown => {
            const d = asRawDocument(doc)
            d.schemaVersion = "2.8.0"
            return d
        },
    },
    {
        from: "2.8.0",
        to: "2.9.0",
        // Scene nodes, their scenes in `scene` assets
        // (docs/design/3d-scene-node.md 10.1). The bump makes an older build
        // refuse a 2.9.0 file instead of opening it without its scenes and
        // saving over them.
        migrate: (doc: unknown): unknown => {
            const d = asRawDocument(doc)
            d.schemaVersion = "2.9.0"
            return d
        },
    },
    {
        from: "2.9.0",
        to: "2.10.0",
        // Action Bar 2: `workspace.viewBars` (the editors' own bars) and the
        // `command` and `tool` slot kinds (docs/design/action-bar-2.md).
        // The bump makes an older build refuse the file instead of dropping
        // those slots and saving over them.
        migrate: (doc: unknown): unknown => {
            const d = asRawDocument(doc)
            d.schemaVersion = "2.10.0"
            return d
        },
    },
    {
        from: "2.10.0",
        to: "2.11.0",
        migrate: skeletonWireTurnMigration,
    },
]

// 2.0.0 -> 2.1.0: version only. The GLSL node it once split Shader into is
// gone (docs/archive/design/sl-node-design.md section 6), so a pre-2.1 `shader` node loads as
// an unknown node, like `glsl`.

function shaderStepVersionBump(rawDoc: unknown): unknown {
    const doc = asRawDocument(rawDoc)
    doc.schemaVersion = "2.1.0"
    return doc
}

interface DocNode {
    id: string
    type: string
    x: number
    y: number
    params?: Record<string, unknown>
    [key: string]: unknown
}

interface DocConnection {
    id: string
    fromNodeId: string
    fromPortId: string
    toNodeId: string
    toPortId: string
    [key: string]: unknown
}

// 2.1.0 -> 2.2.0: Markdown node -> Text + Markdown Renderer. The old node
// held its own `content` and `mode` and had no ports. For each `markdown`
// node, in every subgraph sidecar too:
//   - the Renderer REUSES THE SAME ID and position, so selections and
//     instanceOf references stay valid;
//   - a Text node 320 px to the left carries `params.content` as `text`;
//   - a connection `text.out-text -> markdown.in-text`;
//   - the renderer's `content` and `mode` are dropped.

function migrateGraphMarkdown(graph: { nodes?: DocNode[]; connections?: DocConnection[] }): void {
    if (!graph || !Array.isArray(graph.nodes)) return

    const nodes = graph.nodes
    const connections: DocConnection[] = Array.isArray(graph.connections) ? graph.connections : []

    const existingNodeIds = new Set(nodes.map(n => n.id))
    const allocTextId = (markdownId: string): string => {
        let candidate = `${markdownId}-text`
        let i = 1
        while (existingNodeIds.has(candidate)) {
            candidate = `${markdownId}-text-${i++}`
        }
        existingNodeIds.add(candidate)
        return candidate
    }

    const existingConnIds = new Set(connections.map(c => c.id))
    const allocConnId = (textId: string, markdownId: string): string => {
        let candidate = `conn-${textId}-${markdownId}-in-text`
        let i = 1
        while (existingConnIds.has(candidate)) {
            candidate = `conn-${textId}-${markdownId}-in-text-${i++}`
        }
        existingConnIds.add(candidate)
        return candidate
    }

    const newNodes: DocNode[] = []

    for (const node of nodes) {
        // Sidecars first, each in its own id namespace.
        const sidecar = (node as { subgraph?: { nodes?: DocNode[]; connections?: DocConnection[] } }).subgraph
        if (sidecar && Array.isArray(sidecar.nodes)) {
            migrateGraphMarkdown(sidecar)
        }

        if (node.type !== "markdown") {
            newNodes.push(node)
            continue
        }

        const params = (node.params ?? {}) as { content?: unknown }
        const content = typeof params.content === "string" ? params.content : ""

        const textId = allocTextId(node.id)
        const textNode: DocNode = {
            id: textId,
            type: "text",
            x: node.x - 320,
            y: node.y,
            params: { text: content },
        }

        const rendererNode: DocNode = {
            ...node,
            params: {},
        }

        newNodes.push(textNode, rendererNode)

        connections.push({
            id: allocConnId(textId, node.id),
            fromNodeId: textId,
            fromPortId: `${textId}-out-text`,
            toNodeId: node.id,
            toPortId: `${node.id}-in-text`,
        })
    }

    graph.nodes = newNodes
    graph.connections = connections
}

function markdownToRendererMigration(rawDoc: unknown): unknown {
    const doc = asRawDocument(rawDoc)
    const graph = doc.graph as { nodes?: DocNode[]; connections?: DocConnection[] } | undefined
    if (graph) {
        migrateGraphMarkdown(graph)
        doc.graph = graph
    }
    doc.schemaVersion = "2.2.0"
    return doc
}

// 2.2.0 -> 2.3.0: type `geometry` -> `materialPreview` (it was always a flat
// 2D lit preview). Same params, ports and render; sidecars too.

function migrateGraphGeometry(graph: { nodes?: DocNode[]; connections?: DocConnection[] }): void {
    if (!graph || !Array.isArray(graph.nodes)) return
    for (const node of graph.nodes) {
        const sidecar = (node as { subgraph?: { nodes?: DocNode[]; connections?: DocConnection[] } }).subgraph
        if (sidecar && Array.isArray(sidecar.nodes)) {
            migrateGraphGeometry(sidecar)
        }
        if (node.type === "geometry") {
            node.type = "materialPreview"
        }
    }
}

function geometryToMaterialPreviewMigration(rawDoc: unknown): unknown {
    const doc = asRawDocument(rawDoc)
    const graph = doc.graph as { nodes?: DocNode[]; connections?: DocConnection[] } | undefined
    if (graph) {
        migrateGraphGeometry(graph)
        doc.graph = graph
    }
    doc.schemaVersion = "2.3.0"
    return doc
}

// 2.3.0 -> 2.4.0: each `workspace.selectionGroups[d]` becomes a `nodeGroup`
// slot in `workspace.actionBar`. The old slots were indexed by digit; the bar
// runs left to right with slot 0 on key "1" and slot 9 on "0", so old index d
// goes to `d === 0 ? 9 : d - 1` and keeps its key. Only the root ever had
// groups (they were disabled in subgraphs), so no sidecar walk.

interface RawSelectionGroup {
    nodeIds?: unknown
    connectionIds?: unknown
    strokeIds?: unknown
}

function selectionGroupsToActionBarMigration(rawDoc: unknown): unknown {
    const doc = asRawDocument(rawDoc)
    const ws = doc.workspace as { selectionGroups?: unknown; actionBar?: unknown } | undefined
    if (ws && Array.isArray(ws.selectionGroups)) {
        const groups = ws.selectionGroups as (RawSelectionGroup | null)[]
        const slots: (Record<string, unknown> | null)[] = new Array(10).fill(null)
        for (let d = 0; d < 10 && d < groups.length; d++) {
            const g = groups[d]
            if (!g || typeof g !== "object") continue
            const newIndex = d === 0 ? 9 : d - 1
            slots[newIndex] = {
                kind: "nodeGroup",
                nodeIds: Array.isArray(g.nodeIds) ? g.nodeIds : [],
                connectionIds: Array.isArray(g.connectionIds) ? g.connectionIds : [],
                strokeIds: Array.isArray(g.strokeIds) ? g.strokeIds : [],
            }
        }
        ws.actionBar = { slots }
        delete ws.selectionGroups
        doc.workspace = ws
    }
    doc.schemaVersion = "2.4.0"
    return doc
}

// 2.10.0 -> 2.11.0: the Skeleton wire turned round
// (docs/design/3d-skeleton-wiring.md section 3), every level. Each
// `S.out-skeleton -> M.in-skeleton` becomes `M.out-mesh -> S.in-mesh-k` (k
// counting up in the old wires' order, the wire id kept); a worn M's wire into
// a Scene Object input becomes S's Character on the same input, and a second
// part of the same S into the same Scene loses its wire (the character holds
// it). Saved nodes carry their port lists, so the Skeleton's and the Mesh's are
// rewritten as 2.11.0 shapes them (frozen here, not read from the
// definitions). The .mmesh bytes are untouched: a worn mesh records its
// Skeleton node (`wornFrom`).

const SKELETON_TURN_MAX_MESHES = 16

interface DocPort {
    id: string
    name?: string
    type?: string
    [key: string]: unknown
}

/** A port id as the node's other ports hold theirs: node-prefixed or bare. */
function portIdLike(node: DocNode, local: string): string {
    const ports = [...((node.inputs as DocPort[] | undefined) ?? []), ...((node.outputs as DocPort[] | undefined) ?? [])]
    const bare = ports.length > 0 && ports.every(p => !p.id.startsWith(`${node.id}-`))
    return bare ? local : `${node.id}-${local}`
}

function localPort(nodeId: string, portId: string): string {
    return portId.startsWith(`${nodeId}-`) ? portId.slice(nodeId.length + 1) : portId
}

/** One past the highest wired `prefix<n>` input of the node, at most `max`. */
function grownCount(connections: DocConnection[], nodeId: string, prefix: string, max: number): number {
    let highest = 0
    for (const c of connections) {
        if (c.toNodeId !== nodeId) continue
        const m = new RegExp(`^${prefix}(\\d+)$`).exec(localPort(nodeId, c.toPortId))
        if (m) highest = Math.max(highest, Number(m[1]))
    }
    return Math.min(highest + 1, max)
}

function setCount(node: DocNode, key: string, count: number): void {
    const params = { ...(node.params ?? {}) }
    if (count > 1) params[key] = count
    else delete params[key]
    node.params = params
}

function turnSkeletonWires(graph: { nodes?: DocNode[]; connections?: DocConnection[] }): void {
    if (!graph || !Array.isArray(graph.nodes)) return
    for (const node of graph.nodes) {
        const sidecar = (node as { subgraph?: { nodes?: DocNode[]; connections?: DocConnection[] } }).subgraph
        if (sidecar && Array.isArray(sidecar.nodes)) turnSkeletonWires(sidecar)
    }
    const byId = new Map(graph.nodes.map(n => [n.id, n]))
    const typeOf = (id: string) => byId.get(id)?.type
    const connections = Array.isArray(graph.connections) ? graph.connections : []
    const wornBy = new Map<string, string>()
    const nextInput = new Map<string, number>()
    const touchedScenes = new Set<string>()
    const scenesTaken = new Set<string>()
    const out: DocConnection[] = []
    // Rule 1 first, so rule 2 knows every wearer whatever the wire order.
    for (const c of connections) {
        if (typeOf(c.fromNodeId) !== "skeleton" || typeOf(c.toNodeId) !== "mesh") continue
        if (localPort(c.fromNodeId, c.fromPortId) !== "out-skeleton" || localPort(c.toNodeId, c.toPortId) !== "in-skeleton") continue
        wornBy.set(c.toNodeId, c.fromNodeId)
    }
    for (const c of connections) {
        const isSkeletonWire = typeOf(c.fromNodeId) === "skeleton" && typeOf(c.toNodeId) === "mesh"
            && localPort(c.fromNodeId, c.fromPortId) === "out-skeleton" && localPort(c.toNodeId, c.toPortId) === "in-skeleton"
        if (isSkeletonWire) {
            const skeleton = byId.get(c.fromNodeId)!, mesh = byId.get(c.toNodeId)!
            const k = (nextInput.get(skeleton.id) ?? 0) + 1
            nextInput.set(skeleton.id, k)
            if (k > SKELETON_TURN_MAX_MESHES) continue
            out.push({ ...c, fromNodeId: mesh.id, fromPortId: portIdLike(mesh, "out-mesh"), toNodeId: skeleton.id, toPortId: portIdLike(skeleton, `in-mesh-${k}`) })
            continue
        }
        const skeletonId = wornBy.get(c.fromNodeId)
        const intoScene = skeletonId !== undefined && typeOf(c.toNodeId) === "scene"
            && localPort(c.fromNodeId, c.fromPortId) === "out-mesh" && /^in-object-\d+$/.test(localPort(c.toNodeId, c.toPortId))
        if (intoScene) {
            touchedScenes.add(c.toNodeId)
            const key = `${skeletonId}>${c.toNodeId}`
            if (scenesTaken.has(key)) continue
            scenesTaken.add(key)
            out.push({ ...c, fromNodeId: skeletonId, fromPortId: portIdLike(byId.get(skeletonId)!, "out-skeleton") })
            continue
        }
        out.push(c)
    }
    if (Array.isArray(graph.connections)) graph.connections = out
    for (const node of graph.nodes) {
        if (node.type === "skeleton") {
            const inputs: DocPort[] = []
            for (let n = 1; n <= SKELETON_TURN_MAX_MESHES; n++) {
                inputs.push({ id: portIdLike(node, `in-mesh-${n}`), name: `Mesh ${n}`, type: "mesh", ...(n > 1 ? { visibleWhen: { param: "meshes", min: n } } : {}) })
            }
            node.inputs = inputs
            node.outputs = [{ id: portIdLike(node, "out-skeleton"), name: "Character", type: "skeleton" }]
            setCount(node, "meshes", grownCount(out, node.id, "in-mesh-", SKELETON_TURN_MAX_MESHES))
        } else if (node.type === "mesh" && Array.isArray(node.inputs)) {
            node.inputs = (node.inputs as DocPort[]).filter(p => localPort(node.id, p.id) !== "in-skeleton")
        } else if (node.type === "scene" && touchedScenes.has(node.id)) {
            setCount(node, "objects", grownCount(out, node.id, "in-object-", 16))
        }
    }
}

function skeletonWireTurnMigration(rawDoc: unknown): unknown {
    const doc = asRawDocument(rawDoc)
    const graph = doc.graph as { nodes?: DocNode[]; connections?: DocConnection[] } | undefined
    if (graph) turnSkeletonWires(graph)
    doc.schemaVersion = "2.11.0"
    return doc
}

function findMigrationPath(
    from: SchemaVersion,
    to: SchemaVersion
): Migration[] {
    const path: Migration[] = []
    let currentVersion = from

    while (compareVersions(currentVersion, to) < 0) {
        const migration = migrations.find(m => m.from === currentVersion)
        if (!migration) {
            throw new Error(
                `No migration path from ${currentVersion} to ${to}. ` +
                `Document may be from a newer version of Magerie.`
            )
        }
        path.push(migration)
        currentVersion = migration.to
    }

    return path
}

/** Throws when no path exists or the document is newer. */
export function migrateDocument(
    doc: unknown,
    targetVersion: SchemaVersion = CURRENT_SCHEMA_VERSION
): MagerieDocument {
    const raw = asRawDocument(doc)

    if (!raw.schemaVersion) {
        throw new Error("Document is missing schemaVersion field")
    }

    const docVersion = raw.schemaVersion

    if (isVersionGreaterThan(docVersion, targetVersion)) {
        throw new Error(
            `Document version ${docVersion} is newer than supported version ${targetVersion}. ` +
            `Please update Magerie to open this document.`
        )
    }

    if (compareVersions(docVersion, targetVersion) === 0) {
        return raw as unknown as MagerieDocument
    }

    const migrationPath = findMigrationPath(docVersion, targetVersion)
    let result = doc

    for (const migration of migrationPath) {
        result = migration.migrate(result)
    }

    return result as MagerieDocument
}

/** Empty when valid. */
export function validateDocument(doc: unknown): string[] {
    const errors: string[] = []

    if (!doc) {
        errors.push("Document is null or undefined")
        return errors
    }

    if (typeof doc !== "object") {
        errors.push("Document must be an object")
        return errors
    }

    const raw = doc as RawDocument

    if (!raw.schemaVersion) {
        errors.push("Missing required field: schemaVersion")
    } else if (!/^\d+\.\d+\.\d+$/.test(raw.schemaVersion)) {
        errors.push(`Invalid schemaVersion format: ${raw.schemaVersion}`)
    }

    const meta = raw.meta as { name?: unknown; createdAt?: unknown; modifiedAt?: unknown } | undefined
    if (!meta) {
        errors.push("Missing required field: meta")
    } else {
        if (!meta.name) errors.push("Missing required field: meta.name")
        if (!meta.createdAt) errors.push("Missing required field: meta.createdAt")
        if (!meta.modifiedAt) errors.push("Missing required field: meta.modifiedAt")
    }

    const graph = raw.graph as { nodes?: unknown; connections?: unknown } | undefined
    if (!graph) {
        errors.push("Missing required field: graph")
    } else {
        if (!Array.isArray(graph.nodes)) {
            errors.push("graph.nodes must be an array")
        }
        if (!Array.isArray(graph.connections)) {
            errors.push("graph.connections must be an array")
        }
    }

    if (!Array.isArray(raw.assets)) {
        errors.push("assets must be an array")
    }

    return errors
}
