// The one definition of the `assets/<id>` ref form (#821 item 8):
// assetIdFromRef / assetRefFor / isEmbeddedAssetRef, and the edge they
// changed. An `assets/` with no id used to read as an embedded ref with id ""
// wherever a site spelled the prefix itself; parseAssetRefString already
// refused it, and now every site does.

import { describe, test, expect } from "./framework"
import { assetIdFromRef, assetRefFor, isEmbeddedAssetRef, parseRef } from "../src/assets"
import { collectEmbeddedAssetIds } from "../src/document"
import { crossDocLibraryKind } from "../src/graph-model"

describe("crossDocLibraryKind reads instanceOf as parseRef does (#926 A3)", () => {
    test("mal and userLib refs are cross-doc, every other string is local", () => {
        const cases: [string, "mal" | "userLib" | null][] = [
            ["mal:brush-charcoal-v1", "mal"], ["mal:", null], ["mal", null],
            ["userLib:lib|id", "userLib"], ["userLib:lib|a|b", "userLib"], ["userLib:|id", null],
            ["userLib:lib|", null], ["userLib:lib", null], ["userLib:", null],
            ["embedded:x", null], ["external:/a/b.png", null], ["proxy:/a.mov|guid", null],
            ["3f2a9c1e-node-id", null], ["", null], ["Mal:x", null],
        ]
        for (const [s, kind] of cases) {
            const viaParse = parseRef(s)?.kind
            expect(`${s}: ${crossDocLibraryKind(s)}`).toBe(`${s}: ${kind}`)
            expect(`${s}: ${viaParse === "mal" || viaParse === "userLib" ? viaParse : null}`).toBe(`${s}: ${kind}`)
        }
    })
})

describe("assets/<id> ref helpers (#821 item 8)", () => {
    test("an assets/<id> ref gives its id, and assetRefFor gives the ref back", () => {
        expect(assetIdFromRef("assets/import-abc.png")).toBe("import-abc.png")
        expect(isEmbeddedAssetRef("assets/import-abc.png")).toBe(true)
        expect(assetRefFor("import-abc.png")).toBe("assets/import-abc.png")
        expect(assetIdFromRef(assetRefFor("canvas-n1-l1.png"))).toBe("canvas-n1-l1.png")
    })

    test("any other string is not an embedded ref", () => {
        for (const s of ["", "embedded:import-abc.png", "mal:brush-charcoal-v1", "userLib:lib|id", "/Users/x/photo.png", "import-abc.png", "assets"]) {
            expect(`${s}: ${assetIdFromRef(s)}`).toBe(`${s}: null`)
            expect(`${s}: ${isEmbeddedAssetRef(s)}`).toBe(`${s}: false`)
        }
    })

    test("`assets/` with no id is not an embedded ref", () => {
        expect(assetIdFromRef("assets/")).toBe(null)
        expect(isEmbeddedAssetRef("assets/")).toBe(false)
    })

    test("a save's reachable ids carry no empty id for an `assets/` with no id", () => {
        const ids = collectEmbeddedAssetIds([
            { params: { assetRef: "assets/import-abc.png" } },
            { params: { assetRef: "assets/" } },
        ])
        // Liveness: the walk reached the params.
        expect(ids.has("import-abc.png")).toBe(true)
        expect([...ids].sort()).toEqual(["import-abc.png"])
    })
})
