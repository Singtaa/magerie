// Library plumbing — typed AssetRef + cross-doc parsing
//
// Unit tests for the small string-parsing layer that recognizes which
// library a ref points at. Adding User Library (issue #75) extends the
// surface here; these tests pin the contract so the migration doesn't
// silently change behavior.

import { describe, test, expect } from "./framework"
import { parseAssetRefString, parseRef, refToString } from "../src/assets"
import type { AssetRef } from "../src/assets"
import { isCrossDocRef } from "../src/graph-model"
import { dedupePresetsByNodeId } from "../src/brush-library"
import type { BrushPreset } from "../src/brush-library"

describe("parseAssetRefString — accepts legacy + typed forms", () => {
    test("legacy assets/<id> parses as embedded", () => {
        const ref = parseAssetRefString("assets/import-abc.png")
        expect(ref?.kind).toBe("embedded")
        if (ref?.kind === "embedded") {
            expect(ref.id).toBe("import-abc.png")
        }
    })

    test("typed embedded:<id> parses as embedded", () => {
        const ref = parseAssetRefString("embedded:import-abc.png")
        expect(ref?.kind).toBe("embedded")
        if (ref?.kind === "embedded") {
            expect(ref.id).toBe("import-abc.png")
        }
    })

    test("mal:<id> parses as mal", () => {
        const ref = parseAssetRefString("mal:brush-charcoal-v1")
        expect(ref?.kind).toBe("mal")
        if (ref?.kind === "mal") {
            expect(ref.id).toBe("brush-charcoal-v1")
        }
    })

    test("userLib:<libId>|<id> parses as userLib", () => {
        const ref = parseAssetRefString("userLib:mybrushes|brush-xyz")
        expect(ref?.kind).toBe("userLib")
        if (ref?.kind === "userLib") {
            expect(ref.libId).toBe("mybrushes")
            expect(ref.id).toBe("brush-xyz")
        }
    })

    test("absolute path parses as external (legacy fall-through)", () => {
        const ref = parseAssetRefString("/Users/artist/photo.png")
        expect(ref?.kind).toBe("external")
        if (ref?.kind === "external") {
            expect(ref.path).toBe("/Users/artist/photo.png")
        }
    })

    test("empty string returns null", () => {
        expect(parseAssetRefString("")).toBe(null)
    })

    test("`assets/` (prefix only, no id) returns null", () => {
        expect(parseAssetRefString("assets/")).toBe(null)
    })
})

describe("isCrossDocRef — recognizes library schemes", () => {
    test("mal: ref is cross-doc", () => {
        expect(isCrossDocRef("mal:abc123")).toBe(true)
    })

    test("userLib: ref is cross-doc", () => {
        expect(isCrossDocRef("userLib:mylib|abc")).toBe(true)
    })

    test("bare local id is NOT cross-doc", () => {
        expect(isCrossDocRef("abc-uuid-bare")).toBe(false)
    })

    test("embedded ref is NOT cross-doc (same document)", () => {
        expect(isCrossDocRef("embedded:abc")).toBe(false)
    })

    test("external path is NOT cross-doc", () => {
        expect(isCrossDocRef("/Users/me/photo.png")).toBe(false)
    })

    test("malformed string returns false", () => {
        expect(isCrossDocRef("")).toBe(false)
        expect(isCrossDocRef("not-a-scheme")).toBe(false)
    })
})

describe("refToString round-trips back through parseRef", () => {
    const cases: AssetRef[] = [
        { kind: "embedded", id: "abc.png" },
        { kind: "mal", id: "brush.charcoal.v1" },
        { kind: "userLib", libId: "mylib", id: "brush-xyz" },
        { kind: "external", path: "/tmp/photo.png" },
        { kind: "proxy", path: "/Volumes/Footage/big.mov", guid: "guid-1" },
    ]
    for (const ref of cases) {
        test(`${ref.kind}: refToString → parseRef preserves shape`, () => {
            expect(parseRef(refToString(ref))).toEqual(ref)
        })
    }
})

describe("dedupePresetsByNodeId — library-agnostic dedupe", () => {
    function preset(id: string): BrushPreset {
        return {
            id, name: id, category: "Standard",
            isBuiltIn: true, isPublic: true, source: "builtin",
            settings: {} as never,
        } as BrushPreset
    }

    test("filters out presets whose underlying node id is already in the graph", () => {
        const presets = [preset("mal:abc-123"), preset("mal:def-456")]
        const inGraph = new Set(["abc-123"])
        const filtered = dedupePresetsByNodeId(presets, inGraph, "mal:")
        expect(filtered.length).toBe(1)
        expect(filtered[0].id).toBe("mal:def-456")
    })

    test("preserves presets without the prefix (compares against bare id)", () => {
        const presets = [preset("custom-xyz")]
        const inGraph = new Set<string>()
        const filtered = dedupePresetsByNodeId(presets, inGraph, "mal:")
        expect(filtered.length).toBe(1)
    })

    test("works with arbitrary prefixes — same helper for User Library", () => {
        const presets = [preset("userLib:mylib|brush-1"), preset("userLib:mylib|brush-2")]
        const inGraph = new Set(["mylib|brush-1"])
        const filtered = dedupePresetsByNodeId(presets, inGraph, "userLib:")
        expect(filtered.length).toBe(1)
        expect(filtered[0].id).toBe("userLib:mylib|brush-2")
    })
})
