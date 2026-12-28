// The core JSON reader (src/core/json/Json.h, #819) against JSONTestSuite.
//
// js/tests/fixtures/json-test-suite holds the suite's test_parsing cases
// (nst/JSONTestSuite, MIT, see its LICENSE), byte for byte. Every y_ case must
// parse, to the value JSON.parse gives; every n_ case must be rejected; each
// i_ case follows the rule written in Json.h (numbers that overflow a double,
// a BOM, UTF-16, invalid UTF-8, lone surrogates and nesting past the limit are
// rejected; other numbers round to the nearest double).

import { describe, test, expect, repoPath } from "./framework"

const SUITE_REL = "js/tests/fixtures/json-test-suite"

// The i_ cases Json.h's rules accept: numbers a double holds, with rounding
// or underflow to 0. Every other i_ case is rejected.
const I_ACCEPTED = new Set([
    "i_number_double_huge_neg_exp.json",
    "i_number_real_underflow.json",
    "i_number_too_big_neg_int.json",
    "i_number_too_big_pos_int.json",
    "i_number_very_big_negative_int.json",
])

function bytesOf(text: string): ArrayBuffer {
    const out: number[] = []
    for (const ch of text) {
        const cp = ch.codePointAt(0)!
        if (cp < 0x80) out.push(cp)
        else if (cp < 0x800) out.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F))
        else if (cp < 0x10000) out.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F))
        else out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F))
    }
    return new Uint8Array(out).buffer
}

function parse(text: string) {
    const r = magerie._jsonParseForTests(bytesOf(text))
    if (!r) throw new Error("_jsonParseForTests returned null")
    return r
}

describe("core JSON reader: JSONTestSuite (#819)", () => {
    test("every y_ case parses to JSON.parse's value, every n_ case is rejected, i_ follows Json.h", () => {
        const dir = repoPath(SUITE_REL)
        const listing = magerie.fs.readDir(dir)
        if (!listing.ok) throw new Error(`cannot list ${dir}`)
        const names = listing.value.filter(e => e.isFile && e.name.endsWith(".json")).map(e => e.name).sort()
        // Liveness: the whole suite is here and was read.
        const count = (p: string) => names.filter(n => n.startsWith(p)).length
        expect(`${count("y_")} y, ${count("n_")} n, ${count("i_")} i`).toBe("95 y, 188 n, 35 i")

        const wrong: string[] = []
        for (const name of names) {
            const buf = magerie.fs.readFileBuffer(`${dir}/${name}`)
            if (!buf.ok) { wrong.push(`${name}: unreadable`); continue }
            const r = magerie._jsonParseForTests(buf.value)
            if (!r) { wrong.push(`${name}: binding returned null`); continue }
            if (name.startsWith("y_")) {
                if (!r.ok) { wrong.push(`${name}: rejected at ${r.offset}: ${r.message}`); continue }
                const text = magerie.fs.readFile(`${dir}/${name}`)
                const want = text.ok ? JSON.stringify(JSON.parse(text.value)) : "(unreadable)"
                const got = JSON.stringify(r.value)
                if (got !== want) wrong.push(`${name}: ${got} != JSON.parse ${want}`)
            } else if (name.startsWith("n_")) {
                if (r.ok) wrong.push(`${name}: accepted`)
                else if (!(r.offset >= 0 && r.offset <= buf.value.byteLength)) wrong.push(`${name}: offset ${r.offset} outside the input`)
            } else if (name.startsWith("i_")) {
                if (r.ok !== I_ACCEPTED.has(name)) wrong.push(`${name}: ${r.ok ? "accepted" : "rejected"}`)
            }
        }
        expect(wrong.join("\n")).toBe("")
    })

    test("a rejection names the byte where the input stops being JSON", () => {
        const r = parse(`{"a": [1, 2,, 3]}`)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.offset).toBe(12)
        const s = parse(`["ok", "bad\u0001"]`)
        expect(s.ok).toBe(false)
        if (!s.ok) expect(s.offset).toBe(11)
    })

    test("nesting stops at 128 levels", () => {
        expect(parse("[".repeat(128) + "]".repeat(128)).ok).toBe(true)
        const deep = parse("[".repeat(129) + "]".repeat(129))
        expect(deep.ok).toBe(false)
        if (!deep.ok) expect(deep.message).toBe("nesting too deep")
    })

    test("a byte order mark is rejected", () => {
        const bom = new Uint8Array([0xEF, 0xBB, 0xBF, 0x7B, 0x7D]).buffer
        const r = magerie._jsonParseForTests(bom)
        expect(r !== null && r.ok).toBe(false)
    })

    test("a repeated key keeps the last value, as JSON.parse does", () => {
        const r = parse(`{"a": 1, "b": 2, "a": 3}`)
        expect(r.ok && JSON.stringify(r.value)).toBe(`{"a":3,"b":2}`)
    })
})

function members(text: string) {
    const r = magerie._jsonObjectMembersForTests(bytesOf(text))
    if (!r) throw new Error("_jsonObjectMembersForTests returned null")
    return r
}

describe("core JSON reader: an object's members as source text (#819, Settings)", () => {
    test("each value comes back as its exact source text, inner whitespace and escapes kept", () => {
        const r = members(` { "a" : [1, 2 ] , "b":"x\\u00e9\\n", "c" : {"d" : null},"e":-0.5e3 } `)
        expect(r.ok && JSON.stringify(r.members)).toBe(JSON.stringify([
            ["a", "[1, 2 ]"],
            ["b", `"x\\u00e9\\n"`],
            ["c", `{"d" : null}`],
            ["e", "-0.5e3"],
        ]))
    })

    test("keys are decoded, repeated keys are all kept in order, an empty object has none", () => {
        const r = members(`{"k\\u00e9": 1, "a": 2, "a": 3}`)
        expect(r.ok && JSON.stringify(r.members)).toBe(JSON.stringify([["k\u00e9", "1"], ["a", "2"], ["a", "3"]]))
        const e = members("{}")
        expect(e.ok && e.members.length).toBe(0)
    })

    test("on every JSONTestSuite case it accepts exactly what Parse accepts as an object", () => {
        const dir = repoPath(SUITE_REL)
        const listing = magerie.fs.readDir(dir)
        if (!listing.ok) throw new Error(`cannot list ${dir}`)
        const names = listing.value.filter(e => e.isFile && e.name.endsWith(".json")).map(e => e.name).sort()
        let objects = 0
        const wrong: string[] = []
        for (const name of names) {
            const buf = magerie.fs.readFileBuffer(`${dir}/${name}`)
            if (!buf.ok) { wrong.push(`${name}: unreadable`); continue }
            const p = magerie._jsonParseForTests(buf.value)
            const m = magerie._jsonObjectMembersForTests(buf.value)
            if (!p || !m) { wrong.push(`${name}: binding returned null`); continue }
            const isObject = p.ok && typeof p.value === "object" && p.value !== null && !Array.isArray(p.value)
            if (isObject) objects++
            if (m.ok !== isObject) { wrong.push(`${name}: members ${m.ok ? "accepted" : "rejected"}, Parse object ${isObject}`); continue }
            if (m.ok && isObject) {
                // The members' source texts parse back to the same object.
                // A null prototype, so a "__proto__" key is an own key, as in JSON.parse.
                const rebuilt: Record<string, unknown> = Object.create(null)
                for (const [k, v] of m.members) rebuilt[k] = JSON.parse(v)
                if (JSON.stringify(rebuilt) !== JSON.stringify(p.value)) wrong.push(`${name}: members rebuild ${JSON.stringify(rebuilt)}`)
            }
        }
        // Liveness: the suite's object cases were reached.
        expect(objects > 10).toBe(true)
        expect(wrong.join("\n")).toBe("")
    })

    test("a top level that is not an object is rejected, and so is trailing data", () => {
        expect(members("[1]").ok).toBe(false)
        expect(members(`"a"`).ok).toBe(false)
        const t = members(`{"a": 1} x`)
        expect(t.ok).toBe(false)
        if (!t.ok) expect(t.offset).toBe(9)
        const lone = members(`{"a": "\\ud83d"}`)
        expect(lone.ok).toBe(false)
    })
})
