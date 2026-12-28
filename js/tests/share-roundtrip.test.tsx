// The share round trip, end to end (#566).
//
// Called the "fork loop" when written; the fork concept was removed
// 2026-08-28 and everything shared is copyable by default.
//
// The three earlier defects were each in a different place, so a test that
// only covers one of them proves little. This walks the WHOLE path with no
// network: bake a package the way the Publish node does, serialise it the way
// the upload does, parse it the way a dropped file does, and import it the way
// the board does. If any link changes shape, this breaks.
//
// What it deliberately does NOT cover: the HTTP hop. That is verified live
// against the api instead (Content-Disposition, filename, byte-identical
// round trip) - encoding a fixed response body here would pin our own guess
// about the server rather than the server.

import { describe, test, expect } from "./framework"
import { parsePackageFile } from "../src/node-graph"
import { packageFromNodes, importPackage } from "../src/document"
import { createGraphNode } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"

/** The Publish node's bakeBundle, minus the node lookup: package the chosen
 *  asset plus whatever feeds it. */
function bakeLikePublish(nodes: GraphNode[], ids: Set<string>): string {
    const pkg = packageFromNodes({
        nodes,
        connections: [],
        selectedNodeIds: ids,
        label: "Dry Chalk",
    })
    return JSON.stringify(pkg)
}

describe("share round trip", () => {
    test("a baked bundle survives serialise, parse, and import", () => {
        const brush = createGraphNode({ type: "brush", x: 10, y: 20, id: "brush-1" })
        const serialised = bakeLikePublish([brush], new Set(["brush-1"]))

        // Liveness: the bake produced something real. Without this, a bake that
        // silently returned an empty package would sail through the rest.
        expect(serialised.length > 2).toBe(true)

        // ...the bytes cross the network as-is and come back as a dropped file.
        const parsed = parsePackageFile(serialised)
        expect(parsed.ok).toBe(true)
        if (!parsed.ok) return

        const result = importPackage(parsed.pkg)
        expect(result.nodes.length).toBe(1)
        expect(result.nodes[0].type).toBe("brush")
    })

    test("the imported node is a COPY, not the original id", () => {
        // Two people copying the same brush must not collide, and copying onto
        // the board you published from must not alias the original.
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        const parsed = parsePackageFile(bakeLikePublish([brush], new Set(["brush-1"])))
        expect(parsed.ok).toBe(true)
        if (!parsed.ok) return

        const a = importPackage(parsed.pkg)
        const b = importPackage(parsed.pkg)
        expect(a.nodes[0].id).not.toBe(b.nodes[0].id)
    })

    test("brush params survive the trip", () => {
        // The whole point of sharing a brush is that it arrives set up the way
        // its author left it.
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        brush.params = { ...brush.params, size: 42 }
        const parsed = parsePackageFile(bakeLikePublish([brush], new Set(["brush-1"])))
        expect(parsed.ok).toBe(true)
        if (!parsed.ok) return

        const imported = importPackage(parsed.pkg)
        expect((imported.nodes[0].params as Record<string, unknown>).size).toBe(42)
    })
})

// Clipboard transport (copy on the site, paste on the board)
//
// The mechanic is now clipboard-first. What makes this non-obvious: the app's
// node clipboard is a MODULE-LEVEL variable, not the system clipboard, and it
// deliberately invalidates itself when another app copies - which is exactly
// what the browser does when someone presses Copy on a share page. So the
// existing paste path could never have seen a browser-copied package, and the
// board needed a new branch that reads the system clipboard as text.
//
// These pin the format contract that branch depends on: what the website
// writes must be exactly what the board can parse.

describe("clipboard transport", () => {
    test("what the site copies is what the board parses", () => {
        // The site does `fetch(blobUrl).then(r => r.text())` and writes that
        // string verbatim. The bytes in the blob are the bundle the Publish
        // node uploaded. So the contract is: serialised package in, package out.
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        brush.params = { ...brush.params, size: 17 }
        const onTheClipboard = bakeLikePublish([brush], new Set(["brush-1"]))

        const parsed = parsePackageFile(onTheClipboard)
        expect(parsed.ok).toBe(true)
        if (!parsed.ok) return
        const imported = importPackage(parsed.pkg)
        expect(imported.nodes).toHaveLength(1)
        expect((imported.nodes[0].params as Record<string, unknown>).size).toBe(17)
    })

    test("the board's cheap pre-check does not reject a real package", () => {
        // The paste branch skips JSON.parse unless the text starts with "{",
        // so that an ordinary text paste costs nothing. A package must always
        // clear that gate, or paste silently stops working.
        const brush = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1" })
        const text = bakeLikePublish([brush], new Set(["brush-1"]))
        expect(text.charAt(0)).toBe("{")
    })

    test("ordinary clipboard text is not mistaken for a package", () => {
        // The board pastes text constantly. None of this may import nodes.
        for (const text of ["hello", "{ not json", "{}", '{"a":1}', "[]", ""]) {
            expect(parsePackageFile(text).ok).toBe(false)
        }
    })
})
