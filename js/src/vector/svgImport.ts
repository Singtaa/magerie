// SVG file import (#619): an .svg document -> Frame members.
//
// One-shot ingest, never a hot path, so JS next to the anchor model. Pure: no
// DOM, no filesystem, ids from the caller's `newId`; unit-tests without a harness.
//
// What it maps (Figma parity where Figma's behaviour is known, see #619):
//   <svg>            frame size from width/height (CSS absolute units at 96 dpi,
//                    Figma ignores units; we convert), viewBox content scaled to
//                    fit (preserveAspectRatio meet/slice/none + alignment)
//   <g> <a> <svg>    VectorGroup (name: inkscape:label > id > tag); nested <svg>
//                    is a group because frames do not nest
//   <path>           d -> cubic anchors; a compound path stays ONE VectorPath
//                    (contours flagged `newSubpath`, #620) so holes survive
//   rect/circle/ellipse/line/polyline/polygon -> anchors
//   transform=       full 2x3 affine composed through the tree (points get the
//                    matrix, relative handles get the linear part); stroke
//                    width scales by sqrt(|det|) (SVG WG / Inkscape heuristic)
//   styles           presentation attrs < <style> rules (tag/.class/#id) <
//                    style="", inherited through groups; opacity folds into the
//                    colour alpha; url(#gradient) -> first stop colour
//   clip-path        the group's masks (a shape gets a masked wrapper group); a
//                    clip holding all the content (Figma's artboard) is dropped
// Counted in `stats.skipped` where used: <use>/<symbol>, <text>, <image>, mask,
// filter, marker, pattern paint (drawn grey), a clip-path with no Frame or unbuildable.

import type { VectorAnchor, VectorPath, VectorPathStyle, VectorGroup } from "../graph-model"
import { ellipseAnchors, lineAnchors, rectAnchors } from "./shapes"
import { anchorsBounds, clipHolds, type ClipShape } from "./svgClip"
import { parseColor, clamp01, toHex } from "./svgColor"
import type { Affine, SvgImportOptions, SvgImportResult, SvgImportStats } from "./types"

// Public surface

/** Parse an SVG document into frame members. Throws only when the text has no
 *  <svg> root; every other problem degrades to a skip counted in `stats`. */
export function importSvg(text: string, options: SvgImportOptions): SvgImportResult {
    const root = findSvgRoot(parseXml(text))
    if (!root) throw new Error("Not an SVG document (no <svg> root)")

    const ctx = new ImportContext(root, options)
    const { width, height, rootMatrix } = resolveRootSizing(root, ctx)

    // Uniform fit under the size cap, then the caller's scale, then the origin.
    const maxSide = options.maxSide ?? DEFAULT_MAX_SIDE
    const capScale = Math.max(width, height) > maxSide ? maxSide / Math.max(width, height) : 1
    const worldScale = capScale * (options.scale ?? 1)
    const origin = options.origin ?? { x: 0, y: 0 }
    const worldMatrix: Affine = [worldScale, 0, 0, worldScale, origin.x, origin.y]
    const ctm = affineMultiply(worldMatrix, rootMatrix)

    const inherited = ctx.resolveStyle(root, ROOT_STYLE)
    ctx.walkChildren(root, ctm, inherited, undefined)

    const stats = ctx.stats
    const lossy = stats.splitPaths > 0 || stats.flattenedPaints > 0 || Object.keys(stats.skipped).length > 0
    return {
        width: width * worldScale,
        height: height * worldScale,
        paths: ctx.paths,
        groups: ctx.groups,
        stats,
        lossy,
    }
}

/** One-line toast suffix describing what an import lost. Empty when nothing. */
export function describeSvgImportLoss(stats: SvgImportStats): string {
    const parts: string[] = []
    if (stats.splitPaths > 0) parts.push(`${stats.splitPaths} mixed open/closed path${stats.splitPaths === 1 ? "" : "s"} split`)
    if (stats.flattenedPaints > 0) parts.push(`${stats.flattenedPaints} gradient${stats.flattenedPaints === 1 ? "" : "s"} flattened`)
    const skipped = Object.entries(stats.skipped)
    if (skipped.length > 0) {
        parts.push("skipped " + skipped.map(([tag, n]) => `${n} ${tag}`).join(", "))
    }
    return parts.join("; ")
}

// Minimal XML tokenizer -> element tree

export interface XmlElement {
    /** Local tag name, namespace prefix stripped, lower-cased. */
    name: string
    /** Attributes by name as written (prefixes kept: `xlink:href`, `inkscape:label`). */
    attrs: Record<string, string>
    children: XmlElement[]
    /** Concatenated character data of the element (used for <style>). */
    text: string
}

/** Tolerant XML parse: prolog, doctype (with internal subset), comments,
 *  CDATA, processing instructions, entities in attributes and text. Unclosed
 *  or mis-nested tags close at the nearest matching ancestor; stray closers
 *  are ignored. Returns the top-level elements. Exported for tests. */
export function parseXml(text: string): XmlElement[] {
    const roots: XmlElement[] = []
    const stack: XmlElement[] = []
    const n = text.length
    let i = 0
    const appendText = (s: string) => {
        const parent = stack[stack.length - 1]
        if (parent && s.length > 0) parent.text += decodeEntities(s)
    }
    while (i < n) {
        const lt = text.indexOf("<", i)
        if (lt < 0) { appendText(text.slice(i)); break }
        if (lt > i) appendText(text.slice(i, lt))
        i = lt
        if (text.startsWith("<!--", i)) {
            const end = text.indexOf("-->", i + 4)
            i = end < 0 ? n : end + 3
            continue
        }
        if (text.startsWith("<![CDATA[", i)) {
            const end = text.indexOf("]]>", i + 9)
            const body = end < 0 ? text.slice(i + 9) : text.slice(i + 9, end)
            const parent = stack[stack.length - 1]
            if (parent) parent.text += body
            i = end < 0 ? n : end + 3
            continue
        }
        if (text.startsWith("<!", i)) {
            // DOCTYPE, possibly with an internal subset [ ... ].
            let depth = 0
            let j = i + 2
            for (; j < n; j++) {
                const ch = text[j]
                if (ch === "[") depth++
                else if (ch === "]") depth--
                else if (ch === ">" && depth <= 0) break
            }
            i = j + 1
            continue
        }
        if (text.startsWith("<?", i)) {
            const end = text.indexOf("?>", i + 2)
            i = end < 0 ? n : end + 2
            continue
        }
        if (text.startsWith("</", i)) {
            const end = text.indexOf(">", i + 2)
            const rawName = (end < 0 ? text.slice(i + 2) : text.slice(i + 2, end)).trim()
            const name = localName(rawName)
            // Pop to the nearest open element with this name; ignore strays.
            for (let k = stack.length - 1; k >= 0; k--) {
                if (stack[k].name === name) { stack.length = k; break }
            }
            i = end < 0 ? n : end + 1
            continue
        }
        // Start tag.
        let j = i + 1
        while (j < n && !isSpace(text[j]) && text[j] !== ">" && text[j] !== "/") j++
        const el: XmlElement = { name: localName(text.slice(i + 1, j)), attrs: {}, children: [], text: "" }
        let selfClosing = false
        while (j < n) {
            while (j < n && isSpace(text[j])) j++
            if (j >= n) break
            if (text[j] === ">") { j++; break }
            if (text[j] === "/") {
                selfClosing = true
                j++
                continue
            }
            let k = j
            while (k < n && !isSpace(text[k]) && text[k] !== "=" && text[k] !== ">" && text[k] !== "/") k++
            const attrName = text.slice(j, k)
            j = k
            while (j < n && isSpace(text[j])) j++
            if (text[j] === "=") {
                j++
                while (j < n && isSpace(text[j])) j++
                const q = text[j]
                if (q === "\"" || q === "'") {
                    const close = text.indexOf(q, j + 1)
                    const value = close < 0 ? text.slice(j + 1) : text.slice(j + 1, close)
                    el.attrs[attrName] = decodeEntities(value)
                    j = close < 0 ? n : close + 1
                } else {
                    let e = j
                    while (e < n && !isSpace(text[e]) && text[e] !== ">") e++
                    el.attrs[attrName] = decodeEntities(text.slice(j, e))
                    j = e
                }
            } else if (attrName.length > 0) {
                el.attrs[attrName] = ""
            } else {
                j++
            }
        }
        const parent = stack[stack.length - 1]
        if (parent) parent.children.push(el)
        else roots.push(el)
        if (!selfClosing) stack.push(el)
        i = j
    }
    return roots
}

function isSpace(ch: string): boolean {
    return ch === " " || ch === "\n" || ch === "\r" || ch === "\t"
}

function localName(raw: string): string {
    const colon = raw.indexOf(":")
    return (colon >= 0 ? raw.slice(colon + 1) : raw).toLowerCase()
}

function decodeEntities(s: string): string {
    if (s.indexOf("&") < 0) return s
    return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, body: string) => {
        if (body[0] === "#") {
            const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
            return Number.isFinite(code) ? String.fromCodePoint(code) : m
        }
        switch (body) {
            case "amp": return "&"
            case "lt": return "<"
            case "gt": return ">"
            case "quot": return "\""
            case "apos": return "'"
        }
        return m
    })
}

function findSvgRoot(elements: XmlElement[]): XmlElement | null {
    for (const el of elements) {
        if (el.name === "svg") return el
        const nested = findSvgRoot(el.children)
        if (nested) return nested
    }
    return null
}

// Affine matrices  [a b c d e f]  =>  x' = a x + c y + e ; y' = b x + d y + f

const IDENTITY: Affine = [1, 0, 0, 1, 0, 0]

/** left * right (apply `right` first, then `left`). */
export function affineMultiply(l: Affine, r: Affine): Affine {
    return [
        l[0] * r[0] + l[2] * r[1],
        l[1] * r[0] + l[3] * r[1],
        l[0] * r[2] + l[2] * r[3],
        l[1] * r[2] + l[3] * r[3],
        l[0] * r[4] + l[2] * r[5] + l[4],
        l[1] * r[4] + l[3] * r[5] + l[5],
    ]
}

/** Parse an SVG `transform` list into one matrix. Unknown functions are
 *  ignored. Exported for tests. */
export function parseTransform(value: string | undefined): Affine {
    if (!value) return IDENTITY
    let m: Affine = IDENTITY
    const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g
    let match: RegExpExecArray | null
    while ((match = re.exec(value)) !== null) {
        const fn = match[1].toLowerCase()
        const args = parseNumberList(match[2])
        let t: Affine | null = null
        switch (fn) {
            case "matrix":
                if (args.length >= 6) t = [args[0], args[1], args[2], args[3], args[4], args[5]]
                break
            case "translate":
                t = [1, 0, 0, 1, args[0] ?? 0, args[1] ?? 0]
                break
            case "scale":
                t = [args[0] ?? 1, 0, 0, args[1] ?? args[0] ?? 1, 0, 0]
                break
            case "rotate": {
                const a = ((args[0] ?? 0) * Math.PI) / 180
                const c = Math.cos(a), s = Math.sin(a)
                t = [c, s, -s, c, 0, 0]
                if (args.length >= 3) {
                    const cx = args[1], cy = args[2]
                    t = affineMultiply([1, 0, 0, 1, cx, cy], affineMultiply(t, [1, 0, 0, 1, -cx, -cy]))
                }
                break
            }
            case "skewx":
                t = [1, 0, Math.tan(((args[0] ?? 0) * Math.PI) / 180), 1, 0, 0]
                break
            case "skewy":
                t = [1, Math.tan(((args[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]
                break
        }
        if (t) m = affineMultiply(m, t)
    }
    return m
}

/** Points get the full matrix; relative handles get the linear part only
 *  (the rule from vector/transform.ts, generalised to skew). */
function applyAffineToAnchors(anchors: readonly VectorAnchor[], m: Affine): VectorAnchor[] {
    const [a, b, c, d, e, f] = m
    return anchors.map(p => ({
        ...p,
        x: a * p.x + c * p.y + e,
        y: b * p.x + d * p.y + f,
        inDx: a * p.inDx + c * p.inDy,
        inDy: b * p.inDx + d * p.inDy,
        outDx: a * p.outDx + c * p.outDy,
        outDy: b * p.outDx + d * p.outDy,
    }))
}

function affineLengthScale(m: Affine): number {
    return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
}

function parseNumberList(s: string): number[] {
    const out: number[] = []
    const re = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g
    let match: RegExpExecArray | null
    while ((match = re.exec(s)) !== null) out.push(parseFloat(match[0]))
    return out
}

// Root sizing: width/height units, viewBox fit, preserveAspectRatio

const DEFAULT_MAX_SIDE = 4096
const DEFAULT_SIZE = 512

/** CSS absolute lengths to px at 96 dpi (css-values-3 §6.2). Relative units
 *  (em, %, ex) have no reference here and resolve to undefined. */
export function parseLength(value: string | undefined): number | undefined {
    if (value === undefined) return undefined
    const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([a-zA-Z%]*)\s*$/.exec(value)
    if (!m) return undefined
    const n = parseFloat(m[1])
    if (!Number.isFinite(n)) return undefined
    switch (m[2].toLowerCase()) {
        case "":
        case "px": return n
        case "in": return n * 96
        case "cm": return (n * 96) / 2.54
        case "mm": return (n * 96) / 25.4
        case "q": return (n * 96) / 25.4 / 4
        case "pt": return (n * 96) / 72
        case "pc": return n * 16
        default: return undefined
    }
}

function parseViewBox(value: string | undefined): { x: number; y: number; w: number; h: number } | undefined {
    if (!value) return undefined
    const p = parseNumberList(value)
    if (p.length < 4 || !(p[2] > 0) || !(p[3] > 0)) return undefined
    return { x: p[0], y: p[1], w: p[2], h: p[3] }
}

/** The viewBox -> viewport matrix per SVG 2 §8.8 for the given
 *  preserveAspectRatio. Exported for tests. */
export function viewBoxMatrix(
    vb: { x: number; y: number; w: number; h: number },
    vpW: number, vpH: number,
    preserveAspectRatio: string | undefined,
): Affine {
    const par = (preserveAspectRatio ?? "").trim().split(/\s+/)
    const align = (par[0] ?? "xMidYMid") || "xMidYMid"
    const meetOrSlice = par[1] ?? "meet"
    let sx = vpW / vb.w
    let sy = vpH / vb.h
    if (align.toLowerCase() !== "none") {
        const s = meetOrSlice === "slice" ? Math.max(sx, sy) : Math.min(sx, sy)
        sx = s
        sy = s
    }
    let tx = -vb.x * sx
    let ty = -vb.y * sy
    const lower = align.toLowerCase()
    if (lower !== "none") {
        const slackX = vpW - vb.w * sx
        const slackY = vpH - vb.h * sy
        if (lower.startsWith("xmid")) tx += slackX / 2
        else if (lower.startsWith("xmax")) tx += slackX
        if (lower.endsWith("ymid")) ty += slackY / 2
        else if (lower.endsWith("ymax")) ty += slackY
    }
    return [sx, 0, 0, sy, tx, ty]
}

function resolveRootSizing(root: XmlElement, ctx: ImportContext): { width: number; height: number; rootMatrix: Affine } {
    const vb = parseViewBox(root.attrs.viewBox ?? root.attrs.viewbox)
    let w = parseLength(root.attrs.width)
    let h = parseLength(root.attrs.height)
    if (w !== undefined && !(w > 0)) w = undefined
    if (h !== undefined && !(h > 0)) h = undefined
    if (vb) {
        // One missing dimension follows the viewBox aspect (SVG 2 §8.8 auto).
        if (w === undefined && h === undefined) { w = vb.w; h = vb.h }
        else if (w === undefined) w = (h as number) * (vb.w / vb.h)
        else if (h === undefined) h = w * (vb.h / vb.w)
        return { width: w, height: h as number, rootMatrix: viewBoxMatrix(vb, w, h as number, root.attrs.preserveAspectRatio) }
    }
    if (w !== undefined && h !== undefined) return { width: w, height: h, rootMatrix: IDENTITY }
    // No viewBox and no usable size: measure the content in user units.
    const bounds = ctx.measureContentBounds(root)
    if (bounds) {
        const bw = Math.max(1, bounds.maxX)
        const bh = Math.max(1, bounds.maxY)
        return { width: w ?? bw, height: h ?? bh, rootMatrix: IDENTITY }
    }
    return { width: w ?? DEFAULT_SIZE, height: h ?? DEFAULT_SIZE, rootMatrix: IDENTITY }
}

// Styles

interface ResolvedStyle {
    fill: string            // colour keyword/hex/url or "none"
    fillOpacity: number
    fillRule: "nonzero" | "evenodd"
    stroke: string
    strokeOpacity: number
    strokeWidth: number
    strokeLinecap: "butt" | "round" | "square"
    strokeLinejoin: "miter" | "round" | "bevel"
    strokeDasharray: number[] | undefined
    /** Group opacity compounded down the tree (opacity is NOT inherited in
     *  CSS; a group's opacity applies to its composited subtree - folding it
     *  into each child is the flat-model approximation). */
    opacity: number
    color: string           // the `color` property, for currentColor
    display: string
    visibility: string
    /** Not inherited: the element's own. */
    clipPath: string
    mask: string
    filter: string
    clipRule: "nonzero" | "evenodd"
    markerStart: string
    markerMid: string
    markerEnd: string
}

const ROOT_STYLE: ResolvedStyle = {
    // eslint-disable-next-line magerie/no-raw-hex-colors -- the SVG spec's initial fill (document data, not theme chrome)
    fill: "#000000",
    fillOpacity: 1,
    fillRule: "nonzero",
    stroke: "none",
    strokeOpacity: 1,
    strokeWidth: 1,
    strokeLinecap: "butt",
    strokeLinejoin: "miter",
    strokeDasharray: undefined,
    opacity: 1,
    color: "",
    display: "inline",
    visibility: "visible",
    clipPath: "",
    mask: "",
    filter: "",
    clipRule: "nonzero",
    markerStart: "",
    markerMid: "",
    markerEnd: "",
}

const STYLE_PROPS = new Set([
    "fill", "fill-opacity", "fill-rule", "stroke", "stroke-opacity", "stroke-width",
    "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "opacity", "color",
    "display", "visibility", "clip-path", "clip-rule", "mask", "filter",
    "marker", "marker-start", "marker-mid", "marker-end",
])

function parseDeclarations(css: string, into: Record<string, string>): void {
    for (const decl of css.split(";")) {
        const colon = decl.indexOf(":")
        if (colon < 0) continue
        const key = decl.slice(0, colon).trim().toLowerCase()
        let value = decl.slice(colon + 1).trim()
        if (value.endsWith("!important")) value = value.slice(0, -10).trim()
        if (STYLE_PROPS.has(key) && value.length > 0) into[key] = value
    }
}

export interface CssRule {
    /** "tag" | ".class" | "#id" | "tag.class" */
    tag?: string
    cls?: string
    id?: string
    specificity: number
    order: number
    decls: Record<string, string>
}

/** Minimal stylesheet: simple selectors only (tag, .class, #id, tag.class and
 *  comma lists). Anything else - descendant/child/attribute selectors,
 *  pseudo-classes, @-rules - is skipped. Exported for tests. */
export function parseStylesheet(css: string): CssRule[] {
    const rules: CssRule[] = []
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "")
    // Drop @-rules with blocks (@media, @font-face) wholesale.
    const noAt = stripped.replace(/@[^{]*\{[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, "")
    const re = /([^{}]+)\{([^{}]*)\}/g
    let match: RegExpExecArray | null
    let order = 0
    while ((match = re.exec(noAt)) !== null) {
        const decls: Record<string, string> = {}
        parseDeclarations(match[2], decls)
        if (Object.keys(decls).length === 0) continue
        for (const rawSel of match[1].split(",")) {
            const sel = rawSel.trim()
            const m = /^([a-zA-Z][\w-]*)?(?:\.([\w-]+))?(?:#([\w-]+))?$/.exec(sel)
            if (!m || sel.length === 0) continue
            const rule: CssRule = { specificity: 0, order: order++, decls }
            if (m[1]) { rule.tag = m[1].toLowerCase(); rule.specificity += 1 }
            if (m[2]) { rule.cls = m[2]; rule.specificity += 10 }
            if (m[3]) { rule.id = m[3]; rule.specificity += 100 }
            rules.push(rule)
        }
    }
    return rules
}

function collectStylesheets(el: XmlElement, into: CssRule[]): void {
    if (el.name === "style") {
        into.push(...parseStylesheet(el.text))
        return
    }
    for (const c of el.children) collectStylesheets(c, into)
}

// Path data -> anchors

export interface Subpath {
    anchors: VectorAnchor[]
    closed: boolean
}

/** A cubic segment accumulator: p0 is the previous on-curve point. */
class SubpathBuilder {
    anchors: VectorAnchor[] = []
    closed = false
    private startX = 0
    private startY = 0

    constructor(x: number, y: number) {
        this.startX = x
        this.startY = y
        this.anchors.push(anchorAt(x, y))
    }

    get lastX(): number { return this.anchors[this.anchors.length - 1].x }
    get lastY(): number { return this.anchors[this.anchors.length - 1].y }

    lineTo(x: number, y: number): void {
        this.anchors.push(anchorAt(x, y))
    }

    cubicTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void {
        const prev = this.anchors[this.anchors.length - 1]
        prev.outDx = c1x - prev.x
        prev.outDy = c1y - prev.y
        const next = anchorAt(x, y)
        next.inDx = c2x - x
        next.inDy = c2y - y
        this.anchors.push(next)
    }

    close(): void {
        this.closed = true
        // Z back to a coincident start folds the last anchor into the first so
        // the closing segment keeps its curvature (a circle drawn as 4 cubics
        // + Z has 4 anchors, not 5 with a zero-length closer).
        if (this.anchors.length >= 2) {
            const first = this.anchors[0]
            const last = this.anchors[this.anchors.length - 1]
            if (Math.abs(last.x - first.x) < EPS && Math.abs(last.y - first.y) < EPS) {
                first.inDx = last.inDx
                first.inDy = last.inDy
                this.anchors.pop()
            }
        }
    }

    finish(): Subpath {
        for (const a of this.anchors) a.corner = isCornerAnchor(a)
        return { anchors: this.anchors, closed: this.closed }
    }

    get start(): { x: number; y: number } { return { x: this.startX, y: this.startY } }
}

const EPS = 1e-6

function anchorAt(x: number, y: number): VectorAnchor {
    return { x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }
}

/** Editing hint: smooth when the two handles are collinear and opposed
 *  (both present); a single-sided or bent joint edits as a corner. */
function isCornerAnchor(a: VectorAnchor): boolean {
    const inLen = Math.hypot(a.inDx, a.inDy)
    const outLen = Math.hypot(a.outDx, a.outDy)
    if (inLen < EPS && outLen < EPS) return true
    if (inLen < EPS || outLen < EPS) return true
    const cross = a.inDx * a.outDy - a.inDy * a.outDx
    const dot = a.inDx * a.outDx + a.inDy * a.outDy
    // Opposed (dot < 0) and nearly collinear.
    return !(dot < 0 && Math.abs(cross) <= 1e-3 * inLen * outLen)
}

/** Tokenize + interpret SVG path data into subpaths of cubic anchors. Every
 *  command incl. relative forms; Q/T elevated to cubics; A converted via the
 *  W3C endpoint-to-centre notes. A malformed tail stops parsing and keeps
 *  what was read (browsers render up to the error the same way). Exported
 *  for tests. */
export function parsePathData(d: string): Subpath[] {
    const out: Subpath[] = []
    const tokens = tokenizePathData(d)
    let i = 0
    const st: { cur: SubpathBuilder | null } = { cur: null }
    let cx = 0, cy = 0
    // Reflection state for S/T.
    let lastCmd = ""
    let lastCtrlX = 0, lastCtrlY = 0
    const flush = () => {
        const c = st.cur
        if (c && (c.anchors.length >= 2 || c.closed)) out.push(c.finish())
        st.cur = null
    }
    const num = (): number | undefined => {
        const t = tokens[i]
        if (t === undefined || typeof t !== "number") return undefined
        i++
        return t
    }
    const ensure = (): SubpathBuilder => {
        if (!st.cur) st.cur = new SubpathBuilder(cx, cy)
        return st.cur
    }

    let cmd = ""
    outer: while (i < tokens.length) {
        const t = tokens[i]
        if (typeof t === "string") {
            cmd = t
            i++
            if (cmd === "Z" || cmd === "z") {
                if (st.cur) {
                    st.cur.close()
                    const s = st.cur.start
                    cx = s.x
                    cy = s.y
                    flush()
                    // A subsequent drawing command without M starts at the
                    // closed subpath's start point.
                }
                lastCmd = "Z"
                continue
            }
        } else if (cmd === "") {
            break
        } else if (cmd === "M") {
            cmd = "L"
        } else if (cmd === "m") {
            cmd = "l"
        }
        const rel = cmd === cmd.toLowerCase()
        const C = cmd.toUpperCase()
        // A drawing command with no open subpath (after Z, or a d that skips
        // the initial M) starts one at the CURRENT point, before the command
        // moves it.
        if (C !== "M") ensure()
        switch (C) {
            case "M": {
                const x = num(), y = num()
                if (x === undefined || y === undefined) break outer
                flush()
                cx = rel ? cx + x : x
                cy = rel ? cy + y : y
                st.cur = new SubpathBuilder(cx, cy)
                lastCmd = "M"
                break
            }
            case "L": {
                const x = num(), y = num()
                if (x === undefined || y === undefined) break outer
                cx = rel ? cx + x : x
                cy = rel ? cy + y : y
                ensure().lineTo(cx, cy)
                lastCmd = "L"
                break
            }
            case "H": {
                const x = num()
                if (x === undefined) break outer
                cx = rel ? cx + x : x
                ensure().lineTo(cx, cy)
                lastCmd = "L"
                break
            }
            case "V": {
                const y = num()
                if (y === undefined) break outer
                cy = rel ? cy + y : y
                ensure().lineTo(cx, cy)
                lastCmd = "L"
                break
            }
            case "C": {
                const x1 = num(), y1 = num(), x2 = num(), y2 = num(), x = num(), y = num()
                if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined || x === undefined || y === undefined) break outer
                const ox = rel ? cx : 0, oy = rel ? cy : 0
                const c1x = ox + x1, c1y = oy + y1, c2x = ox + x2, c2y = oy + y2
                cx = ox + x
                cy = oy + y
                ensure().cubicTo(c1x, c1y, c2x, c2y, cx, cy)
                lastCtrlX = c2x
                lastCtrlY = c2y
                lastCmd = "C"
                break
            }
            case "S": {
                const x2 = num(), y2 = num(), x = num(), y = num()
                if (x2 === undefined || y2 === undefined || x === undefined || y === undefined) break outer
                const ox = rel ? cx : 0, oy = rel ? cy : 0
                const c1x = lastCmd === "C" ? 2 * cx - lastCtrlX : cx
                const c1y = lastCmd === "C" ? 2 * cy - lastCtrlY : cy
                const c2x = ox + x2, c2y = oy + y2
                cx = ox + x
                cy = oy + y
                ensure().cubicTo(c1x, c1y, c2x, c2y, cx, cy)
                lastCtrlX = c2x
                lastCtrlY = c2y
                lastCmd = "C"
                break
            }
            case "Q": {
                const x1 = num(), y1 = num(), x = num(), y = num()
                if (x1 === undefined || y1 === undefined || x === undefined || y === undefined) break outer
                const ox = rel ? cx : 0, oy = rel ? cy : 0
                const qx = ox + x1, qy = oy + y1
                const nx = ox + x, ny = oy + y
                quadTo(ensure(), cx, cy, qx, qy, nx, ny)
                cx = nx
                cy = ny
                lastCtrlX = qx
                lastCtrlY = qy
                lastCmd = "Q"
                break
            }
            case "T": {
                const x = num(), y = num()
                if (x === undefined || y === undefined) break outer
                const ox = rel ? cx : 0, oy = rel ? cy : 0
                const qx = lastCmd === "Q" ? 2 * cx - lastCtrlX : cx
                const qy = lastCmd === "Q" ? 2 * cy - lastCtrlY : cy
                const nx = ox + x, ny = oy + y
                quadTo(ensure(), cx, cy, qx, qy, nx, ny)
                cx = nx
                cy = ny
                lastCtrlX = qx
                lastCtrlY = qy
                lastCmd = "Q"
                break
            }
            case "A": {
                const rx = num(), ry = num(), rot = num(), large = num(), sweep = num(), x = num(), y = num()
                if (rx === undefined || ry === undefined || rot === undefined || large === undefined || sweep === undefined || x === undefined || y === undefined) break outer
                const nx = rel ? cx + x : x
                const ny = rel ? cy + y : y
                arcTo(ensure(), cx, cy, rx, ry, rot, large !== 0, sweep !== 0, nx, ny)
                cx = nx
                cy = ny
                lastCmd = "A"
                break
            }
            default:
                break outer
        }
    }
    flush()
    return out
}

type PathToken = number | string

function tokenizePathData(d: string): PathToken[] {
    const out: PathToken[] = []
    const n = d.length
    let i = 0
    let arcArgIndex = -1
    let inArc = false
    while (i < n) {
        const ch = d[i]
        if (isSpace(ch) || ch === ",") { i++; continue }
        if (/[a-zA-Z]/.test(ch)) {
            out.push(ch)
            inArc = ch === "A" || ch === "a"
            arcArgIndex = 0
            i++
            continue
        }
        // Arc flags are single characters and may run together ("1 0 0" or
        // "100" or "1,0,0" all legal); positions 3 and 4 of each 7-arg group.
        if (inArc && (arcArgIndex % 7 === 3 || arcArgIndex % 7 === 4) && (ch === "0" || ch === "1")) {
            out.push(ch === "1" ? 1 : 0)
            arcArgIndex++
            i++
            continue
        }
        const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(d.slice(i))
        if (!m) break
        out.push(parseFloat(m[0]))
        i += m[0].length
        if (inArc) arcArgIndex++
    }
    return out
}

/** Degree elevation: C1 = P0 + 2/3 (Q - P0), C2 = P1 + 2/3 (Q - P1). */
function quadTo(sp: SubpathBuilder, x0: number, y0: number, qx: number, qy: number, x1: number, y1: number): void {
    sp.cubicTo(
        x0 + (2 / 3) * (qx - x0), y0 + (2 / 3) * (qy - y0),
        x1 + (2 / 3) * (qx - x1), y1 + (2 / 3) * (qy - y1),
        x1, y1,
    )
}

/** SVG elliptical arc -> cubics. Endpoint-to-centre conversion per the SVG
 *  implementation notes (B.2.4/B.2.5, incl. radii correction), then the sweep
 *  is cut into pieces of at most 90 degrees, each a cubic with handle length
 *  (4/3) tan(theta/4). Degenerate radii draw a straight line. */
function arcTo(
    sp: SubpathBuilder,
    x1: number, y1: number,
    rxIn: number, ryIn: number, rotationDeg: number,
    largeArc: boolean, sweep: boolean,
    x2: number, y2: number,
): void {
    if (Math.abs(x1 - x2) < EPS && Math.abs(y1 - y2) < EPS) return
    let rx = Math.abs(rxIn), ry = Math.abs(ryIn)
    if (rx < EPS || ry < EPS) { sp.lineTo(x2, y2); return }
    const phi = (rotationDeg * Math.PI) / 180
    const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi)
    // Step 1: (x1', y1')
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2
    const x1p = cosPhi * dx + sinPhi * dy
    const y1p = -sinPhi * dx + cosPhi * dy
    // Radii correction.
    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if (lambda > 1) {
        const s = Math.sqrt(lambda)
        rx *= s
        ry *= s
    }
    // Step 2: centre'
    const rx2 = rx * rx, ry2 = ry * ry
    let num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p
    if (num < 0) num = 0
    const den = rx2 * y1p * y1p + ry2 * x1p * x1p
    let coef = den > 0 ? Math.sqrt(num / den) : 0
    if (largeArc === sweep) coef = -coef
    const cxp = coef * ((rx * y1p) / ry)
    const cyp = coef * (-(ry * x1p) / rx)
    // Step 3: centre
    const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2
    const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2
    // Step 4: angles
    const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry
    const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry
    const theta1 = vectorAngle(1, 0, ux, uy)
    let dTheta = vectorAngle(ux, uy, vx, vy)
    if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI
    else if (sweep && dTheta < 0) dTheta += 2 * Math.PI

    const segments = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2) - 1e-9))
    const delta = dTheta / segments
    const k = (4 / 3) * Math.tan(delta / 4)
    let theta = theta1
    for (let s = 0; s < segments; s++) {
        const cos1 = Math.cos(theta), sin1 = Math.sin(theta)
        const theta2 = theta + delta
        const cos2 = Math.cos(theta2), sin2 = Math.sin(theta2)
        // Unit-circle points + derivatives, mapped through the ellipse frame.
        const e1x = rx * cos1, e1y = ry * sin1
        const e2x = rx * cos2, e2y = ry * sin2
        const d1x = -rx * sin1 * k, d1y = ry * cos1 * k
        const d2x = -rx * sin2 * k, d2y = ry * cos2 * k
        const map = (px: number, py: number) => ({
            x: cosPhi * px - sinPhi * py + cx,
            y: sinPhi * px + cosPhi * py + cy,
        })
        const c1 = map(e1x + d1x, e1y + d1y)
        const c2 = map(e2x - d2x, e2y - d2y)
        const p2 = s === segments - 1 ? { x: x2, y: y2 } : map(e2x, e2y)
        sp.cubicTo(c1.x, c1.y, c2.x, c2.y, p2.x, p2.y)
        theta = theta2
    }
}

function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
    const dot = ux * vx + uy * vy
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy)
    if (len < EPS) return 0
    let ang = Math.acos(Math.max(-1, Math.min(1, dot / len)))
    if (ux * vy - uy * vx < 0) ang = -ang
    return ang
}

// basic shapes

const KAPPA = 0.5522847498307936

function roundedRectAnchors(x: number, y: number, w: number, h: number, rx: number, ry: number): VectorAnchor[] {
    const kx = rx * KAPPA, ky = ry * KAPPA
    const c = (px: number, py: number, inDx: number, inDy: number, outDx: number, outDy: number): VectorAnchor =>
        ({ x: px, y: py, inDx, inDy, outDx, outDy })
    // Clockwise from the top-left corner's end of the top edge.
    return [
        c(x + rx, y, -kx, 0, 0, 0),
        c(x + w - rx, y, 0, 0, kx, 0),
        c(x + w, y + ry, 0, -ky, 0, 0),
        c(x + w, y + h - ry, 0, 0, 0, ky),
        c(x + w - rx, y + h, kx, 0, 0, 0),
        c(x + rx, y + h, 0, 0, -kx, 0),
        c(x, y + h - ry, 0, ky, 0, 0),
        c(x, y + ry, 0, 0, 0, -ky),
    ]
}

function shapeSubpaths(el: XmlElement): Subpath[] {
    const a = el.attrs
    const n = (key: string, fallback = 0): number => {
        const v = parseLength(a[key])
        return v === undefined ? fallback : v
    }
    switch (el.name) {
        case "path":
            return parsePathData(a.d ?? "")
        case "rect": {
            const w = n("width"), h = n("height")
            if (!(w > 0) || !(h > 0)) return []
            const x = n("x"), y = n("y")
            let rx = a.rx !== undefined && a.rx !== "auto" ? n("rx") : undefined
            let ry = a.ry !== undefined && a.ry !== "auto" ? n("ry") : undefined
            if (rx === undefined && ry === undefined) { rx = 0; ry = 0 }
            else if (rx === undefined) rx = ry as number
            else if (ry === undefined) ry = rx
            rx = Math.min(Math.max(0, rx), w / 2)
            ry = Math.min(Math.max(0, ry as number), h / 2)
            const anchors = rx > 0 && ry > 0
                ? roundedRectAnchors(x, y, w, h, rx, ry)
                : rectAnchors(x, y, w, h)
            return [{ anchors, closed: true }]
        }
        case "circle": {
            const r = n("r")
            if (!(r > 0)) return []
            return [{ anchors: ellipseAnchors(n("cx"), n("cy"), r, r), closed: true }]
        }
        case "ellipse": {
            const rx = n("rx"), ry = n("ry")
            if (!(rx > 0) || !(ry > 0)) return []
            return [{ anchors: ellipseAnchors(n("cx"), n("cy"), rx, ry), closed: true }]
        }
        case "line":
            return [{ anchors: lineAnchors(n("x1"), n("y1"), n("x2"), n("y2")), closed: false }]
        case "polyline":
        case "polygon": {
            const pts = parseNumberList(a.points ?? "")
            const anchors: VectorAnchor[] = []
            for (let i = 0; i + 1 < pts.length; i += 2) {
                anchors.push({ ...anchorAt(pts[i], pts[i + 1]), corner: true })
            }
            if (anchors.length < 2) return []
            const closed = el.name === "polygon"
            if (closed && anchors.length >= 2) {
                const f = anchors[0], l = anchors[anchors.length - 1]
                if (Math.abs(f.x - l.x) < EPS && Math.abs(f.y - l.y) < EPS) anchors.pop()
            }
            return [{ anchors, closed }]
        }
    }
    return []
}

// Tree walk

const SHAPE_TAGS = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"])
const GROUP_TAGS = new Set(["g", "a", "svg", "switch"])
/** Never rendered directly; gradients are indexed for url() fallback. */
const NON_RENDERED_TAGS = new Set([
    "defs", "symbol", "clippath", "mask", "marker", "pattern", "lineargradient", "radialgradient",
    "filter", "metadata", "title", "desc", "style", "script", "font", "glyph", "view", "cursor",
])
/** SVG 1.1's markable elements. */
const MARKABLE_TAGS = new Set(["path", "line", "polyline", "polygon"])
/** Rendered in SVG but not representable as a Frame member yet. Counted. */
const UNSUPPORTED_RENDERED_TAGS = new Set(["use", "text", "image", "foreignobject", "textpath", "tspan"])

class ImportContext {
    readonly paths: VectorPath[] = []
    readonly groups: VectorGroup[] = []
    readonly stats: SvgImportStats = { paths: 0, groups: 0, splitPaths: 0, skipped: {}, flattenedPaints: 0 }
    private readonly rules: CssRule[] = []
    private readonly byId = new Map<string, XmlElement>()
    private order = 0

    constructor(root: XmlElement, private readonly options: SvgImportOptions) {
        collectStylesheets(root, this.rules)
        this.indexIds(root)
    }

    private indexIds(el: XmlElement): void {
        if (el.attrs.id && !this.byId.has(el.attrs.id)) this.byId.set(el.attrs.id, el)
        for (const c of el.children) this.indexIds(c)
    }

    /** Content extent in user units for a root with no viewBox and no size:
     *  the union of every shape's control-hull bounds. */
    measureContentBounds(root: XmlElement): { maxX: number; maxY: number } | null {
        let maxX = -Infinity, maxY = -Infinity
        const visit = (el: XmlElement, m: Affine) => {
            if (NON_RENDERED_TAGS.has(el.name)) return
            const local = affineMultiply(m, parseTransform(el.attrs.transform))
            if (SHAPE_TAGS.has(el.name)) {
                for (const sp of shapeSubpaths(el)) {
                    for (const a of applyAffineToAnchors(sp.anchors, local)) {
                        maxX = Math.max(maxX, a.x, a.x + a.inDx, a.x + a.outDx)
                        maxY = Math.max(maxY, a.y, a.y + a.inDy, a.y + a.outDy)
                    }
                }
            }
            for (const c of el.children) visit(c, local)
        }
        visit(root, IDENTITY)
        return Number.isFinite(maxX) && Number.isFinite(maxY) ? { maxX, maxY } : null
    }

    walkChildren(parent: XmlElement, ctm: Affine, inherited: ResolvedStyle, parentGroupId: string | undefined): void {
        for (const child of parent.children) this.visit(child, ctm, inherited, parentGroupId)
    }

    private visit(el: XmlElement, parentCtm: Affine, inherited: ResolvedStyle, parentGroupId: string | undefined): void {
        if (NON_RENDERED_TAGS.has(el.name)) return
        if (UNSUPPORTED_RENDERED_TAGS.has(el.name)) {
            this.stats.skipped[el.name] = (this.stats.skipped[el.name] ?? 0) + 1
            return
        }
        const style = this.resolveStyle(el, inherited)
        if (style.display === "none") return
        let ctm = affineMultiply(parentCtm, parseTransform(el.attrs.transform))

        if (GROUP_TAGS.has(el.name)) {
            if (el.name === "svg") {
                // Nested viewport: x/y offset plus its own viewBox fit.
                const x = parseLength(el.attrs.x) ?? 0
                const y = parseLength(el.attrs.y) ?? 0
                ctm = affineMultiply(ctm, [1, 0, 0, 1, x, y])
                const vb = parseViewBox(el.attrs.viewBox ?? el.attrs.viewbox)
                const w = parseLength(el.attrs.width), h = parseLength(el.attrs.height)
                if (vb && w !== undefined && h !== undefined && w > 0 && h > 0) {
                    ctm = affineMultiply(ctm, viewBoxMatrix(vb, w, h, el.attrs.preserveAspectRatio))
                } else if (vb) {
                    ctm = affineMultiply(ctm, [1, 0, 0, 1, -vb.x, -vb.y])
                }
            }
            // <switch>: first child that we can render wins.
            const children = el.name === "switch" ? el.children.filter(c => !NON_RENDERED_TAGS.has(c.name)).slice(0, 1) : el.children
            if (!this.hasRenderableDescendant(children)) return
            const firstPath = this.paths.length, firstGroup = this.groups.length
            let group: VectorGroup | undefined
            if (this.options.frameId) {
                group = {
                    id: this.options.newId(),
                    frameId: this.options.frameId,
                    parentId: parentGroupId,
                    order: this.order++,
                    name: el.attrs["inkscape:label"] || el.attrs.id || (el.name === "g" ? "Group" : el.name),
                }
                this.groups.push(group)
                this.stats.groups++
            }
            for (const c of children) this.visit(c, ctm, style, group?.id ?? parentGroupId)
            this.finishElement(el, style, ctm, firstPath, firstGroup, group, parentGroupId)
            return
        }

        if (!SHAPE_TAGS.has(el.name)) {
            // Unknown element: walk into it in case it wraps shapes (some
            // exporters emit vendor wrappers), but do not count it.
            for (const c of el.children) this.visit(c, ctm, style, parentGroupId)
            return
        }

        if (style.visibility === "hidden" || style.visibility === "collapse") return
        const subpaths = shapeSubpaths(el).filter(sp => sp.anchors.length >= 2)
        if (subpaths.length === 0) return

        const pathStyle = this.toPathStyle(style, affineLengthScale(ctm))
        if (pathStyle.fill === "none" && pathStyle.stroke === "none") return

        // Compound paths stay ONE VectorPath (#620): contours after the first
        // are flagged `newSubpath` and share the path's closed + fillRule, so
        // an even-odd outline keeps its counters instead of filling solid.
        // The model has one `closed` per path, so open and closed contours of
        // the same element part ways into two paths (rare; counted as lossy
        // because their z-order interleave is lost).
        const firstPath = this.paths.length, firstGroup = this.groups.length
        const closedRun = subpaths.filter(sp => sp.closed)
        const openRun = subpaths.filter(sp => !sp.closed)
        if (closedRun.length > 0 && openRun.length > 0) this.stats.splitPaths++
        for (const run of [closedRun, openRun]) {
            if (run.length === 0) continue
            const anchors: VectorAnchor[] = []
            for (const sp of run) {
                const placed = applyAffineToAnchors(sp.anchors, ctm)
                if (anchors.length > 0) placed[0].newSubpath = true
                anchors.push(...placed)
            }
            const path: VectorPath = {
                id: this.options.newId(),
                anchors,
                closed: run[0].closed,
                style: pathStyle,
                order: this.order++,
            }
            if (this.options.frameId) {
                path.frameId = this.options.frameId
                if (parentGroupId) path.parentId = parentGroupId
            }
            this.paths.push(path)
            this.stats.paths++
        }
        this.finishElement(el, style, ctm, firstPath, firstGroup, undefined, parentGroupId)
    }

    private skip(kind: string): void {
        this.stats.skipped[kind] = (this.stats.skipped[kind] ?? 0) + 1
    }

    /** The element `url(#id)` names; null for none or a missing one. */
    private ref(value: string): XmlElement | null {
        const m = /^url\(\s*["']?#([^"')]+)["']?\s*\)/i.exec(value.trim())
        return m ? this.byId.get(m[1]) ?? null : null
    }

    /** A mask or filter that would draw: a url to an element, or a CSS function. */
    private effectApplies(value: string): boolean {
        const v = value.trim()
        if (v === "" || v.toLowerCase() === "none") return false
        return v.toLowerCase().startsWith("url(") ? this.ref(v) !== null : true
    }

    /** After an element drew paths [firstPath..]: count the effects it loses,
     *  and clip it (a group: its own masks; a shape: a masked wrapper group). */
    private finishElement(
        el: XmlElement, style: ResolvedStyle, ctm: Affine,
        firstPath: number, firstGroup: number, group: VectorGroup | undefined, parentGroupId: string | undefined,
    ): void {
        const produced = this.paths.slice(firstPath)
        if (produced.length === 0) return
        if (this.effectApplies(style.mask)) this.skip("mask")
        if (this.effectApplies(style.filter)) this.skip("filter")
        if (MARKABLE_TAGS.has(el.name) && [style.markerStart, style.markerMid, style.markerEnd].some(v => this.ref(v))) this.skip("marker")
        const clip = this.clipShapes(style.clipPath, ctm, userBox(produced, ctm))
        if (!clip) return
        if (clip.lossy) this.skip("clip-path")
        if (clip.shapes.length === 0) {
            if (clip.lossy) return
            // An empty clip shows nothing.
            this.paths.length = firstPath
            this.groups.length = firstGroup
            this.stats.paths = this.paths.length
            this.stats.groups = this.groups.length
            return
        }
        if (clipHolds(clip.shapes, produced)) return
        if (!this.options.frameId) {
            if (!clip.lossy) this.skip("clip-path")
            return
        }
        const masks = clip.shapes.map(sh => ({ id: this.options.newId(), anchors: sh.anchors, closed: true, mode: sh.mode }))
        if (group) {
            group.masks = masks
            return
        }
        const wrapper: VectorGroup = {
            id: this.options.newId(),
            frameId: this.options.frameId,
            parentId: parentGroupId,
            order: this.order++,
            name: el.attrs.id || "Clip",
            masks,
        }
        this.groups.push(wrapper)
        this.stats.groups++
        for (const p of produced) p.parentId = wrapper.id
    }

    /** A clip-path's shapes in world space, for an element at `ctm` whose
     *  geometry box in its user space is `box`. Null: no clip. `lossy`: part
     *  of it can't be built (a CSS shape, text, a clip on the clip). */
    private clipShapes(value: string, ctm: Affine, box: Box | null): { shapes: ClipShape[]; lossy: boolean } | null {
        const v = value.trim()
        if (v === "" || v.toLowerCase() === "none") return null
        const clip = this.ref(v)
        if (!clip) return v.toLowerCase().startsWith("url(") ? null : { shapes: [], lossy: true }
        if (clip.name !== "clippath") return { shapes: [], lossy: true }
        let m = ctm
        if (clip.attrs.clipPathUnits === "objectBoundingBox") {
            if (!box || !(box.w > 0) || !(box.h > 0)) return { shapes: [], lossy: false }
            m = affineMultiply(m, [box.w, 0, 0, box.h, box.x, box.y])
        }
        m = affineMultiply(m, parseTransform(clip.attrs.transform))
        const clipStyle = this.resolveStyle(clip, ROOT_STYLE)
        let lossy = clipStyle.clipPath !== ""
        const geoms: Array<{ contours: VectorAnchor[][]; evenOdd: boolean }> = []
        for (const c of clip.children) {
            let shape = c
            let local: Affine
            let style: ResolvedStyle
            if (c.name === "use") {
                const href = c.attrs.href ?? c.attrs["xlink:href"]
                const target = href?.startsWith("#") ? this.byId.get(href.slice(1)) : undefined
                if (!target || !SHAPE_TAGS.has(target.name)) { lossy = true; continue }
                const at: Affine = [1, 0, 0, 1, parseLength(c.attrs.x) ?? 0, parseLength(c.attrs.y) ?? 0]
                local = affineMultiply(affineMultiply(affineMultiply(m, parseTransform(c.attrs.transform)), at), parseTransform(target.attrs.transform))
                style = this.resolveStyle(target, this.resolveStyle(c, clipStyle))
                shape = target
            } else if (SHAPE_TAGS.has(c.name)) {
                local = affineMultiply(m, parseTransform(c.attrs.transform))
                style = this.resolveStyle(c, clipStyle)
            } else {
                if (UNSUPPORTED_RENDERED_TAGS.has(c.name)) lossy = true
                continue
            }
            if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") continue
            if (style.clipPath !== "") lossy = true
            const contours = shapeSubpaths(shape).filter(sp => sp.anchors.length >= 2).map(sp => applyAffineToAnchors(sp.anchors, local))
            if (contours.length > 0) geoms.push({ contours, evenOdd: style.clipRule === "evenodd" })
        }
        const shapes: ClipShape[] = []
        const only = geoms.length === 1 ? geoms[0] : undefined
        if (only && only.evenOdd && only.contours.length > 1) {
            // Even-odd is the contours' XOR: a hole is a difference.
            only.contours.forEach((anchors, i) => shapes.push({ anchors, mode: i === 0 ? "add" : "difference" }))
        } else {
            for (const g of geoms) {
                if (g.evenOdd && g.contours.length > 1) lossy = true
                shapes.push({ anchors: g.contours.flatMap((cs, i) => cs.map((a, k) => (i > 0 && k === 0 ? { ...a, newSubpath: true } : a))), mode: "add" })
            }
        }
        return { shapes, lossy }
    }

    private hasRenderableDescendant(children: XmlElement[]): boolean {
        for (const c of children) {
            if (NON_RENDERED_TAGS.has(c.name)) continue
            if (SHAPE_TAGS.has(c.name)) return true
            if (this.hasRenderableDescendant(c.children)) return true
        }
        return false
    }

    /** Presentation attributes < stylesheet (by specificity, then order) <
     *  style="". Inheritable properties come from `inherited` when unset. */
    resolveStyle(el: XmlElement, inherited: ResolvedStyle): ResolvedStyle {
        const decl: Record<string, string> = {}
        for (const key of STYLE_PROPS) {
            const v = el.attrs[key]
            if (v !== undefined && v.trim().length > 0) decl[key] = v.trim()
        }
        const classes = (el.attrs.class ?? "").split(/\s+/).filter(c => c.length > 0)
        const id = el.attrs.id
        const matching = this.rules.filter(r =>
            (r.tag === undefined || r.tag === el.name) &&
            (r.cls === undefined || classes.includes(r.cls)) &&
            (r.id === undefined || r.id === id),
        )
        matching.sort((a, b) => a.specificity - b.specificity || a.order - b.order)
        for (const r of matching) Object.assign(decl, r.decls)
        if (el.attrs.style) parseDeclarations(el.attrs.style, decl)

        const out: ResolvedStyle = { ...inherited, opacity: inherited.opacity, display: "inline", visibility: inherited.visibility }
        const inheritOr = (key: string, current: string): string => {
            const v = decl[key]
            return v === undefined || v === "inherit" ? current : v
        }
        out.color = inheritOr("color", inherited.color)
        out.fill = inheritOr("fill", inherited.fill)
        out.stroke = inheritOr("stroke", inherited.stroke)
        out.fillOpacity = parseOpacity(inheritOr("fill-opacity", ""), inherited.fillOpacity)
        out.strokeOpacity = parseOpacity(inheritOr("stroke-opacity", ""), inherited.strokeOpacity)
        const fr = inheritOr("fill-rule", inherited.fillRule)
        out.fillRule = fr === "evenodd" ? "evenodd" : "nonzero"
        const sw = inheritOr("stroke-width", "")
        if (sw !== "") {
            const parsed = parseLength(sw)
            if (parsed !== undefined && parsed >= 0) out.strokeWidth = parsed
        }
        const cap = inheritOr("stroke-linecap", inherited.strokeLinecap)
        out.strokeLinecap = cap === "round" || cap === "square" ? cap : "butt"
        const join = inheritOr("stroke-linejoin", inherited.strokeLinejoin)
        out.strokeLinejoin = join === "round" || join === "bevel" ? join : "miter"
        const dash = decl["stroke-dasharray"]
        if (dash !== undefined && dash !== "inherit") {
            const arr = dash.trim() === "none" ? [] : parseNumberList(dash).filter(n => n >= 0)
            out.strokeDasharray = arr.length > 0 && arr.some(n => n > 0) ? arr : undefined
        }
        // Group opacity compounds down; per-element opacity is not inherited.
        const ownOpacity = parseOpacity(decl.opacity ?? "", 1)
        out.opacity = inherited.opacity * ownOpacity
        out.display = decl.display ?? "inline"
        out.visibility = inheritOr("visibility", inherited.visibility)
        out.clipPath = decl["clip-path"] ?? ""
        out.mask = decl.mask ?? ""
        out.filter = decl.filter ?? ""
        out.clipRule = inheritOr("clip-rule", inherited.clipRule) === "evenodd" ? "evenodd" : "nonzero"
        out.markerStart = inheritOr("marker-start", decl.marker ?? inherited.markerStart)
        out.markerMid = inheritOr("marker-mid", decl.marker ?? inherited.markerMid)
        out.markerEnd = inheritOr("marker-end", decl.marker ?? inherited.markerEnd)
        return out
    }

    private toPathStyle(s: ResolvedStyle, lengthScale: number): VectorPathStyle {
        const fill = this.resolvePaint(s.fill, s.color, s.fillOpacity * s.opacity)
        const stroke = this.resolvePaint(s.stroke, s.color, s.strokeOpacity * s.opacity)
        const style: VectorPathStyle = {
            fill,
            stroke,
            strokeWidth: stroke === "none" ? 0 : s.strokeWidth * lengthScale,
            strokeCap: s.strokeLinecap,
            strokeJoin: s.strokeLinejoin,
        }
        if (s.fillRule === "evenodd") style.fillRule = "evenodd"
        if (stroke !== "none" && s.strokeDasharray) {
            style.strokeDasharray = s.strokeDasharray.map(n => n * lengthScale)
        }
        return style
    }

    /** A paint value -> "#rrggbb[aa]" or "none". `url(#id)` resolves to the
     *  referenced gradient's first stop; a fallback colour after the url is
     *  honoured when the reference is missing. */
    private resolvePaint(value: string, currentColor: string, alpha: number): string {
        const v = value.trim()
        if (v === "" || v.toLowerCase() === "none") return "none"
        let colorValue = v
        if (v.toLowerCase().startsWith("url(")) {
            const close = v.indexOf(")")
            const ref = v.slice(4, close < 0 ? v.length : close).trim().replace(/^["']|["']$/g, "")
            const fallback = close >= 0 ? v.slice(close + 1).trim() : ""
            const stop = this.gradientFirstStop(ref.startsWith("#") ? ref.slice(1) : ref)
            if (stop) {
                if (stop.pattern) this.skip("pattern")
                else this.stats.flattenedPaints++
                const c = parseColorOrCurrent(stop.color, currentColor, this.options.currentColor)
                if (!c) return "none"
                return toHex({ ...c, a: clamp01(c.a * stop.opacity * alpha) })
            }
            if (fallback === "") return "none"
            colorValue = fallback
        }
        const c = parseColorOrCurrent(colorValue, currentColor, this.options.currentColor)
        if (!c) return "none"
        return toHex({ ...c, a: clamp01(c.a * alpha) })
    }

    private gradientFirstStop(id: string, depth = 0): { color: string; opacity: number; pattern?: true } | null {
        const el = this.byId.get(id)
        if (!el || depth > 8) return null
        if (el.name !== "lineargradient" && el.name !== "radialgradient") {
            // Patterns / anything else referenced as paint: no colour to take.
            // eslint-disable-next-line magerie/no-raw-hex-colors -- mid-grey stand-in for an unrepresentable pattern paint (document data)
            return el.name === "pattern" ? { color: "#808080", opacity: 1, pattern: true } : null
        }
        const stops = el.children.filter(c => c.name === "stop")
        if (stops.length === 0) {
            const href = el.attrs["xlink:href"] ?? el.attrs.href
            if (href && href.startsWith("#")) return this.gradientFirstStop(href.slice(1), depth + 1)
            return null
        }
        const stop = stops[0]
        const decl: Record<string, string> = {}
        if (stop.attrs["stop-color"]) decl["stop-color"] = stop.attrs["stop-color"]
        if (stop.attrs["stop-opacity"]) decl["stop-opacity"] = stop.attrs["stop-opacity"]
        if (stop.attrs.style) {
            for (const d of stop.attrs.style.split(";")) {
                const colon = d.indexOf(":")
                if (colon < 0) continue
                const k = d.slice(0, colon).trim().toLowerCase()
                if (k === "stop-color" || k === "stop-opacity") decl[k] = d.slice(colon + 1).trim()
            }
        }
        return { color: decl["stop-color"] ?? "#000000", opacity: parseOpacity(decl["stop-opacity"] ?? "", 1) }
    }
}

function parseOpacity(value: string, fallback: number): number {
    if (value === "" || value === "inherit") return fallback
    const pct = value.endsWith("%")
    const n = parseFloat(value)
    if (!Number.isFinite(n)) return fallback
    return clamp01(pct ? n / 100 : n)
}

function parseColorOrCurrent(value: string, colorProp: string, fallbackCurrent: string | undefined): { r: number; g: number; b: number; a: number } | null {
    if (value.trim().toLowerCase() === "currentcolor") {
        const c = colorProp ? parseColor(colorProp) : null
        return c ?? parseColor(fallbackCurrent ?? "#000000")
    }
    return parseColor(value)
}

interface Box { x: number; y: number; w: number; h: number }

function affineInvert(m: Affine): Affine | null {
    const [a, b, c, d, e, f] = m
    const det = a * d - b * c
    if (Math.abs(det) < 1e-12) return null
    return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
}

/** The paths' geometry box in the user space `ctm` maps to world. */
function userBox(paths: readonly VectorPath[], ctm: Affine): Box | null {
    const inv = affineInvert(ctm)
    if (!inv) return null
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const p of paths) {
        const b = anchorsBounds(applyAffineToAnchors(p.anchors, inv), p.closed)
        if (!b) continue
        minX = Math.min(minX, b.x); minY = Math.min(minY, b.y)
        maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h)
    }
    return Number.isFinite(minX) ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY } : null
}
