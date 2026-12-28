// AssetRef: the string form round-trips, and the parser takes junk.

import { describe, test, expect } from "./framework"
import {
    refToString,
    parseRef,
    isAssetRefString,
    type AssetRef,
} from "../src/assets"

// Serialize / parse — pure, no FS

describe("refToString / parseRef — round-trip", () => {
    const cases: Array<{ label: string; ref: AssetRef; serialized: string }> = [
        { label: "embedded",
          ref: { kind: "embedded", id: "import-abc123.png" },
          serialized: "embedded:import-abc123.png" },
        { label: "external",
          ref: { kind: "external", path: "/Users/artist/photo.png" },
          serialized: "external:/Users/artist/photo.png" },
        { label: "mal",
          ref: { kind: "mal", id: "brush.charcoal.v1" },
          serialized: "mal:brush.charcoal.v1" },
        { label: "userLib",
          ref: { kind: "userLib", libId: "mybrushes", id: "brush-xyz.png" },
          serialized: "userLib:mybrushes|brush-xyz.png" },
        { label: "proxy",
          ref: { kind: "proxy", path: "/Volumes/Footage/big.mov", guid: "guid-abc" },
          serialized: "proxy:/Volumes/Footage/big.mov|guid-abc" },
    ]

    for (const c of cases) {
        test(`${c.label}: refToString → expected string`, () => {
            expect(refToString(c.ref)).toBe(c.serialized)
        })
        test(`${c.label}: parseRef reverses refToString`, () => {
            expect(parseRef(c.serialized)).toEqual(c.ref)
        })
    }

    test("external path with spaces survives round-trip", () => {
        const ref: AssetRef = { kind: "external", path: "/Users/me/my photo.png" }
        expect(parseRef(refToString(ref))).toEqual(ref)
    })

    test("proxy path containing a pipe survives — guid is parsed from last pipe", () => {
        const ref: AssetRef = { kind: "proxy", path: "/weird|path/file.mov", guid: "guid-1" }
        const s = refToString(ref)
        // Format is "proxy:<path>|<guid>"; path has its own pipe inside.
        expect(s).toBe("proxy:/weird|path/file.mov|guid-1")
        expect(parseRef(s)).toEqual(ref)
    })
})

describe("parseRef — malformed input", () => {
    test("returns null for non-ref strings", () => {
        expect(parseRef("just a filename")).toBe(null)
        expect(parseRef("")).toBe(null)
        expect(parseRef("unknown:foo")).toBe(null)
    })

    test("returns null for empty payload", () => {
        expect(parseRef("embedded:")).toBe(null)
        expect(parseRef("external:")).toBe(null)
        expect(parseRef("mal:")).toBe(null)
    })

    test("returns null when userLib is missing a pipe", () => {
        expect(parseRef("userLib:nopipe")).toBe(null)
    })

    test("returns null when userLib has empty halves", () => {
        expect(parseRef("userLib:|id-only")).toBe(null)
        expect(parseRef("userLib:libId-only|")).toBe(null)
    })

    test("returns null when proxy is missing a pipe", () => {
        expect(parseRef("proxy:nopipe")).toBe(null)
    })

    test("isAssetRefString agrees with parseRef", () => {
        expect(isAssetRefString("embedded:ok")).toBe(true)
        expect(isAssetRefString("garbage")).toBe(false)
    })
})

// DocumentResolver — requires blobstore + FS

// DocumentResolver — unsupported kinds are null/false, not thrown

// DocumentResolver — external refs through native fs
