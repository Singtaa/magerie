// Parsing a share bundle before it reaches the board (#566).
//
// The .magepkg file path was removed 2026-08-28 - the clipboard is the one
// transport now - but the parser matters MORE for that, not less: clipboard
// text is arbitrary, and every paste of ordinary text runs through here.
//
// A share bundle arrives over the public internet, written by a version of
// Magerie we do not control, so this is the one place that decides a blob is a
// package. Every rejection must be a MESSAGE or a quiet no, never a crash
// inside importPackage.

import { describe, test, expect } from "./framework"
import { parsePackageFile } from "../src/node-graph"

describe("parsePackageFile", () => {
    test("accepts a real package and hands back its nodes", () => {
        const pkg = { version: 1, kind: "fragment", nodes: [{ id: "n1", type: "brush" }], connections: [] }
        const result = parsePackageFile(JSON.stringify(pkg))
        expect(result.ok).toBe(true)
        if (result.ok) {
            expect(result.pkg.nodes).toHaveLength(1)
        }
    })

    test("rejects a file that is not JSON at all", () => {
        // e.g. someone renamed a PNG, or a download landed as an error page.
        const pngMagic = String.fromCharCode(0x89) + "PNG"
        const result = parsePackageFile(pngMagic)
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error.length > 0).toBe(true)
    })

    test("rejects valid JSON that is not a package", () => {
        for (const text of ['{"hello":"world"}', "[1,2,3]", '"a string"', "42", "null"]) {
            const result = parsePackageFile(text)
            expect(result.ok).toBe(false)
        }
    })

    test("rejects a package whose nodes are missing or the wrong type", () => {
        expect(parsePackageFile('{"kind":"fragment"}').ok).toBe(false)
        expect(parsePackageFile('{"nodes":"not-an-array"}').ok).toBe(false)
        expect(parsePackageFile('{"nodes":{}}').ok).toBe(false)
    })

    test("rejects an empty package rather than importing nothing", () => {
        // Silently adding zero nodes reads exactly like the old bug.
        const result = parsePackageFile('{"version":1,"kind":"fragment","nodes":[],"connections":[]}')
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error).toBe("That package is empty")
    })

    test("rejects a package with no format version", () => {
        // Found with real bytes, not a fixture: importPackage THROWS on a
        // version mismatch, so a package that got this far took the board down
        // instead of showing a message. Every other check passed it.
        const result = parsePackageFile('{"kind":"fragment","nodes":[{"id":"n1"}]}')
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.error.includes("format version")).toBe(true)
    })

    test("rejects a package from a different format version, and says so", () => {
        const result = parsePackageFile('{"version":99,"kind":"fragment","nodes":[{"id":"n1"}]}')
        expect(result.ok).toBe(false)
        // The message must name the mismatch: "not a package" would send
        // someone hunting a corrupt download that is actually fine.
        if (!result.ok) expect(result.error.includes("different version")).toBe(true)
    })

    test("every rejection carries a message the toast can show", () => {
        const bad = ["", "{", "[]", '{"nodes":[]}', "null"]
        for (const text of bad) {
            const result = parsePackageFile(text)
            expect(result.ok).toBe(false)
            if (!result.ok) {
                expect(typeof result.error).toBe("string")
                expect(result.error.length > 0).toBe(true)
            }
        }
    })

    test("does not throw on any of these, whatever the input", () => {
        // The point of the parser: importPackage never sees a shape it cannot
        // handle, so a bad file cannot crash the board.
        const inputs = ["", "{", "}", "[]", "0", "false", '{"nodes":null}', " "]
        for (const text of inputs) {
            let threw = false
            try { parsePackageFile(text) } catch { threw = true }
            expect(threw).toBe(false)
        }
    })
})
