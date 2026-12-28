// @census nodes
// A node's param default is written twice: `parameters.<key>.default` in the
// schema, and again in a hand-written `getDefaultParams()`. The schema copy is
// also the fallback for a key a saved node lacks AND the baseline for a
// collapsible section header's "modified" dot (`groupHoldsModifiedParams`), so
// when the two drift apart a fresh node reads as modified (every new Noise
// node's Output header did: schema `aspect` "stretch", new node "square"), or
// a loaded node silently fills a key with a value no fresh node has (#690).
//
// The old "consistent with parameter schema" test in node-definitions only
// checked that a present key was not undefined. This one compares every key,
// over every REGISTERED node (not a hand list), against an explicit allowlist
// of intentional differences, each with its reason. HEALTH_REPORT 2026-09-30 H2.
//
// Two rules it applies on top:
// - A `button` param is an action, not a stored value, so it has no default.
// - A node whose fresh params are a curated PRESET declares
//   getMigrationDefaults() (the neutral params), and
//   its schema defaults must match THOSE: the Brush node opens on the Pencil
//   recipe, but a saved node missing a key must fill it neutrally (#690).

import { describe, test, expect } from "./framework"
import { getNodeRegistry } from "../src/nodes"

/** `type.key` -> why the schema default and the fresh-node value differ on
 *  purpose. Keep this short: every entry is a place the two sources of truth
 *  disagree by design. */
const INTENTIONAL: Record<string, string> = {
    "noise.aspect":
        "Schema holds the LEGACY behaviour so a node saved before Aspect existed displays what it " +
        "renders (stretch); new nodes are stamped square (#455 round 4). The modified dot uses the " +
        "fresh value, so this no longer dots a new node.",
    "particles.bgColor":
        "New nodes and Reset are black; a SAVED node missing the key fills " +
        "transparent from getMigrationDefaults, the look it was made with before black became the " +
        "default (particles.test.tsx, the old-board test).",
    "noise.scaleY":
        "Absent means Scale Y follows Scale until the user unlocks it; stamping the schema's 8 would " +
        "pin it at 8 once Scale moves (definition.ts scaleY resolution).",
    "brush.pixelShape":
        "Absent means Off (the antialiased stamp): fresh nodes, every recipe and every shipped brush " +
        "carry no pixelShape, so library brushes compare key by key with their recipes and the " +
        "dab-oracle inputs stay put; the schema's Off is what the Pixel select shows (docs/brush-pixel.md).",
    "bake.slot":
        "Schema holds the LEGACY behaviour (All: every face in one layout) so a Bake saved before Slot " +
        "existed displays what it bakes; new nodes are stamped the first slot, the right picture on a " +
        "many-slot mesh (#1264, nodes/3d/bake/README.md).",
}

/** The params a node's schema defaults must equal: the neutral migration
 *  defaults when the node declares them, otherwise the fresh params. */
function baselineFor(node: { getDefaultParams(): unknown; getMigrationDefaults?(): unknown }): Record<string, unknown> {
    return (node.getMigrationDefaults?.() ?? node.getDefaultParams()) as Record<string, unknown>
}

function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b)
}

describe("node defaults: schema default matches getDefaultParams (every registered node)", () => {
    const nodes = getNodeRegistry().getAll()

    test("the registry is populated (liveness)", () => {
        expect(nodes.length).toBeGreaterThan(50)
    })

    test("every schema default equals the fresh-node value, or is allowlisted", () => {
        const drift: string[] = []
        for (const node of nodes) {
            const fresh = baselineFor(node)
            for (const [key, param] of Object.entries(node.parameters ?? {})) {
                const id = `${node.type}.${key}`
                if (INTENTIONAL[id]) continue
                if ((param as { type?: string }).type === "button") continue
                const schemaDefault = (param as { default?: unknown }).default
                if (!(key in fresh)) {
                    drift.push(`${id}: missing from getDefaultParams (schema ${JSON.stringify(schemaDefault)})`)
                } else if (!same(fresh[key], schemaDefault)) {
                    drift.push(`${id}: schema ${JSON.stringify(schemaDefault)} vs new node ${JSON.stringify(fresh[key])}`)
                }
            }
        }
        expect(drift.join("\n")).toBe("")
    })

    test("a preset node (getMigrationDefaults) really does open on its preset (liveness for the rule)", () => {
        const brush = getNodeRegistry().get("brush")
        expect(!!brush?.getMigrationDefaults).toBe(true)
        const fresh = brush!.getDefaultParams() as unknown as Record<string, unknown>
        const neutral = brush!.getMigrationDefaults!() as Record<string, unknown>
        expect(same(fresh.spacing, neutral.spacing)).toBe(false)
    })

    test("every allowlist entry still names a real, still-differing key", () => {
        const stale: string[] = []
        for (const id of Object.keys(INTENTIONAL)) {
            const dot = id.indexOf(".")
            const node = getNodeRegistry().get(id.slice(0, dot))
            const key = id.slice(dot + 1)
            const param = node?.parameters?.[key] as { default?: unknown } | undefined
            if (!node || !param) { stale.push(`${id}: no such node param`); continue }
            const fresh = baselineFor(node)
            if (key in fresh && same(fresh[key], param.default)) stale.push(`${id}: no longer differs`)
        }
        expect(stale.join("\n")).toBe("")
    })
})
