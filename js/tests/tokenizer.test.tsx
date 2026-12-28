// Tokenizer Tests
// Tests code tokenizer factory, language definitions, and markdown tokenizer

import { describe, test, expect } from "./framework"
import { createCodeTokenizer, createMarkdownTokenizer, getLanguage } from "../src/tokenizers"
import type { Tokenizer, StyledToken } from "../src/tokenizers"

// Helper: tokenize a single line and return token texts + types
function tokenizeSingle(tokenizer: Tokenizer, line: string) {
    const { result } = tokenizer.tokenizeLine(line, tokenizer.initialState(), 0)
    return result.tokens
}

// Helper: tokenize multiple lines, returning all results
function tokenizeAll(tokenizer: Tokenizer, lines: string[]) {
    let state = tokenizer.initialState()
    const results = []
    for (let i = 0; i < lines.length; i++) {
        const { result, state: nextState } = tokenizer.tokenizeLine(lines[i], state, i)
        results.push(result)
        state = nextState
    }
    return results
}

// Helper: get concatenated text from tokens
function getText(tokens: StyledToken[]) {
    return tokens.map(t => t.text).join("")
}

// Code Tokenizer

describe("Code Tokenizer", () => {
    describe("JavaScript", () => {
        const jsDef = getLanguage("javascript")!
        const tokenizer = createCodeTokenizer(jsDef)

        test("tokenizes keywords", () => {
            const tokens = tokenizeSingle(tokenizer, "const x = 5")
            expect(tokens.length).toBeGreaterThan(1)
            expect(tokens[0].text).toBe("const")
            expect(tokens[0].color).toBeDefined()
            expect(getText(tokens)).toBe("const x = 5")
        })

        test("tokenizes strings", () => {
            const tokens = tokenizeSingle(tokenizer, '"hello world"')
            const stringToken = tokens.find(t => t.text === '"hello world"')
            expect(stringToken).toBeDefined()
            expect(stringToken!.color).toBeDefined()
        })

        test("tokenizes single-line comments", () => {
            const tokens = tokenizeSingle(tokenizer, "x = 5 // comment")
            const commentToken = tokens.find(t => t.text.includes("// comment"))
            expect(commentToken).toBeDefined()
        })

        test("tokenizes multi-line comments", () => {
            const results = tokenizeAll(tokenizer, [
                "/* start",
                " * middle",
                " */ end",
            ])
            // First line should be in comment
            expect(results[0].tokens[0].color).toBeDefined()
            // Second line should be in comment
            expect(results[1].tokens[0].color).toBeDefined()
            // Third line should contain comment end + normal code
            expect(getText(results[2].tokens)).toBe(" */ end")
        })

        test("tokenizes numbers", () => {
            const tokens = tokenizeSingle(tokenizer, "42 + 3.14")
            const numToken = tokens.find(t => t.text === "42")
            expect(numToken).toBeDefined()
        })

        test("tokenizes function calls", () => {
            const tokens = tokenizeSingle(tokenizer, "console.log(x)")
            const funcToken = tokens.find(t => t.text === "log")
            expect(funcToken).toBeDefined()
        })

        test("preserves full line text", () => {
            const line = "  const result = myFunc(a, b) // inline"
            const tokens = tokenizeSingle(tokenizer, line)
            expect(getText(tokens)).toBe(line)
        })

        test("handles empty line", () => {
            const tokens = tokenizeSingle(tokenizer, "")
            expect(tokens.length).toBe(1)
            expect(tokens[0].text).toBe("")
        })

        test("template literal with no interpolation is one string token", () => {
            const tokens = tokenizeSingle(tokenizer, "`hello world`")
            expect(tokens.length).toBe(1)
            expect(tokens[0].text).toBe("`hello world`")
            expect(tokens[0].color).toBeDefined()
        })

        test("highlights ${...} interpolation as code", () => {
            const tokens = tokenizeSingle(tokenizer, "`hsl(${i * 60}, 70%)`")
            expect(getText(tokens)).toBe("`hsl(${i * 60}, 70%)`")
            const texts = tokens.map(t => t.text)
            // ${ and } are emitted as their own (punctuation) tokens.
            expect(texts).toContain("${")
            expect(texts).toContain("}")
            // The interpolation expression is tokenized: the number is a token.
            const num = tokens.find(t => t.text === "60")
            expect(num).toBeDefined()
            expect(num!.color).toBeDefined()
            // The literal lead is a string-colored token.
            expect(tokens[0].text.startsWith("`hsl(")).toBe(true)
            expect(tokens[0].color).toBeDefined()
        })

        test("unterminated template literal round-trips to end of line", () => {
            const tokens = tokenizeSingle(tokenizer, "`unclosed text")
            expect(getText(tokens)).toBe("`unclosed text")
        })
    })

    describe("shader fences", () => {
        // The GLSL tokenizer went with the GLSL node; markdown's glsl, hlsl and
        // metal fences read with SL's, which is HLSL-shaped.
        test("glsl, hlsl and metal resolve to the SL language", () => {
            const sl = getLanguage("sl")!
            expect(sl).toBeDefined()
            for (const alias of ["glsl", "hlsl", "metal", "HLSL"]) {
                expect(getLanguage(alias)).toBe(sl)
            }
        })

        test("an hlsl fence colours its types", () => {
            const tokenizer = createCodeTokenizer(getLanguage("hlsl")!)
            const tokens = tokenizeSingle(tokenizer, "float3 c = lerp(a, b, 0.5);")
            const typeToken = tokens.find(t => t.text === "float3")
            expect(typeToken).toBeDefined()
            expect(typeToken!.color).toBeDefined()
        })
    })

    describe("JSON", () => {
        const jsonDef = getLanguage("json")!
        const tokenizer = createCodeTokenizer(jsonDef)

        test("tokenizes JSON keys and values", () => {
            const tokens = tokenizeSingle(tokenizer, '  "name": "value"')
            expect(getText(tokens)).toBe('  "name": "value"')
        })

        test("tokenizes booleans and null", () => {
            const tokens = tokenizeSingle(tokenizer, "  true, false, null")
            const boolToken = tokens.find(t => t.text === "true")
            expect(boolToken).toBeDefined()
        })
    })

    describe("Python", () => {
        const pyDef = getLanguage("python")!
        const tokenizer = createCodeTokenizer(pyDef)

        test("tokenizes Python keywords", () => {
            const tokens = tokenizeSingle(tokenizer, "def hello(name):")
            expect(tokens[0].text).toBe("def")
        })

        test("tokenizes decorators", () => {
            const tokens = tokenizeSingle(tokenizer, "@property")
            expect(tokens[0].color).toBeDefined()
        })

        test("tokenizes triple-quoted strings across lines", () => {
            const results = tokenizeAll(tokenizer, [
                '"""',
                "multi-line string",
                '"""',
            ])
            // First line opens string
            expect(results[0].tokens[0].color).toBeDefined()
            // Middle line continues string
            expect(results[1].tokens[0].color).toBeDefined()
        })
    })

    describe("Language Registry", () => {
        test("resolves language aliases", () => {
            expect(getLanguage("js")).toBeDefined()
            expect(getLanguage("ts")).toBeDefined()
            expect(getLanguage("typescript")).toBeDefined()
            expect(getLanguage("py")).toBeDefined()
        })

        test("returns undefined for unknown language", () => {
            expect(getLanguage("cobol")).toBeUndefined()
        })
    })
})

// Markdown Tokenizer

describe("Markdown Tokenizer", () => {
    const tokenizer = createMarkdownTokenizer()

    describe("Inline Formatting", () => {
        test("bold text dims markers", () => {
            const tokens = tokenizeSingle(tokenizer, "**bold**")
            expect(tokens.length).toBe(3)
            expect(tokens[0].text).toBe("**")
            expect(tokens[0].opacity).toBeDefined()
            expect(tokens[0].opacity).toBeLessThan(1)
            expect(tokens[1].text).toBe("bold")
            expect(tokens[1].fontWeight).toBe("bold")
            expect(tokens[2].text).toBe("**")
        })

        test("italic text dims markers", () => {
            const tokens = tokenizeSingle(tokenizer, "*italic*")
            expect(tokens.length).toBe(3)
            expect(tokens[0].text).toBe("*")
            expect(tokens[1].text).toBe("italic")
            expect(tokens[1].fontStyle).toBe("italic")
            expect(tokens[2].text).toBe("*")
        })

        test("inline code dims backticks", () => {
            const tokens = tokenizeSingle(tokenizer, "`code`")
            expect(tokens.length).toBe(3)
            expect(tokens[0].text).toBe("`")
            expect(tokens[0].opacity).toBeDefined()
            expect(tokens[1].text).toBe("code")
            expect(tokens[1].color).toBeDefined()
            expect(tokens[2].text).toBe("`")
        })

        test("mixed inline formatting", () => {
            const tokens = tokenizeSingle(tokenizer, "Hello **world** and *more*")
            expect(getText(tokens)).toBe("Hello **world** and *more*")
            // Should contain bold and italic tokens
            const boldToken = tokens.find(t => t.fontWeight === "bold")
            expect(boldToken).toBeDefined()
            expect(boldToken!.text).toBe("world")
            const italicToken = tokens.find(t => t.fontStyle === "italic")
            expect(italicToken).toBeDefined()
            expect(italicToken!.text).toBe("more")
        })

        test("preserves plain text", () => {
            const tokens = tokenizeSingle(tokenizer, "just plain text")
            expect(tokens.length).toBe(1)
            expect(tokens[0].text).toBe("just plain text")
        })
    })

    describe("Headings", () => {
        test("h1 has large font size", () => {
            const { result } = tokenizer.tokenizeLine("# Title", tokenizer.initialState(), 0)
            const contentToken = result.tokens.find(t => t.fontWeight === "bold")
            expect(contentToken).toBeDefined()
            expect(contentToken!.fontSize).toBe(24)
            expect(result.decoration?.lineHeight).toBe(36)
        })

        test("h2 has medium font size", () => {
            const { result } = tokenizer.tokenizeLine("## Subtitle", tokenizer.initialState(), 0)
            const contentToken = result.tokens.find(t => t.fontWeight === "bold")
            expect(contentToken).toBeDefined()
            expect(contentToken!.fontSize).toBe(20)
        })

        test("h3 has smaller font size", () => {
            const { result } = tokenizer.tokenizeLine("### Section", tokenizer.initialState(), 0)
            const contentToken = result.tokens.find(t => t.fontWeight === "bold")
            expect(contentToken).toBeDefined()
            expect(contentToken!.fontSize).toBe(17)
        })

        test("heading marker is dimmed", () => {
            const { result } = tokenizer.tokenizeLine("# Title", tokenizer.initialState(), 0)
            expect(result.tokens[0].text).toBe("# ")
            expect(result.tokens[0].opacity).toBeDefined()
            expect(result.tokens[0].opacity).toBeLessThan(1)
        })
    })

    describe("Fenced Code Blocks", () => {
        test("code block with language", () => {
            const results = tokenizeAll(tokenizer, [
                "```js",
                "const x = 5",
                "```",
            ])
            // Opening fence is dimmed
            expect(results[0].tokens[0].opacity).toBeDefined()
            expect(results[0].decoration?.backgroundColor).toBeDefined()
            // Code line is syntax-highlighted
            expect(results[1].tokens.length).toBeGreaterThan(0)
            expect(results[1].decoration?.backgroundColor).toBeDefined()
            // Closing fence
            expect(results[2].tokens[0].opacity).toBeDefined()
        })

        test("code block without language", () => {
            const results = tokenizeAll(tokenizer, [
                "```",
                "plain code",
                "```",
            ])
            expect(results[0].decoration?.backgroundColor).toBeDefined()
            expect(results[1].decoration?.backgroundColor).toBeDefined()
        })

        test("state propagates correctly across code blocks", () => {
            const results = tokenizeAll(tokenizer, [
                "normal text",
                "```js",
                "const x = 5",
                "```",
                "normal again",
            ])
            // Line 0: normal
            expect(results[0].decoration?.backgroundColor).toBeUndefined()
            // Line 1: fence
            expect(results[1].decoration?.backgroundColor).toBeDefined()
            // Line 2: code
            expect(results[2].decoration?.backgroundColor).toBeDefined()
            // Line 3: fence close
            expect(results[3].decoration?.backgroundColor).toBeDefined()
            // Line 4: back to normal
            expect(results[4].decoration?.backgroundColor).toBeUndefined()
        })
    })

    describe("Blockquotes", () => {
        test("blockquote marker is dimmed", () => {
            const { result } = tokenizer.tokenizeLine("> quoted text", tokenizer.initialState(), 0)
            expect(result.tokens[0].text).toBe("> ")
            expect(result.tokens[0].opacity).toBeDefined()
            expect(result.decoration?.backgroundColor).toBeDefined()
        })

        test("blockquote content is italic", () => {
            const { result } = tokenizer.tokenizeLine("> quoted text", tokenizer.initialState(), 0)
            const contentToken = result.tokens.find(t => t.text === "quoted text")
            expect(contentToken).toBeDefined()
            expect(contentToken!.fontStyle).toBe("italic")
        })
    })

    describe("Incremental State", () => {
        test("states are equal when not in code block", () => {
            const s1 = tokenizer.initialState()
            const s2 = tokenizer.initialState()
            expect(tokenizer.statesEqual!(s1, s2)).toBe(true)
        })

        test("states differ inside vs outside code block", () => {
            const s1 = tokenizer.initialState()
            const { state: s2 } = tokenizer.tokenizeLine("```js", s1, 0)
            expect(tokenizer.statesEqual!(s1, s2)).toBe(false)
        })
    })
})
