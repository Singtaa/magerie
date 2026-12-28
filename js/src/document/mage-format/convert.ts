// Per-node migration on load: openDocumentCore (../io.ts) runs it after the
// schema migration (migrateDocument).

import type { MagerieDocument } from "../types"
import type { NodeRegistryReader } from "../../node-types"
import { migrateWiredNode, insertWireConverters } from "../wiredParamMigration"
import { renameFormerPortIds } from "../formerPortIds"
import { foldFormerNodeTypes } from "../formerNodeTypes"
import { setGrowingInputCounts } from "../growingInputCounts"
import type { PendingWireConverters, WiredMigrationLevel, WiredMigrationShape } from "../wiredParamMigration"

// Old node type names in old .mage files.
const TYPE_ALIASES: Record<string, string> = {
    "imageInput": "image",
    "canvas": "noise",
    "ticker": "time",
}

function resolveNodeType(type: string): string {
    return TYPE_ALIASES[type] ?? type
}

/** Rolls each node's params forward and flags types this build lacks
 *  (`_unknownType`). Returns the warnings. */
export function migrateDocumentNodes(doc: MagerieDocument, registry: NodeRegistryReader): string[] {
    const warnings: string[] = []
    migrateNodeList(
        {
            nodes: doc.graph.nodes as unknown as Array<Record<string, unknown>>,
            connections: doc.graph.connections as unknown as Array<Record<string, unknown>>,
        },
        registry,
        warnings,
        { missingVersionIsV1: true, where: "", shape: "document" },
    )
    return warnings
}

/** `missingVersionIsV1`: a top-level node without `paramsVersion` is v1. A
 *  sidecar interior node without one was saved before sidecars stored it,
 *  by a build with current-shaped params, so it means "current": assuming v1
 *  re-runs non-idempotent chains (brush v1->v2 rewrites sizeMin/Max from a
 *  `dynamicSize` field current params lack) and corrupts them. */
function migrateNodeList(
    level: WiredMigrationLevel,
    registry: NodeRegistryReader,
    warnings: string[],
    opts: { missingVersionIsV1: boolean; where: string; shape: WiredMigrationShape },
): void {
    // Converters are inserted once every node at this level is done.
    const pending: PendingWireConverters[] = []
    for (const node of level.nodes) node.type = resolveNodeType(node.type as string)
    // First: every later step reads the type a node has now.
    for (const f of foldFormerNodeTypes(level.nodes, level.connections, registry)) {
        warnings.push(`Loaded node "${f.id}" (${f.from}) as ${f.to}: ${f.from} was folded into it${opts.where}`)
    }
    // Before the wired param migration: it finds wires by the ids ports have now.
    const renamed = renameFormerPortIds(level.nodes, level.connections, registry)
    if (renamed > 0) {
        warnings.push(`Moved ${renamed} wire end(s) from renamed ports to their ids now${opts.where}`)
    }
    for (const node of [...level.nodes]) {
        const type = node.type as string

        if (!registry.has(type)) {
            node._unknownType = true
            warnings.push(
                `Unknown node type "${type}" (node "${node.id}")${opts.where} - preserved as-is`
            )
        } else {
            const def = registry.get(type)!
            const currentVersion = def.paramsVersion ?? 1
            const savedVersion =
                (node.paramsVersion as number | undefined) ??
                (opts.missingVersionIsV1 ? 1 : currentVersion)

            if (savedVersion < currentVersion && def.migrateParams) {
                const oldParams = node.params as Record<string, unknown>
                const migratedParams = migrateWiredNode(
                    def, savedVersion, String(node.id), oldParams,
                    def.migrateParams(savedVersion, { ...oldParams }), level.connections, pending,
                )
                const defaults = (def.getMigrationDefaults?.() ?? def.getDefaultParams()) as Record<string, unknown>
                node.params = { ...defaults, ...migratedParams }
                node.paramsVersion = currentVersion
                warnings.push(
                    `Migrated node "${node.id}" (${type}) params from v${savedVersion} to v${currentVersion}${opts.where}`
                )
            }
        }

        // Even when this node's type is unknown: interiors have their own.
        const sidecar = node.subgraph as { nodes?: unknown; connections?: unknown; layout?: unknown } | undefined
        if (sidecar && Array.isArray(sidecar.nodes)) {
            // No wires, nothing to convert: an empty list, not written back.
            migrateNodeList(
                {
                    nodes: sidecar.nodes as Array<Record<string, unknown>>,
                    connections: (Array.isArray(sidecar.connections) ? sidecar.connections : []) as Array<Record<string, unknown>>,
                    layout: sidecar.layout as WiredMigrationLevel["layout"],
                },
                registry,
                warnings,
                { missingVersionIsV1: false, where: `${opts.where} [in subgraph "${node.id}"]`, shape: "stored" },
            )
        }
    }

    const inserted = insertWireConverters(level, pending, registry, opts.shape)
    if (inserted > 0) {
        warnings.push(`Inserted ${inserted} converter node(s) on wires whose meaning changed${opts.where}`)
    }
    // After the param migration, which may write an old count: every wired
    // input shown.
    setGrowingInputCounts(level.nodes, level.connections, registry)
}
