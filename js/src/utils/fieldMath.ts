import type { FieldMath } from "./types"
// Typed math in a number field (Figma's): "45*2", "100+10", "(3+4)/2".
// Opening a field selects its text, so typing replaces it: a leading +, *
// or / applies to the field's current value ("*2" doubles it, "+10" adds
// 10), while a leading - stays a plain negative ("-20" is -20). "Mixed" (a
// multi-selection whose values differ) followed by an operator is the same
// step, applied by each member to its own value ("Mixed+100"). The units a
// field shows (° % px) are ignored, so "45°*2" is 90.

type Token = { t: "num"; v: number } | { t: "op"; v: "+" | "-" | "*" | "/" } | { t: "(" } | { t: ")" }

const UNITS = /°|%|px/gi

function tokenize(text: string): Token[] | null {
    const out: Token[] = []
    let i = 0
    while (i < text.length) {
        const c = text[i]
        if (c === " " || c === "\t") { i++; continue }
        if ("+-*/".includes(c)) { out.push({ t: "op", v: c as "+" | "-" | "*" | "/" }); i++; continue }
        if (c === "(") { out.push({ t: "(" }); i++; continue }
        if (c === ")") { out.push({ t: ")" }); i++; continue }
        const m = /^(\d+\.?\d*|\.\d+)/.exec(text.slice(i))
        if (!m) return null
        out.push({ t: "num", v: parseFloat(m[0]) })
        i += m[0].length
    }
    return out
}

/** expr := term (+|- term)*, term := factor (*|/ factor)*, factor := (+|-) factor | num | ( expr ). */
function evaluate(tokens: readonly Token[]): number | null {
    let i = 0
    const peek = () => tokens[i]
    const factor = (): number | null => {
        const tok = tokens[i++]
        if (!tok) return null
        if (tok.t === "num") return tok.v
        if (tok.t === "op" && (tok.v === "-" || tok.v === "+")) {
            const f = factor()
            return f === null ? null : tok.v === "-" ? -f : f
        }
        if (tok.t === "(") {
            const e = expr()
            if (e === null || peek()?.t !== ")") return null
            i++
            return e
        }
        return null
    }
    const term = (): number | null => {
        let v = factor()
        for (let tok = peek(); v !== null && tok?.t === "op" && (tok.v === "*" || tok.v === "/"); tok = peek()) {
            i++
            const f = factor()
            if (f === null) return null
            v = tok.v === "*" ? v * f : v / f
        }
        return v
    }
    const expr = (): number | null => {
        let v = term()
        for (let tok = peek(); v !== null && tok?.t === "op" && (tok.v === "+" || tok.v === "-"); tok = peek()) {
            i++
            const f = term()
            if (f === null) return null
            v = tok.v === "+" ? v + f : v - f
        }
        return v
    }
    const v = expr()
    return v !== null && i === tokens.length && Number.isFinite(v) ? v : null
}

/** The field's typed text as math, or null when it is neither a number nor
 *  an expression ("Mixed" alone, "abc", "4+"). */
export function parseFieldMath(text: string): FieldMath | null {
    let s = text.replace(UNITS, "").trim()
    const mixed = /^mixed/i.test(s)
    if (mixed) s = s.slice(5).trim()
    const tokens = tokenize(s)
    if (!tokens || tokens.length === 0) return null
    const first = tokens[0]
    const leadingOp = first.t === "op" && (mixed || first.v !== "-")
    if (leadingOp) {
        // Check the step parses once, against any value.
        if (evaluate([{ t: "num", v: 1 }, ...tokens]) === null && evaluate([{ t: "num", v: 0 }, ...tokens]) === null) return null
        return { kind: "relative", apply: (current) => evaluate([{ t: "num", v: current }, ...tokens]) }
    }
    if (mixed) return null
    const value = evaluate(tokens)
    if (value === null) return null
    const math = tokens.some((tok, k) => tok.t === "(" || (tok.t === "op" && !(k === 0 && tok.v === "-")))
    return { kind: "value", value, math }
}

/**
 * What a field's typed text commits, one rule for every number field:
 * `{ value }` to write, `{ step }` for a relative entry (a Mixed field hands
 * it to each member), or null to reject the edit. `parse` is the field's own
 * text parse (default parseFloat): plain numbers still go through it, so
 * "50%" commits as it always did, and so does the text the edit opened with
 * (`opened`), unchanged: a non-uniform Scale's "50/80%" is not a division.
 * Math that doesn't parse ("4+") rejects the edit. `shown` is the number the
 * field shows, the base of a step; NaN where it shows none ("Mixed").
 */
export function resolveTypedNumber(
    text: string,
    shown: number,
    parse?: (text: string) => number,
    opened?: string,
): { value: number } | { step: (current: number) => number | null } | null {
    const own = () => {
        const p = parse ? parse(text) : parseFloat(text)
        return Number.isNaN(p) ? null : { value: p }
    }
    if (opened !== undefined && text.trim() === opened.trim()) return own()
    const m = parseFieldMath(text)
    if (!m) return /[+*/()]|\d\s*-/.test(text.replace(UNITS, "")) ? null : own()
    if (m.kind === "value" && !m.math) return own()
    const fromShown = (v: number) => (parse ? parse(String(v)) : v)
    if (m.kind === "value") return { value: fromShown(m.value) }
    if (Number.isNaN(shown)) return { step: m.apply }
    const r = m.apply(shown)
    return r === null ? null : { value: fromShown(r) }
}

/** The number a field's display text shows ("50%" -> 50), NaN for none. */
export function shownNumber(display: string): number {
    return parseFloat(display.replace(UNITS, ""))
}
