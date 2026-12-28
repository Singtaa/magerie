// SVG import parser (#619): the pure half. XML tokenizing, path data ->
// anchors (every command, arcs, subpath splitting), transforms, style
// resolution (inheritance / stylesheet classes / opacity folding / gradient
// fallback), root sizing (units, viewBox fit), and the member structure the
// Frame node consumes (frameId / parentId / order; no frameId = wild paths).
//
// Fidelity assertions sample the produced cubics with flattenVectorPath and
// compare against the analytic shape, so a wrong arc conversion or a dropped
// handle fails on geometry, not on a string.

import { describe, test, expect } from "./framework"
import {
    importSvg,
    describeSvgImportLoss,
    parsePathData,
    parseTransform,
    parseColor,
    parseLength,
    parseStylesheet,
    parseXml,
    viewBoxMatrix,
    affineMultiply,
    flattenVectorPath,
    vectorPathBounds,
    vectorPathToSvgPath,
    contourRanges,
} from "../src/vector"
import type { VectorPath, VectorAnchor } from "../src/graph-model"

let nextId = 0
const newId = () => `id${++nextId}`
const opts = (frameId?: string) => ({ newId, frameId })

function pathOf(anchors: VectorAnchor[], closed: boolean): VectorPath {
    return { id: "p", anchors, closed, style: { fill: "none", stroke: "#000", strokeWidth: 1 } }
}

/** Non-null bounds (every path under test has anchors). */
function bounds(p: VectorPath): { minX: number; minY: number; maxX: number; maxY: number } {
    const b = vectorPathBounds(p)
    if (!b) throw new Error("path has no anchors")
    return b
}

function near(a: number, b: number, tol = 1e-3): boolean {
    return Math.abs(a - b) <= tol
}

/** Every flattened sample lies within `tol` of the circle (cx, cy, r). */
function assertOnCircle(path: VectorPath, cx: number, cy: number, r: number, tol: number): void {
    const pts = flattenVectorPath(path, 16)
    expect(pts.length > 8).toBe(true)
    let worst = 0
    for (const p of pts) worst = Math.max(worst, Math.abs(Math.hypot(p.x - cx, p.y - cy) - r))
    expect(worst <= tol).toBe(true)
}

// XML tokenizer

describe("svg import - xml tokenizer", () => {
    test("prolog, doctype with internal subset, comments, CDATA and entities", () => {
        const xml = `<?xml version="1.0"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [ <!ENTITY ns_svg "http://www.w3.org/2000/svg"> ]>
<!-- a comment with <tags> inside -->
<svg xmlns="http://www.w3.org/2000/svg" width='10' height="20">
  <style><![CDATA[ .a { fill: red } ]]></style>
  <g id="g&amp;1" data-x="&#x41;&#66;"><path d="M0 0"/></g>
</svg>`
        const roots = parseXml(xml)
        expect(roots).toHaveLength(1)
        const svg = roots[0]
        expect(svg.name).toBe("svg")
        expect(svg.attrs.width).toBe("10")
        expect(svg.attrs.height).toBe("20")
        expect(svg.children.map(c => c.name)).toEqual(["style", "g"])
        expect(svg.children[0].text.includes(".a { fill: red }")).toBe(true)
        const g = svg.children[1]
        expect(g.attrs.id).toBe("g&1")
        expect(g.attrs["data-x"]).toBe("AB")
        expect(g.children[0].name).toBe("path")
    })

    test("namespace prefixes are stripped from tags but kept on attributes", () => {
        const roots = parseXml(`<svg:svg xmlns:svg="x"><svg:g inkscape:label="Layer 1" xlink:href="#a"/></svg:svg>`)
        expect(roots[0].name).toBe("svg")
        expect(roots[0].children[0].name).toBe("g")
        expect(roots[0].children[0].attrs["inkscape:label"]).toBe("Layer 1")
        expect(roots[0].children[0].attrs["xlink:href"]).toBe("#a")
    })

    test("a stray closer and an unclosed element do not lose siblings", () => {
        const roots = parseXml(`<svg><g><rect/></b><circle/></svg>`)
        const svg = roots[0]
        // </b> is ignored; <g> stays open so <circle> nests under it.
        expect(svg.children).toHaveLength(1)
        expect(svg.children[0].children.map(c => c.name)).toEqual(["rect", "circle"])
    })
})

// Path data

describe("svg import - path data", () => {
    test("M/L/H/V/Z absolute and relative, with implicit lineto after moveto", () => {
        const [sp] = parsePathData("M10 10 20 10 h 10 V 30 l -20 0 Z")
        expect(sp.closed).toBe(true)
        expect(sp.anchors.map(a => [a.x, a.y])).toEqual([[10, 10], [20, 10], [30, 10], [30, 30], [10, 30]])
        for (const a of sp.anchors) expect(a.corner).toBe(true)
    })

    test("numbers run together the way exporters write them", () => {
        // "M.5-.5" and "1e2" and no separators between negative numbers.
        const [sp] = parsePathData("M.5-.5L1e1-2e0")
        expect(sp.anchors[0].x).toBe(0.5)
        expect(sp.anchors[0].y).toBe(-0.5)
        expect(sp.anchors[1].x).toBe(10)
        expect(sp.anchors[1].y).toBe(-2)
    })

    test("C carries handles as relative vectors; S reflects the previous control", () => {
        const [sp] = parsePathData("M0 0 C 10 0, 20 10, 20 20 S 30 40, 40 40")
        expect(sp.anchors).toHaveLength(3)
        expect(sp.anchors[0].outDx).toBe(10)
        expect(sp.anchors[0].outDy).toBe(0)
        expect(sp.anchors[1].inDx).toBe(0)
        expect(sp.anchors[1].inDy).toBe(-10)
        // S: first control = reflection of (20,10) about (20,20) = (20,30) -> out (0,10)
        expect(sp.anchors[1].outDx).toBe(0)
        expect(sp.anchors[1].outDy).toBe(10)
        expect(sp.anchors[2].inDx).toBe(-10)
        expect(sp.anchors[2].inDy).toBe(0)
        // Smooth joint: collinear opposed handles -> not a corner.
        expect(sp.anchors[1].corner).toBe(false)
    })

    test("Q elevates to a cubic that passes through the quadratic's midpoint", () => {
        const [sp] = parsePathData("M0 0 Q 50 100 100 0")
        const pts = flattenVectorPath(pathOf(sp.anchors, false), 32)
        // Quadratic midpoint at t=0.5: (50, 50).
        let best = Infinity
        for (const p of pts) best = Math.min(best, Math.hypot(p.x - 50, p.y - 50))
        expect(best < 0.5).toBe(true)
        // T reflects: a second Q of the same shape mirrored.
        const [sp2] = parsePathData("M0 0 Q 50 100 100 0 T 200 0")
        expect(sp2.anchors).toHaveLength(3)
        expect(near(sp2.anchors[1].outDy, -sp2.anchors[1].inDy)).toBe(true)
    })

    test("A converts to cubics that stay on the circle (all four flag combos)", () => {
        for (const [large, sweep] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
            const [sp] = parsePathData(`M 100 50 A 50 50 0 ${large} ${sweep} 0 50`)
            const p = pathOf(sp.anchors, false)
            // Both endpoints are on the circle centred (50,50) r=50 for every flag combo.
            assertOnCircle(p, 50, 50, 50, 0.15)
            // Diametrically opposite endpoints: every combo is a semicircle = 2 quarter-segments = 3 anchors.
            expect(sp.anchors.length).toBe(3)
            expect(near(sp.anchors[sp.anchors.length - 1].x, 0, 1e-6)).toBe(true)
        }
    })

    test("A with radii too small scales them up (spec correction) and a zero radius is a line", () => {
        const [sp] = parsePathData("M0 0 A 1 1 0 0 1 100 0")
        assertOnCircle(pathOf(sp.anchors, false), 50, 0, 50, 0.2)
        const [line] = parsePathData("M0 0 A 0 10 0 0 1 100 0")
        expect(line.anchors).toHaveLength(2)
        expect(line.anchors[1].outDx).toBe(0)
    })

    test("arc flags may run together without separators", () => {
        const [sp] = parsePathData("M0 0a50 50 0 1150 50")
        expect(sp.anchors[sp.anchors.length - 1].x).toBe(50)
        expect(sp.anchors[sp.anchors.length - 1].y).toBe(50)
    })

    test("Z onto the start point folds the closing anchor (a 4-cubic circle has 4 anchors)", () => {
        const k = 27.614
        const d = `M100 50 C100 ${50 + k} ${50 + k} 100 50 100 C${50 - k} 100 0 ${50 + k} 0 50 C0 ${50 - k} ${50 - k} 0 50 0 C${50 + k} 0 100 ${50 - k} 100 50 Z`
        const [sp] = parsePathData(d)
        expect(sp.closed).toBe(true)
        expect(sp.anchors).toHaveLength(4)
        // The first anchor inherited the last segment's in-handle.
        expect(near(sp.anchors[0].inDy, -k)).toBe(true)
        assertOnCircle(pathOf(sp.anchors, true), 50, 50, 50, 0.1)
    })

    test("parsePathData returns one subpath per contour (a ring is two)", () => {
        const sps = parsePathData("M0 0 H100 V100 H0 Z M25 25 H75 V75 H25 Z")
        expect(sps).toHaveLength(2)
        expect(sps[0].anchors).toHaveLength(4)
        expect(sps[1].anchors).toHaveLength(4)
        expect(sps[1].closed).toBe(true)
    })

    test("a drawing command after Z starts a new subpath at the closed start", () => {
        const sps = parsePathData("M10 10 L20 10 L20 20 Z L 30 30")
        expect(sps).toHaveLength(2)
        expect(sps[1].anchors[0].x).toBe(10)
        expect(sps[1].anchors[0].y).toBe(10)
        expect(sps[1].anchors[1].x).toBe(30)
    })

    test("a malformed tail keeps what parsed before it", () => {
        const sps = parsePathData("M0 0 L10 10 L20 abc 30")
        expect(sps).toHaveLength(1)
        expect(sps[0].anchors).toHaveLength(2)
    })

    test("a lone moveto produces nothing", () => {
        expect(parsePathData("M5 5")).toHaveLength(0)
        expect(parsePathData("")).toHaveLength(0)
    })
})

// Transforms

describe("svg import - transforms", () => {
    test("matrix / translate / scale / rotate(a, cx, cy) / skewX compose left to right", () => {
        const m = parseTransform("translate(10, 20) scale(2)")
        // (1,1) -> scale -> (2,2) -> translate -> (12, 22)
        expect(m[4]).toBe(10)
        expect(m[5]).toBe(20)
        expect(m[0]).toBe(2)
        const r = parseTransform("rotate(90 10 10)")
        // (20,10) rotated 90deg about (10,10) -> (10, 20)
        const x = r[0] * 20 + r[2] * 10 + r[4]
        const y = r[1] * 20 + r[3] * 10 + r[5]
        expect(near(x, 10)).toBe(true)
        expect(near(y, 20)).toBe(true)
        const sk = parseTransform("skewX(45)")
        expect(near(sk[2], 1)).toBe(true)
        const mat = parseTransform("matrix(1 0 0 1 5 6)")
        expect(mat).toEqual([1, 0, 0, 1, 5, 6])
        expect(parseTransform(undefined)).toEqual([1, 0, 0, 1, 0, 0])
    })

    test("affineMultiply applies the right operand first", () => {
        const t = affineMultiply([1, 0, 0, 1, 10, 0], [2, 0, 0, 2, 0, 0])
        expect(t).toEqual([2, 0, 0, 2, 10, 0])
    })

    test("nested group transforms reach the anchors, handles get the linear part only", () => {
        const svg = `<svg viewBox="0 0 100 100"><g transform="translate(10 0)"><g transform="scale(2)">
            <path d="M0 0 C 5 0 10 5 10 10"/></g></g></svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths).toHaveLength(1)
        const a = r.paths[0].anchors
        expect(a[0].x).toBe(10)
        expect(a[0].y).toBe(0)
        expect(a[1].x).toBe(30)
        expect(a[1].y).toBe(20)
        // Handle (5,0) scaled by 2 = (10,0); translation must not leak in.
        expect(a[0].outDx).toBe(10)
        expect(a[0].outDy).toBe(0)
    })

    test("stroke width scales by sqrt(|det|) under a non-uniform scale", () => {
        const svg = `<svg viewBox="0 0 100 100"><path transform="scale(4 1)" d="M0 0 L10 10" stroke="black" stroke-width="2" stroke-dasharray="4 2"/></svg>`
        const r = importSvg(svg, opts("f"))
        expect(near(r.paths[0].style.strokeWidth, 4)).toBe(true)
        expect(r.paths[0].style.strokeDasharray?.map(n => Math.round(n))).toEqual([8, 4])
    })
})

// Styles

describe("svg import - styles", () => {
    test("parseColor handles hex forms, rgb()/rgba(), hsl, named, none", () => {
        expect(parseColor("#f00")).toEqual({ r: 255, g: 0, b: 0, a: 1 })
        expect(parseColor("#ff000080")?.a).toBeCloseTo(0.5, 1)
        expect(parseColor("rgb(0, 128, 255)")).toEqual({ r: 0, g: 128, b: 255, a: 1 })
        expect(parseColor("rgba(0,0,0,0.25)")?.a).toBe(0.25)
        expect(parseColor("rgb(100% 0% 0% / 50%)")).toEqual({ r: 255, g: 0, b: 0, a: 0.5 })
        expect(parseColor("hsl(120, 100%, 50%)")).toEqual({ r: 0, g: 255, b: 0, a: 1 })
        expect(parseColor("RebeccaPurple")).toEqual({ r: 102, g: 51, b: 153, a: 1 })
        expect(parseColor("none")).toBe(null)
        expect(parseColor("transparent")).toBe(null)
        expect(parseColor("bogus")).toBe(null)
    })

    test("defaults: black fill, no stroke, butt cap, miter join (SVG initial values, not the editor's)", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`, opts("f"))
        const s = r.paths[0].style
        expect(s.fill).toBe("#000000")
        expect(s.stroke).toBe("none")
        expect(s.strokeWidth).toBe(0)
        expect(s.strokeCap).toBe("butt")
        expect(s.strokeJoin).toBe("miter")
        expect(s.fillRule).toBe(undefined)
    })

    test("presentation attributes inherit through groups and are overridden by children", () => {
        const svg = `<svg viewBox="0 0 10 10" fill="blue" stroke="red" stroke-width="3" stroke-linecap="round" stroke-linejoin="bevel">
            <g fill="green"><rect width="5" height="5"/><rect width="5" height="5" fill="none" fill-rule="evenodd"/></g></svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths[0].style.fill).toBe("#008000")
        expect(r.paths[0].style.stroke).toBe("#ff0000")
        expect(r.paths[0].style.strokeWidth).toBe(3)
        expect(r.paths[0].style.strokeCap).toBe("round")
        expect(r.paths[0].style.strokeJoin).toBe("bevel")
        expect(r.paths[1].style.fill).toBe("none")
        expect(r.paths[1].style.fillRule).toBe("evenodd")
    })

    test("stylesheet classes (Illustrator export) beat attributes; inline style beats both; id beats class", () => {
        const svg = `<svg viewBox="0 0 10 10">
            <defs><style>.cls-1{fill:#123456;stroke:#abcdef;stroke-width:2px}#special{fill:#ffffff}rect{stroke-linecap:square}</style></defs>
            <rect class="cls-1" fill="red" width="5" height="5"/>
            <rect class="cls-1" style="fill: #00ff00" width="5" height="5"/>
            <rect id="special" class="cls-1" width="5" height="5"/>
        </svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths[0].style.fill).toBe("#123456")
        expect(r.paths[0].style.stroke).toBe("#abcdef")
        expect(r.paths[0].style.strokeWidth).toBe(2)
        expect(r.paths[0].style.strokeCap).toBe("square")
        expect(r.paths[1].style.fill).toBe("#00ff00")
        expect(r.paths[2].style.fill).toBe("#ffffff")
    })

    test("parseStylesheet ignores complex selectors and @-rules", () => {
        const rules = parseStylesheet(`@media print { .x { fill: red } } .a, .b { fill: blue } g > .c { fill: red } .d:hover { fill: red } /* c */ .e { fill: green }`)
        expect(rules.map(r => r.cls)).toEqual(["a", "b", "e"])
    })

    test("opacity, fill-opacity and group opacity fold into the colour alpha", () => {
        const svg = `<svg viewBox="0 0 10 10"><g opacity="0.5"><rect width="5" height="5" fill="#ff0000" fill-opacity="0.5" stroke="#0000ff" stroke-opacity="1" stroke-width="1"/></g></svg>`
        const r = importSvg(svg, opts("f"))
        // 0.5 * 0.5 = 0.25 -> 0x40
        expect(r.paths[0].style.fill).toBe("#ff000040")
        // stroke: 1 * 0.5 -> 0x80
        expect(r.paths[0].style.stroke).toBe("#0000ff80")
    })

    test("url(#gradient) flattens to the first stop (incl. stop-opacity + href chains); patterns to grey", () => {
        const svg = `<svg viewBox="0 0 10 10">
            <defs>
              <linearGradient id="base"><stop offset="0" style="stop-color:#ff8800;stop-opacity:0.5"/><stop offset="1" stop-color="#000"/></linearGradient>
              <linearGradient id="g2" xlink:href="#base"/>
              <pattern id="pat" width="1" height="1"><rect width="1" height="1"/></pattern>
            </defs>
            <rect width="5" height="5" fill="url(#g2)"/>
            <rect width="5" height="5" fill="url(#missing) #00ff00"/>
            <rect width="5" height="5" fill="url(#missing)"/>
            <rect width="5" height="5" fill="url(#pat)"/>
        </svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths).toHaveLength(3) // the url(#missing) with no fallback is fill none + stroke none -> dropped
        expect(r.paths[0].style.fill).toBe("#ff880080")
        expect(r.paths[1].style.fill).toBe("#00ff00")
        expect(r.paths[2].style.fill).toBe("#808080")
        expect(r.stats.flattenedPaints).toBe(1)
        expect(r.lossy).toBe(true)
        expect(describeSvgImportLoss(r.stats)).toBe("1 gradient flattened; skipped 1 pattern")
    })

    test("currentColor follows the color property, then the option, then black", () => {
        const svg = `<svg viewBox="0 0 10 10"><g color="#112233"><rect width="5" height="5" fill="currentColor"/></g><rect width="5" height="5" fill="currentColor"/></svg>`
        const r = importSvg(svg, { newId, frameId: "f", currentColor: "#445566" })
        expect(r.paths[0].style.fill).toBe("#112233")
        expect(r.paths[1].style.fill).toBe("#445566")
        const r2 = importSvg(svg, opts("f"))
        expect(r2.paths[1].style.fill).toBe("#000000")
    })

    test("display:none skips a subtree; visibility:hidden skips the element; invisible paint is dropped", () => {
        const svg = `<svg viewBox="0 0 10 10">
            <g style="display:none"><rect width="5" height="5"/></g>
            <rect width="5" height="5" visibility="hidden"/>
            <rect width="5" height="5" fill="none"/>
            <rect width="5" height="5" fill="none" stroke="#000"/>
        </svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths).toHaveLength(1)
        expect(r.paths[0].style.stroke).toBe("#000000")
        expect(r.paths[0].style.strokeWidth).toBe(1)
    })
})

// Root sizing

describe("svg import - root sizing", () => {
    test("parseLength converts CSS absolute units at 96 dpi and rejects relative ones", () => {
        expect(parseLength("10")).toBe(10)
        expect(parseLength("10px")).toBe(10)
        expect(parseLength("1in")).toBe(96)
        expect(parseLength("72pt")).toBe(96)
        expect(near(parseLength("25.4mm") as number, 96)).toBe(true)
        expect(near(parseLength("2.54cm") as number, 96)).toBe(true)
        expect(parseLength("1pc")).toBe(16)
        expect(parseLength("2em")).toBe(undefined)
        expect(parseLength("50%")).toBe(undefined)
        expect(parseLength("abc")).toBe(undefined)
    })

    test("width/height with units size the frame; the viewBox content is scaled to fit (stroke too)", () => {
        // 1in x 1in viewport over a 10x10 viewBox: scale 9.6 - Figma would import this as 1x1.
        const svg = `<svg width="1in" height="1in" viewBox="0 0 10 10"><rect x="0" y="0" width="10" height="10" stroke="#000" stroke-width="1" fill="none"/></svg>`
        const r = importSvg(svg, opts("f"))
        expect(near(r.width, 96)).toBe(true)
        expect(near(r.height, 96)).toBe(true)
        const b = bounds(r.paths[0])
        expect(near(b.maxX, 96)).toBe(true)
        expect(near(r.paths[0].style.strokeWidth, 9.6)).toBe(true)
    })

    test("viewBox only -> frame equals the viewBox; a viewBox origin offset is removed", () => {
        const r = importSvg(`<svg viewBox="100 200 300 150"><rect x="100" y="200" width="10" height="10"/></svg>`, opts("f"))
        expect(r.width).toBe(300)
        expect(r.height).toBe(150)
        expect(r.paths[0].anchors[0].x).toBe(0)
        expect(r.paths[0].anchors[0].y).toBe(0)
    })

    test("preserveAspectRatio: meet centres, slice covers, none stretches", () => {
        const vb = { x: 0, y: 0, w: 100, h: 50 }
        const meet = viewBoxMatrix(vb, 200, 200, undefined)
        expect(meet[0]).toBe(2)
        expect(meet[3]).toBe(2)
        expect(meet[5]).toBe(50) // (200 - 100) / 2 vertical slack
        const slice = viewBoxMatrix(vb, 200, 200, "xMinYMin slice")
        expect(slice[0]).toBe(4)
        expect(slice[5]).toBe(0)
        const none = viewBoxMatrix(vb, 200, 200, "none")
        expect(none[0]).toBe(2)
        expect(none[3]).toBe(4)
    })

    test("one missing dimension follows the viewBox aspect", () => {
        const r = importSvg(`<svg width="200" viewBox="0 0 100 50"><rect width="1" height="1"/></svg>`, opts("f"))
        expect(r.width).toBe(200)
        expect(r.height).toBe(100)
    })

    test("no viewBox and no size -> measured from the content", () => {
        const r = importSvg(`<svg><rect x="10" y="20" width="30" height="40"/></svg>`, opts("f"))
        expect(r.width).toBe(40)
        expect(r.height).toBe(60)
    })

    test("a huge document is scaled down uniformly to the side cap", () => {
        const r = importSvg(`<svg width="8000" height="4000"><rect width="8000" height="4000"/></svg>`, { newId, frameId: "f", maxSide: 4096 })
        expect(r.width).toBe(4096)
        expect(r.height).toBe(2048)
        expect(near(bounds(r.paths[0]).maxX, 4096)).toBe(true)
    })

    test("origin and scale options place the members in world space", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`, { newId, frameId: "f", origin: { x: 100, y: 50 }, scale: 3 })
        expect(r.width).toBe(30)
        const b = bounds(r.paths[0])
        expect(b.minX).toBe(100)
        expect(b.minY).toBe(50)
        expect(b.maxX).toBe(130)
        expect(b.maxY).toBe(80)
    })

    test("text without an <svg> root throws; an empty document yields no paths", () => {
        let threw = false
        try { importSvg("<html></html>", opts("f")) } catch { threw = true }
        expect(threw).toBe(true)
        const r = importSvg(`<svg viewBox="0 0 10 10"/>`, opts("f"))
        expect(r.paths).toHaveLength(0)
        expect(r.lossy).toBe(false)
    })
})

// Shapes

describe("svg import - basic shapes", () => {
    test("rect, rounded rect, circle, ellipse, line, polyline, polygon", () => {
        const svg = `<svg viewBox="0 0 100 100">
            <rect x="1" y="2" width="10" height="20"/>
            <rect x="0" y="0" width="20" height="10" rx="3"/>
            <circle cx="50" cy="50" r="20"/>
            <ellipse cx="50" cy="50" rx="20" ry="10"/>
            <line x1="0" y1="0" x2="10" y2="10" stroke="#000"/>
            <polyline points="0,0 10,0 10,10" stroke="#000" fill="none"/>
            <polygon points="0 0 10 0 10 10 0 0"/>
        </svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths).toHaveLength(7)
        const [rect, rrect, circle, ellipse, line, polyline, polygon] = r.paths
        expect(rect.anchors).toHaveLength(4)
        expect(rect.closed).toBe(true)
        expect(rect.anchors[2].x).toBe(11)
        expect(rect.anchors[2].y).toBe(22)
        expect(rrect.anchors).toHaveLength(8)
        assertOnCircle(circle, 50, 50, 20, 0.06)
        const eb = bounds(ellipse)
        expect(near(eb.maxX, 70)).toBe(true)
        expect(near(eb.maxY, 60)).toBe(true)
        expect(line.anchors).toHaveLength(2)
        expect(line.closed).toBe(false)
        expect(polyline.anchors).toHaveLength(3)
        expect(polyline.closed).toBe(false)
        // The repeated first point of the polygon is dropped.
        expect(polygon.anchors).toHaveLength(3)
        expect(polygon.closed).toBe(true)
    })

    test("rounded rect corners stay on the corner circles", () => {
        const r = importSvg(`<svg viewBox="0 0 100 100"><rect width="40" height="40" rx="10" fill="none" stroke="#000"/></svg>`, opts("f"))
        const pts = flattenVectorPath(r.paths[0], 12)
        // Every sample lies on the rect's boundary: either on a straight edge
        // or within tolerance of one of the four corner circles.
        for (const p of pts) {
            const onEdge = near(p.x, 0, 0.05) || near(p.x, 40, 0.05) || near(p.y, 0, 0.05) || near(p.y, 40, 0.05)
            const corners = [[10, 10], [30, 10], [30, 30], [10, 30]]
            const onCorner = corners.some(([cx, cy]) => near(Math.hypot(p.x - cx, p.y - cy), 10, 0.05))
            expect(onEdge || onCorner).toBe(true)
        }
    })

    test("rx clamps to half the width and a lone ry implies rx", () => {
        const r = importSvg(`<svg viewBox="0 0 100 100"><rect width="10" height="40" ry="30"/></svg>`, opts("f"))
        const b = bounds(r.paths[0])
        expect(near(b.maxX, 10)).toBe(true)
        expect(near(b.maxY, 40)).toBe(true)
    })

    test("degenerate shapes are dropped", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><rect width="0" height="5"/><circle r="0"/><polyline points="1,1"/></svg>`, opts("f"))
        expect(r.paths).toHaveLength(0)
    })
})

// Structure: frame membership, groups, order, wild paths, skips

describe("svg import - member structure", () => {
    test("groups become VectorGroups (inkscape:label > id > tag); paths carry frameId / parentId / document order", () => {
        const svg = `<svg viewBox="0 0 10 10">
            <g id="Layer_1" inkscape:label="Background"><rect width="1" height="1"/>
              <g><rect width="1" height="1"/></g>
            </g>
            <a href="#"><rect width="1" height="1"/></a>
            <rect width="1" height="1"/>
        </svg>`
        nextId = 0
        const r = importSvg(svg, opts("frame1"))
        expect(r.groups.map(g => g.name)).toEqual(["Background", "Group", "a"])
        for (const g of r.groups) expect(g.frameId).toBe("frame1")
        expect(r.groups[0].parentId).toBe(undefined)
        expect(r.groups[1].parentId).toBe(r.groups[0].id)
        expect(r.paths).toHaveLength(4)
        for (const p of r.paths) expect(p.frameId).toBe("frame1")
        expect(r.paths[0].parentId).toBe(r.groups[0].id)
        expect(r.paths[1].parentId).toBe(r.groups[1].id)
        expect(r.paths[2].parentId).toBe(r.groups[2].id)
        expect(r.paths[3].parentId).toBe(undefined)
        // One running document order across groups and paths.
        const orders = [...r.groups, ...r.paths].map(x => x.order as number).sort((a, b) => a - b)
        expect(orders).toEqual([0, 1, 2, 3, 4, 5, 6])
        // Ids are unique across kinds (one flat namespace for Frame States).
        const ids = new Set([...r.groups, ...r.paths].map(x => x.id))
        expect(ids.size).toBe(7)
        expect(r.stats.groups).toBe(3)
    })

    test("empty groups are not created", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><g id="empty"/><g><defs><rect width="1" height="1"/></defs></g><rect width="1" height="1"/></svg>`, opts("f"))
        expect(r.groups).toHaveLength(0)
        expect(r.paths).toHaveLength(1)
    })

    test("without a frameId paths are wild and groups are dropped", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><g><rect width="1" height="1"/></g></svg>`, opts(undefined))
        expect(r.groups).toHaveLength(0)
        expect(r.paths).toHaveLength(1)
        expect(r.paths[0].frameId).toBe(undefined)
        expect(r.paths[0].parentId).toBe(undefined)
    })

    test("nested <svg> is a group offset by x/y with its own viewBox fit", () => {
        const svg = `<svg viewBox="0 0 100 100"><svg x="10" y="20" width="20" height="20" viewBox="0 0 10 10"><rect width="10" height="10"/></svg></svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.groups).toHaveLength(1)
        const b = bounds(r.paths[0])
        expect(b.minX).toBe(10)
        expect(b.minY).toBe(20)
        expect(b.maxX).toBe(30)
        expect(b.maxY).toBe(40)
    })

    test("unsupported rendered elements are counted and reported; defs content is never rendered", () => {
        const svg = `<svg viewBox="0 0 10 10">
            <defs><rect id="r" width="1" height="1"/><symbol id="s"><rect width="1" height="1"/></symbol></defs>
            <use href="#r"/><use xlink:href="#s"/>
            <text x="0" y="5">hi</text>
            <image href="data:image/png;base64,AAAA" width="1" height="1"/>
            <rect width="1" height="1"/>
        </svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths).toHaveLength(1)
        expect(r.stats.skipped).toEqual({ use: 2, text: 1, image: 1 })
        expect(r.lossy).toBe(true)
        expect(describeSvgImportLoss(r.stats)).toBe("skipped 2 use, 1 text, 1 image")
    })

    test("a compound path stays ONE path with newSubpath contour breaks (holes survive)", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><path fill-rule="evenodd" d="M0 0h10v10h-10z M2 2h6v6h-6z"/></svg>`, opts("f"))
        expect(r.paths).toHaveLength(1)
        expect(r.paths[0].anchors).toHaveLength(8)
        expect(r.paths[0].anchors.map(a => a.newSubpath === true)).toEqual([false, false, false, false, true, false, false, false])
        expect(r.paths[0].closed).toBe(true)
        expect(r.paths[0].style.fillRule).toBe("evenodd")
        expect(r.stats.splitPaths).toBe(0)
        expect(r.lossy).toBe(false)
        // The emitted d-string carries both contours, each closed.
        const d = vectorPathToSvgPath(r.paths[0])
        expect((d.match(/M /g) ?? []).length).toBe(2)
        expect((d.match(/Z/g) ?? []).length).toBe(2)
    })

    test("a path mixing open and closed contours splits in two and is counted", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><path stroke="#000" fill="none" d="M0 0h10v10h-10z M2 2 L 8 8"/></svg>`, opts("f"))
        expect(r.paths).toHaveLength(2)
        expect(r.paths[0].closed).toBe(true)
        expect(r.paths[1].closed).toBe(false)
        expect(r.stats.splitPaths).toBe(1)
        expect(describeSvgImportLoss(r.stats)).toBe("1 mixed open/closed path split")
    })

    test("<switch> renders only its first candidate", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><switch><rect width="1" height="1"/><rect width="2" height="2"/></switch></svg>`, opts("f"))
        expect(r.paths).toHaveLength(1)
    })
})

// Exporter-shaped fixtures

describe("svg import - exporter fixtures", () => {
    test("Figma-style export: absolute paths, fill-rule/clip-rule attrs, nested groups", () => {
        const svg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
<g clip-path="url(#clip0)">
<path fill-rule="evenodd" clip-rule="evenodd" d="M12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2ZM4 12C4 7.58172 7.58172 4 12 4C16.4183 4 20 7.58172 20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12Z" fill="#1E1E1E"/>
</g>
<defs><clipPath id="clip0"><rect width="24" height="24" fill="white"/></clipPath></defs>
</svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.width).toBe(24)
        expect(r.paths).toHaveLength(1) // outer ring + inner hole = one compound path
        expect(r.groups).toHaveLength(1)
        expect(r.paths[0].style.fill).toBe("#1e1e1e")
        expect(r.paths[0].style.fillRule).toBe("evenodd")
        const [outer, inner] = contourRanges(r.paths[0].anchors)
        const contourPath = (s: number, e: number) => pathOf(r.paths[0].anchors.slice(s, e + 1).map(a => ({ ...a, newSubpath: false })), true)
        assertOnCircle(contourPath(outer[0], outer[1]), 12, 12, 10, 0.05)
        assertOnCircle(contourPath(inner[0], inner[1]), 12, 12, 8, 0.05)
    })

    test("Inkscape-style export: mm units, layer groups with labels, style attrs, relative path data", () => {
        const svg = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg width="210mm" height="297mm" viewBox="0 0 210 297" version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape">
  <sodipodi:namedview id="namedview1" />
  <g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1">
    <path style="fill:#ff0000;stroke:#000000;stroke-width:0.5;stroke-linejoin:round" d="m 10,10 20,0 0,20 -20,0 z" id="rect1" />
    <circle style="fill:none;stroke:#0000ff;stroke-width:1" cx="100" cy="100" r="30" transform="translate(5,5)" />
  </g>
</svg>`
        const r = importSvg(svg, opts("f"))
        const scale = 96 / 25.4
        expect(near(r.width, 210 * scale, 0.01)).toBe(true)
        expect(r.groups).toHaveLength(1)
        expect(r.groups[0].name).toBe("Layer 1")
        expect(r.paths).toHaveLength(2)
        expect(r.paths[0].style.fill).toBe("#ff0000")
        expect(r.paths[0].style.strokeJoin).toBe("round")
        expect(near(r.paths[0].style.strokeWidth, 0.5 * scale)).toBe(true)
        const b = bounds(r.paths[0])
        expect(near(b.minX, 10 * scale)).toBe(true)
        expect(near(b.maxX, 30 * scale)).toBe(true)
        assertOnCircle(r.paths[1], 105 * scale, 105 * scale, 30 * scale, 0.3)
    })

    test("Illustrator-style export: class-based styles, Layer group ids, pt-free numeric size", () => {
        const svg = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27.0.0 -->
<svg version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" x="0px" y="0px" viewBox="0 0 200 100" style="enable-background:new 0 0 200 100;" xml:space="preserve">
<style type="text/css">
	.st0{fill:#E6007E;}
	.st1{fill:none;stroke:#1D1D1B;stroke-width:3;stroke-miterlimit:10;}
</style>
<g id="Shapes">
	<polygon class="st0" points="10,90 60,10 110,90 "/>
	<rect x="120" y="20" class="st1" width="60" height="60"/>
</g>
</svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.width).toBe(200)
        expect(r.height).toBe(100)
        expect(r.groups[0].name).toBe("Shapes")
        expect(r.paths[0].style.fill).toBe("#e6007e")
        expect(r.paths[0].anchors).toHaveLength(3)
        expect(r.paths[1].style.fill).toBe("none")
        expect(r.paths[1].style.stroke).toBe("#1d1d1b")
        expect(r.paths[1].style.strokeWidth).toBe(3)
        expect(r.lossy).toBe(false)
    })
})

/** A mask's geometry as a path, for the flatten helpers. */
const maskPath = (m: { anchors: VectorAnchor[]; closed: boolean }): VectorPath => pathOf(m.anchors, m.closed)

describe("svg import - clip-path and what is not rendered (#1006)", () => {
    const CIRCLE_CLIP = `<defs><clipPath id="c"><circle cx="50" cy="50" r="30"/></clipPath></defs>`

    test("a clip-path that cuts a group becomes that group's mask", () => {
        const r = importSvg(`<svg viewBox="0 0 100 100">${CIRCLE_CLIP}<g id="art" clip-path="url(#c)"><rect width="100" height="100" fill="#f00"/></g></svg>`, opts("f"))
        expect(r.groups).toHaveLength(1)
        const masks = r.groups[0].masks ?? []
        expect(masks).toHaveLength(1)
        expect(masks[0].mode).toBe("add")
        assertOnCircle(maskPath(masks[0]), 50, 50, 30, 0.05)
        expect(r.paths[0].parentId).toBe(r.groups[0].id)
        expect(r.lossy).toBe(false)
    })

    test("a clip-path on a shape wraps it in a masked group; the element's transform moves the clip too", () => {
        const r = importSvg(`<svg viewBox="0 0 200 100">${CIRCLE_CLIP}<rect transform="translate(100 0)" width="100" height="100" clip-path="url(#c)"/></svg>`, opts("f"))
        expect(r.groups).toHaveLength(1)
        expect(r.paths[0].parentId).toBe(r.groups[0].id)
        assertOnCircle(maskPath(r.groups[0].masks![0]), 150, 50, 30, 0.05)
    })

    test("clipPathUnits objectBoundingBox scales the clip to the element's box", () => {
        const svg = `<svg viewBox="0 0 100 100"><defs><clipPath id="c" clipPathUnits="objectBoundingBox"><circle cx=".5" cy=".5" r=".5"/></clipPath></defs>
            <rect x="10" y="20" width="40" height="40" clip-path="url(#c)"/></svg>`
        const r = importSvg(svg, opts("f"))
        assertOnCircle(maskPath(r.groups[0].masks![0]), 30, 40, 20, 0.05)
    })

    test("several clip shapes are one union; an even-odd single shape keeps its hole", () => {
        const union = importSvg(`<svg viewBox="0 0 100 100"><defs><clipPath id="c"><rect width="20" height="20"/><rect x="50" width="20" height="20"/></clipPath></defs>
            <rect width="100" height="100" clip-path="url(#c)"/></svg>`, opts("f"))
        expect(union.groups[0].masks!.map(m => m.mode)).toEqual(["add", "add"])
        const ring = importSvg(`<svg viewBox="0 0 100 100"><defs><clipPath id="c"><path clip-rule="evenodd" d="M0 0H100V100H0Z M25 25H75V75H25Z"/></clipPath></defs>
            <rect width="100" height="100" clip-path="url(#c)"/></svg>`, opts("f"))
        expect(ring.groups[0].masks!.map(m => m.mode)).toEqual(["add", "difference"])
        expect(ring.lossy).toBe(false)
    })

    test("a clip shape given by <use> is resolved", () => {
        const svg = `<svg viewBox="0 0 100 100"><defs><circle id="dot" cx="0" cy="0" r="30"/><clipPath id="c"><use href="#dot" x="50" y="50"/></clipPath></defs>
            <rect width="100" height="100" clip-path="url(#c)"/></svg>`
        const r = importSvg(svg, opts("f"))
        assertOnCircle(maskPath(r.groups[0].masks![0]), 50, 50, 30, 0.05)
        expect(r.lossy).toBe(false)
    })

    test("an empty clipPath hides the element", () => {
        const r = importSvg(`<svg viewBox="0 0 10 10"><defs><clipPath id="c"/></defs><rect width="5" height="5" clip-path="url(#c)"/><rect width="1" height="1"/></svg>`, opts("f"))
        expect(r.paths).toHaveLength(1)
    })

    test("a clip that holds all the content (Figma's artboard clip) adds no mask and no toast", () => {
        const svg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><g clip-path="url(#clip0)">
            <circle cx="12" cy="12" r="10" stroke="#000" stroke-width="2"/><rect x="0" y="0" width="24" height="24" fill="#fff" fill-opacity="0"/>
            <path d="M2 12H22" stroke="#000"/></g>
            <defs><clipPath id="clip0"><rect width="24" height="24" fill="white"/></clipPath></defs></svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.groups).toHaveLength(1)
        expect(r.groups[0].masks).toBe(undefined)
        expect(r.stats.skipped).toEqual({})
        expect(r.lossy).toBe(false)
    })

    test("without a frame a clip has nowhere to go: a cutting one is counted, a holding one is not", () => {
        const cut = importSvg(`<svg viewBox="0 0 100 100">${CIRCLE_CLIP}<rect width="100" height="100" clip-path="url(#c)"/></svg>`, opts(undefined))
        expect(cut.stats.skipped).toEqual({ "clip-path": 1 })
        expect(describeSvgImportLoss(cut.stats)).toBe("skipped 1 clip-path")
        const holds = importSvg(`<svg viewBox="0 0 100 100">${CIRCLE_CLIP}<rect x="40" y="40" width="20" height="20" clip-path="url(#c)"/></svg>`, opts(undefined))
        expect(holds.lossy).toBe(false)
    })

    test("mask, filter and markers are counted where they are used, not where they are defined", () => {
        const svg = `<svg viewBox="0 0 100 100"><defs>
              <mask id="m"><rect width="50" height="50" fill="#fff"/></mask><mask id="unused"><rect width="1" height="1"/></mask>
              <filter id="f"><feGaussianBlur stdDeviation="2"/></filter>
              <marker id="a"><path d="M0 0L5 5"/></marker>
            </defs>
            <rect width="10" height="10" mask="url(#m)"/>
            <g filter="url(#f)"><rect width="10" height="10"/></g>
            <path d="M0 0L50 50" stroke="#000" style="marker-end: url(#a)"/>
            <rect width="10" height="10" mask="url(#missing)"/>
        </svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths).toHaveLength(4)
        expect(r.stats.skipped).toEqual({ mask: 1, filter: 1, marker: 1 })
        expect(r.lossy).toBe(true)
        expect(describeSvgImportLoss(r.stats)).toBe("skipped 1 mask, 1 filter, 1 marker")
    })

    test("a pattern paint is counted as a skipped pattern, not a flattened gradient", () => {
        const svg = `<svg viewBox="0 0 10 10"><defs><pattern id="pat" width="1" height="1"><rect width="1" height="1"/></pattern></defs>
            <rect width="5" height="5" fill="url(#pat)"/></svg>`
        const r = importSvg(svg, opts("f"))
        expect(r.paths[0].style.fill).toBe("#808080")
        expect(r.stats.flattenedPaints).toBe(0)
        expect(r.stats.skipped).toEqual({ pattern: 1 })
    })
})
