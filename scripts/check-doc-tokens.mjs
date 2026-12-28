#!/usr/bin/env node
// check-doc-tokens.mjs — doc/token drift gate (#421).
//
// The token tables in docs/ui-guidelines.md and js/src/theme/README.md are
// hand-maintained copies of js/src/theme/tokens.ts. They have drifted before
// (stale accent hex, 5-vs-7 port families, a font scale one step old), and
// agents copy doc values into code. This check parses every markdown table
// row whose first cell is exactly one backticked token name and compares the
// second cell against the value in tokens.ts.
//
// Usage: node scripts/check-doc-tokens.mjs --check

import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

const TOKENS_PATH = join(ROOT, "js/src/theme/tokens.ts")
const DOC_PATHS = [
    "docs/ui-guidelines.md",
    "js/src/theme/README.md",
]

// Extract token values from tokens.ts

const source = readText(TOKENS_PATH)

/** Extract `key: value` pairs from a named `export const <name>` block. */
function extractBlock(name) {
    const start = source.indexOf(`const ${name}`)
    if (start === -1) return {}
    const open = source.indexOf("{", start)
    let depth = 0
    let end = open
    for (let i = open; i < source.length; i++) {
        if (source[i] === "{") depth++
        else if (source[i] === "}") {
            depth--
            if (depth === 0) { end = i; break }
        }
    }
    const body = source.slice(open + 1, end)
    const map = {}
    // numeric entries:  fontSizeXs: 11,   "2xl": 24,
    for (const m of body.matchAll(/^\s*"?([\w-]+)"?:\s*(-?[\d.]+)\s*,/gm)) {
        map[m[1]] = Number(m[2])
    }
    // string entries:  background: "#292929",  hoverOverlay: "rgba(...)",
    for (const m of body.matchAll(/^\s*"?([\w-]+)"?:\s*"([^"]+)"\s*,/gm)) {
        map[m[1]] = m[2]
    }
    return map
}

// Later blocks win on key collisions; keep spacing's short keys (xs/sm/...)
// by merging it last among numeric scales. Colors merge separately - no
// key overlap with the scales.
const tokenMap = {
    ...extractBlock("typography"),
    ...extractBlock("sizing"),
    ...extractBlock("effects"),
    ...extractBlock("BASE_NODEGRAPH"),
    ...extractBlock("carbonNodeGraph"),
    ...extractBlock("carbonColors"),
    ...extractBlock("spacing"),
}

// Compare docs against the map

const normColor = (s) => s.toLowerCase().replace(/\s+/g, "")
const looksLikeColor = (s) => /^#[0-9a-f]{3,8}$/i.test(s) || /^rgba?\(/i.test(s)

const failures = []

for (const relPath of DOC_PATHS) {
    const docPath = join(ROOT, relPath)
    const lines = readText(docPath).split("\n")

    lines.forEach((line, idx) => {
        // Row whose FIRST cell is exactly one backticked token name.
        const m = line.match(/^\|\s*`([\w-]+)`\s*\|\s*([^|]+)\|/)
        if (!m) return
        const [, token, rawValue] = m
        if (!(token in tokenMap)) return

        const expected = tokenMap[token]
        const docValue = rawValue.trim().replace(/^`|`$/g, "")

        if (typeof expected === "number") {
            // "100ms" -> 100, "0.5" -> 0.5; cells with no leading number are skipped
            const num = docValue.match(/^(-?[\d.]+)/)
            if (!num) return
            if (Number(num[1]) !== expected) {
                failures.push(`${relPath}:${idx + 1}  \`${token}\` documented as ${num[1]}, tokens.ts says ${expected}`)
            }
        } else if (looksLikeColor(docValue)) {
            if (normColor(docValue) !== normColor(expected)) {
                failures.push(`${relPath}:${idx + 1}  \`${token}\` documented as ${docValue}, tokens.ts says ${expected}`)
            }
        }
    })
}

if (failures.length > 0) {
    console.error("Doc token tables drifted from js/src/theme/tokens.ts:\n")
    for (const f of failures) console.error("  " + f)
    console.error("\nFix the doc (or the token) so they agree. tokens.ts is the source of truth.")
    process.exit(1)
}

console.log(`doc-tokens: ${DOC_PATHS.length} docs checked against tokens.ts - no drift.`)
process.exit(0)
