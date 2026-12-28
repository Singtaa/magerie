// SL stage 3: the Shader node's editor (docs/archive/design/sl-node-design.md section 5).
// The highlighter, completion and the error underline all read the pinned
// onejs-sl package (its tables, lexer and parser), so these tests hold each
// to the package, and the native underline to the pixels it draws.

import React from "react"
import { describe, test, expect, mountTestHarness, getElement, flushAll } from "./framework"
import { BUILTINS, NOT_YET, SL_SDF_PARAMS } from "onejs-sl/tables"
import { compileSL, slVocabulary, slDeclarations, slErrorRange, SL_TYPES, SL_KEYWORDS } from "../src/sl"
import { createCodeTokenizer, getLanguage, getTokenColor } from "../src/tokenizers"
import { CodeEditor, withMarks, slCompletionProvider } from "../src/editor"
import type { CursorContext } from "../src/editor"
import type { TextStyleRange } from "../src/magerie"
import { slNodeDiagnose } from "../src/nodes/generators/sl/definition"

const MAIN = "float4 main() { return float4(uv, 0, 1); }\n"

// Pixel-pin fixture colours, theme-independent.
// eslint-disable-next-line magerie/no-raw-hex-colors -- fixed test colour
const MARK = "#00ff00"
// eslint-disable-next-line magerie/no-raw-hex-colors -- fixed test colour
const WHITE = "#ffffff"
// eslint-disable-next-line magerie/no-raw-hex-colors -- fixed test colour
const BLACK = "#000000"
// eslint-disable-next-line magerie/no-raw-hex-colors -- fixed test colour
const RED = "#ff0000"

/** A cursor at the end of `text` (single-line contexts are enough here). */
function cursorAtEnd(text: string): CursorContext {
    const lines = text.split("\n")
    const lineText = lines[lines.length - 1]
    const word = /\w*$/.exec(lineText)![0]
    return { offset: text.length, line: lines.length - 1, col: lineText.length, lineText, wordAtCursor: word, wordStart: text.length - word.length }
}

function complete(text: string): Array<{ label: string; detail?: string }> {
    return slCompletionProvider.getCompletions(cursorAtEnd(text), text) as Array<{ label: string; detail?: string }>
}

describe("SL editor: the vocabulary is the package's", () => {
    test("a uniform is a float, a float vector or an int; uint, bool, int vectors and GLSL's vec2 are not", () => {
        // onejs-sl 0.5.0: int, uint and bool are types, but only an int (or a
        // float) holds a uniform. The package's type table lists all seven.
        expect([...SL_TYPES]).toEqual(["float", "float2", "float3", "float4", "int", "uint", "bool"])
        const declares = ["float x = 0", "float2 x = float2(0, 0)", "float3 x = float3(0, 0, 0)", "float4 x = float4(0, 0, 0, 0)", "int x = 3"]
        for (const d of declares) {
            const r = compileSL(`uniform ${d};\n${MAIN}`)
            expect(`${d}: ${r.ok ? "ok" : r.error.message}`).toBe(`${d}: ok`)
        }
        for (const bad of ["uint x = 2", "bool x = true", "int2 x = int2(0, 0)", "vec2 x = 0"]) {
            const r = compileSL(`uniform ${bad};\n${MAIN}`)
            expect(`${bad}: ${r.ok ? "compiled" : "refused"}`).toBe(`${bad}: refused`)
        }
    })

    test("every keyword appears in a program that compiles", () => {
        const program = `uniform float a = 0.5;
uniform int mode = 1;
texture2D src;
const float k = 2;
float4 main() {
    float s = 0;
    for (int i = 0; i < 3; i++) { s = s + a; }
    int n = 0;
    while (n < 10) { n = n + 1; if (n == 2) continue; if (n > 5) break; }
    if (s > 1) { s = 1; } else { s = s * k; }
    bool lit = false;
    switch (mode) { case 0: lit = true; break; default: lit = s > 0.5; break; }
    if (!lit) return float4(0, 0, 0, 1);
    return float4(tex2D(src, uv).rgb * s * float(n), 1);
}
`
        const r = compileSL(program)
        expect(r.ok ? "ok" : r.error.message).toBe("ok")
        for (const k of SL_KEYWORDS) expect(`${k}: ${new RegExp(`\\b${k}\\b`).test(program)}`).toBe(`${k}: true`)
    })

    test("the built-ins are the package's table, with nothing not spellable yet", () => {
        const v = slVocabulary()
        expect(v.builtins.map(b => b.name).sort().join(",")).toBe(Object.keys(BUILTINS).sort().join(","))
        expect(Object.keys(NOT_YET).length > 0).toBe(true)
        for (const name of Object.keys(NOT_YET)) expect(v.builtins.some(b => b.name === name)).toBe(false)
        expect(v.sdfShapes.length).toBe(Object.keys(SL_SDF_PARAMS).length)
        expect(v.prelude.some(p => p.signature === "float2 rotate(float2 p, float angle)")).toBe(true)
    })

    test("a file's own names come from the lexer, with their kinds", () => {
        const decl = slDeclarations(`uniform float2 offset = float2(0, 0);
texture2D src;
const float k = 2;
float wave(float x) { return sin(x); }
float4 main() {
    float3 col = float3(0, 0, 0);
    for (int i = 0; i < 2; i++) { col = col + 1; }
    return float4(col, 1);
}
`)
        expect(decl.map(d => `${d.name}:${d.kind}:${d.type}`).join(" ")).toBe(
            "offset:uniform:float2 src:texture:texture2D k:const:float wave:function:float x:local:float col:local:float3 i:local:float",
        )
        // An unclosed block comment: the lexer refuses it, so nothing is declared.
        expect(slDeclarations("uniform float a = 1; /* never closed").length).toBe(0)
    })
})

describe("SL editor: highlighting", () => {
    const tokenizer = createCodeTokenizer(getLanguage("sl")!)
    function colours(line: string): Record<string, string | undefined> {
        const out: Record<string, string | undefined> = {}
        for (const t of tokenizer.tokenizeLine(line, tokenizer.initialState(), 0).result.tokens) out[t.text] = t.color
        return out
    }

    test("keywords, types, built-ins, the prelude, inputs, hex colours and sdf shapes each get their colour", () => {
        const c = colours("uniform float4 tint = #ff8040; float d = sdf.circle(rotate(uv, time), 0.3) + lerp(1, 2, 0.5); // done")
        expect(c["uniform"]).toBe(getTokenColor("keyword"))
        expect(c["float4"]).toBe(getTokenColor("type"))
        expect(c["#ff8040"]).toBe(getTokenColor("constant"))
        expect(c["sdf.circle"]).toBe(getTokenColor("function"))
        expect(c["rotate"]).toBe(getTokenColor("function"))
        expect(c["lerp"]).toBe(getTokenColor("function"))
        expect(c["uv"]).toBe(getTokenColor("builtin"))
        expect(c["time"]).toBe(getTokenColor("builtin"))
        expect(c["0.3"]).toBe(getTokenColor("number"))
        expect(c["// done"]).toBe(getTokenColor("comment"))
    })

    test("GLSL spellings and not-yet names are not coloured as built-ins", () => {
        const c = colours("mix(a, b, t) + rgb2hsv(c) + vec3(1)")
        expect(c["mix"]).toBe(undefined)
        expect(c["rgb2hsv"]).toBe(undefined)
        expect(c["vec3"]).toBe(undefined)
    })

    test("a block comment carries across lines", () => {
        const first = tokenizer.tokenizeLine("float a; /* start", tokenizer.initialState(), 0)
        const second = tokenizer.tokenizeLine("still comment */ float b;", first.state, 1)
        expect(second.result.tokens[0].text).toBe("still comment */")
        expect(second.result.tokens[0].color).toBe(getTokenColor("comment"))
    })
})

describe("SL editor: completion", () => {
    test("built-ins carry the package's parameter names; the prelude its signature", () => {
        const le = complete("float x = le")
        expect(le.find(i => i.label === "lerp")?.detail).toBe("lerp(x, y, s)")
        expect(le.find(i => i.label === "length")?.detail).toBe("length(x)")
        // Past the least count, a name is optional; "..." repeats.
        expect(complete("float x = fb").find(i => i.label === "fbm")?.detail).toBe("fbm(p, [octaves])")
        expect(complete("float3 c = ra").find(i => i.label === "ramp")?.detail).toBe("ramp(t, stop, stop...)")
        expect(complete("float2 p = rot").find(i => i.label === "rotate")?.detail).toBe("float2 rotate(float2 p, float angle)")
    })

    test("the file's own names come first", () => {
        const items = complete("uniform float speed = 0.5;\nfloat4 main() {\n    float spin = 1;\n    return float4(sp")
        expect(items.slice(0, 2).map(i => i.label).sort().join(",")).toBe("speed,spin")
        expect(items.find(i => i.label === "speed")?.detail).toBe("uniform float")
    })

    test("after sdf., the shapes with their parameters", () => {
        const all = complete("float d = sdf.")
        expect(all.length).toBe(Object.keys(SL_SDF_PARAMS).length)
        expect(complete("float d = sdf.ci").find(i => i.label === "circle")?.detail).toBe("sdf.circle(p, r)")
        expect(complete("float d = sdf.he").find(i => i.label === "heart")?.detail).toBe("sdf.heart(p)")
        expect(complete("float d = sdf.roundedB").find(i => i.label === "roundedBox")?.detail).toBe("sdf.roundedBox(p, b.x, b.y, r.x, r.y, r.z, r.w)")
    })

    test("nothing not spellable yet, nothing in a comment, nothing after a swizzle dot", () => {
        // Liveness: "rg" does complete to something, so an absent rgb2hsv is meaningful.
        const rg = complete("float3 c = rg")
        expect(rg.length).toBe(0)
        expect(complete("float3 c = ra").some(i => i.label === "ramp")).toBe(true)
        expect(complete("float3 c = rgb").some(i => i.label === "rgb2hsv")).toBe(false)
        expect(complete("// le").length).toBe(0)
        expect(complete("float x = uv.").length).toBe(0)
    })
})

describe("SL editor: where an error is marked", () => {
    test("a GLSL spelling marks the word; a missing brace marks the last character", () => {
        const glsl = `${MAIN.replace("float4(uv, 0, 1)", "mix(float4(uv, 0, 1), float4(1), 0.5)")}`
        const d = slNodeDiagnose(glsl)
        expect(d.length).toBe(1)
        expect(glsl.slice(d[0].start, d[0].end)).toBe("mix")
        expect(d[0].message.includes("lerp")).toBe(true)

        const open = "float4 main() {\n    return float4(uv, 0, 1);\n"
        const r = compileSL(open)
        expect(r.ok).toBe(false)
        const range = slErrorRange(open, r.ok ? { line: 0, offset: 0, length: 0 } : r.error)!
        expect(open.slice(range.start, range.end)).toBe(";")
        expect(slNodeDiagnose(MAIN).length).toBe(0)
    })
})

describe("SL editor: marks over token ranges", () => {
    test("a mark splits the token it covers part of, and covers plain text between tokens", () => {
        // "ab cd": token [0,2) coloured, gap [2,3), token [3,5) coloured.
        const red = { r: 1, g: 0, b: 0 }
        const ranges: TextStyleRange[] = [{ start: 0, end: 2, color: red }, { start: 3, end: 5, color: red }]
        const out = withMarks(ranges, "ab cd", [{ start: 1, end: 4, color: MARK }], WHITE)
        expect(out.map(r => `${r.start}-${r.end}${r.underline ? "u" : ""}`).join(" ")).toBe("0-1 1-2u 2-3u 3-4u 4-5")
        // The plain gap piece keeps the default colour.
        expect(out[2].color).toEqual({ r: 1, g: 1, b: 1 })
        // Byte offsets, not UTF-16: "é" is two bytes.
        const bytes = withMarks([], "é x", [{ start: 2, end: 3, color: MARK }], WHITE)
        expect(bytes.map(r => `${r.start}-${r.end}`).join(" ")).toBe("3-4")
    })
})

describe("SL editor: the native underline", () => {
    const TEXT = "aaaaaaaaaaaa bbbbbbbbbbbb"
    const FONT = 14
    const PAD = 10

    function mount(markText: string): void {
        mountTestHarness(
            <CodeEditor
                testID="ul-editor"
                value={TEXT}
                onChangeText={() => { /* noop */ }}
                fontSize={FONT}
                color={WHITE}
                backgroundColor={BLACK}
                marks={{ text: markText, ranges: [{ start: 13, end: TEXT.length, color: RED }] }}
                style={{ width: 400, height: 60, paddingHorizontal: PAD, paddingVertical: 6, borderRadius: 0 }}
            />,
        )
        flushAll()
        magerie.forceRender()
    }

    /** Red device pixels in the column at logical x, over the editor's height. */
    function redInColumn(x: number): number {
        const rect = getElement("ul-editor")!.getScreenRect()
        const dpr = magerie.getDevicePixelRatio()
        let red = 0
        for (let py = Math.floor(rect.y * dpr); py < Math.ceil((rect.y + rect.height) * dpr); py++) {
            const p = magerie.readDevicePixel(Math.round(x * dpr), py)
            if (p && p.r > 180 && p.g < 80 && p.b < 80) red++
        }
        return red
    }

    function columns(): { plain: number; marked: number } {
        const rect = getElement("ul-editor")!.getScreenRect()
        const style = { fontSize: FONT, fontFamily: undefined as string | undefined }
        const a = magerie.measureText("aaaaaaaaaaaa ", style)!.width
        const b = magerie.measureText("bbbbbbbbbbbb", style)!.width
        return { plain: rect.x + PAD + a / 2, marked: rect.x + PAD + a + b / 2 }
    }

    test("the marked span has a red line under it, and the unmarked span has none", () => {
        mount(TEXT)
        const { plain, marked } = columns()
        expect(redInColumn(marked) > 0).toBe(true)
        expect(redInColumn(plain)).toBe(0)
    })

    test("marks computed for other text are not drawn", () => {
        mount(TEXT + " ")
        const { marked } = columns()
        expect(redInColumn(marked)).toBe(0)
    })
})
