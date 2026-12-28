// Plot directives tests.
// Covers the `//@xrange` and `//@yrange` parser. (`//@resolution` is the
// shared directive and tested under sourceDirectives.)

import { describe, test, expect } from "./framework"
import { parsePlotDirectives } from "../src/nodes/generators/plot/directives"
import { parsePlotForSync } from "../src/nodes/generators/plot"
import { createGraphNode, syncCodeNodeManifest } from "../src/node-graph"

describe("plot directives — xrange / yrange", () => {
    test("parses both axes", () => {
        const r = parsePlotDirectives(`//@xrange -10..10
//@yrange -3.14..3.14
y = sin(x)`)
        expect(r.errors).toEqual([])
        expect(r.xrange).toEqual({ min: -10, max: 10 })
        expect(r.yrange).toEqual({ min: -3.14, max: 3.14 })
    })

    test("handles negative bounds + scientific notation", () => {
        const r = parsePlotDirectives(`//@xrange -1e-3..1e-3`)
        expect(r.errors).toEqual([])
        expect(r.xrange).toEqual({ min: -0.001, max: 0.001 })
    })

    test("absent directives leave fields undefined (caller defaults)", () => {
        const r = parsePlotDirectives(`y = sin(x)`)
        expect(r.xrange).toBe(undefined)
        expect(r.yrange).toBe(undefined)
        expect(r.errors).toEqual([])
    })

    test("malformed argument surfaces an error", () => {
        const r = parsePlotDirectives(`//@xrange not-a-range`)
        expect(r.errors.length).toBe(1)
        expect(r.errors[0].line).toBe(1)
        expect(r.errors[0].message).toContain("MIN..MAX")
        expect(r.xrange).toBe(undefined)
    })

    test("min >= max surfaces an error and leaves the range unset", () => {
        const r = parsePlotDirectives(`//@xrange 5..5
//@yrange 10..-10`)
        expect(r.errors.length).toBe(2)
        expect(r.errors[0].message).toContain("min < max")
        expect(r.xrange).toBe(undefined)
        expect(r.yrange).toBe(undefined)
    })

    test("ignores non-directive lines (including math expressions that look ranged)", () => {
        const r = parsePlotDirectives(`y = x..2
//@xrange 0..1`)
        expect(r.errors).toEqual([])
        expect(r.xrange).toEqual({ min: 0, max: 1 })
    })
})

// Compile error surfacing (sync)
//
// Plot needs no separate compile probe: parsePlotForSync (its sync parseFn)
// already runs the parser + classifier, so syncCodeNodeManifest surfaces
// parse/classification errors into _error with no probeFn. Locks that in.

describe("plot - compile error surfacing (sync)", () => {
    const syncPlot = (code: string) => {
        const node = createGraphNode({ type: "plot", x: 0, y: 0, params: { code } })
        return syncCodeNodeManifest([node], [], node.id, parsePlotForSync)
    }

    test("parse error populates _error", () => {
        const res = syncPlot("y = sin(x")  // unmatched paren
        expect(res.changed).toBe(true)
        const err = (res.nodes[0].params as { _error?: string })._error ?? ""
        expect(err.length).toBeGreaterThan(0)
    })

    test("valid expression leaves _error empty", () => {
        const res = syncPlot("y = sin(x)")
        const err = (res.nodes[0].params as { _error?: string })._error ?? ""
        expect(err).toBe("")
    })
})
