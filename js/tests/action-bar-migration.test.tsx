// Tests the 2.3.0 -> 2.4.0 migration that folds workspace.selectionGroups into
// the per-graph Action Bar (workspace.actionBar) as nodeGroup slots, with the
// digit -> WoW-order index remap (old slot d -> new index d - 1, 0 last,
// i.e. d === 0 ? 9 : d - 1) so a group recalled by key "d" stays on key "d".

import { describe, test, expect } from "./framework"
import { migrateDocument, CURRENT_SCHEMA_VERSION } from "../src/document"

describe("selectionGroups -> actionBar migration (2.3.0 -> 2.4.0)", () => {
    test("each selection group becomes a nodeGroup slot at its remapped index", () => {
        const doc = {
            schemaVersion: "2.3.0" as const,
            graph: { nodes: [], connections: [] },
            workspace: {
                selectionGroups: [
                    { nodeIds: ["zero"], connectionIds: [], strokeIds: [] },        // key "0" -> slot 9
                    { nodeIds: ["one"], connectionIds: ["c"], strokeIds: ["s"] },   // key "1" -> slot 0
                    null,
                    { nodeIds: ["three"], connectionIds: [], strokeIds: [] },       // key "3" -> slot 2
                ],
            },
        }

        const migrated = migrateDocument(doc) as {
            schemaVersion: string
            workspace: { actionBar: { slots: Array<Record<string, unknown> | null> }; selectionGroups?: unknown }
        }
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)

        const slots = migrated.workspace.actionBar.slots
        expect(slots).toHaveLength(10)
        expect(slots[0]).toEqual({ kind: "nodeGroup", nodeIds: ["one"], connectionIds: ["c"], strokeIds: ["s"] })
        expect(slots[2]).toEqual({ kind: "nodeGroup", nodeIds: ["three"], connectionIds: [], strokeIds: [] })
        expect(slots[9]).toEqual({ kind: "nodeGroup", nodeIds: ["zero"], connectionIds: [], strokeIds: [] })
        // Slot 1 (key "2") had no group.
        expect(slots[1]).toBeNull()
        // Legacy field is removed.
        expect(migrated.workspace.selectionGroups).toBeUndefined()
    })

    test("missing strokeIds backfill to []", () => {
        const doc = {
            schemaVersion: "2.3.0" as const,
            graph: { nodes: [], connections: [] },
            workspace: { selectionGroups: [null, { nodeIds: ["a"], connectionIds: [] }] },
        }
        const migrated = migrateDocument(doc) as {
            workspace: { actionBar: { slots: Array<Record<string, unknown> | null> } }
        }
        expect(migrated.workspace.actionBar.slots[0]).toEqual({
            kind: "nodeGroup",
            nodeIds: ["a"],
            connectionIds: [],
            strokeIds: [],
        })
    })

    test("a 2.3.0 doc with no selection groups just stamps the version", () => {
        const doc = {
            schemaVersion: "2.3.0" as const,
            graph: { nodes: [], connections: [] },
            workspace: { brushSlots: [null, "p"] },
        }
        const migrated = migrateDocument(doc) as {
            schemaVersion: string
            workspace: { actionBar?: unknown; brushSlots?: unknown }
        }
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
        expect(migrated.workspace.actionBar).toBeUndefined()
        expect(migrated.workspace.brushSlots).toEqual([null, "p"])
    })

    test("a 2.3.0 doc with no workspace migrates cleanly", () => {
        const doc = {
            schemaVersion: "2.3.0" as const,
            graph: { nodes: [], connections: [] },
        }
        const migrated = migrateDocument(doc) as { schemaVersion: string }
        expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    })
})
