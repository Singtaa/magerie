#!/usr/bin/env node
// Windows translation-unit declaration-order gate.
//
// D2DRenderer.cpp is ~13k lines and holds every HLSL kernel source string and
// its matching cbuffer mirror struct in file-local (anonymous-namespace) scope,
// interleaved with the out-of-line D2DRenderer member functions that use them.
//
// C++ unqualified lookup inside an out-of-line member body only sees
// namespace-scope declarations that PRECEDE the definition. Declare a kernel
// next to its siblings at the bottom of the file, use it from a member defined
// near the top, and MSVC rejects the whole translation unit with C2065 - while
// every Mac gate stays green, because MetalRenderer.mm never includes this file.
//
// That is exactly what shipped in #569 (ed13319f): kSeparableBlurHLSL and
// SeparableBlurParams were declared at ~11.9k and used at ~10.3k, so the
// blocking Windows CI job could not build main. Nothing here could catch it.
//
// This gate is deliberately narrow and syntactic: for every file-local shader
// source constant and *Params struct, the declaration must precede every use.
// It needs no compiler, so it runs on Mac in milliseconds.
//
// Second check, same translation unit: the compute-shader PREWARM TABLE.
// StartComputeShaderPrewarm compiles every kernel off-thread at startup, keyed
// by (source expression, entry point). A GetOrCompileComputeShader or RunCompute call site
// with no matching row compiles lazily on the main thread the first time it
// runs (#594 measured 31-144 ms per kernel), and nothing fails: the wet-brush
// kernels csBrushStampWet / csWetEdges / csBurntEdges shipped that way
// (HEALTH_REPORT 2026-09-30 M1). Every literal call site must have a row with
// the same source expression and entry point, and every row must match a call
// site (a stale row warms a kernel nobody asks for).
// UAV variants are ignored (runtime value at the site); MAGERIE_SHADER_DIAG
// prints MISSED-PREWARM for an unwarmed one.
//
// D2DRenderer's members span D2DRenderer.cpp and one D2DRenderer+<Op>.cpp per
// op split out of it (#190): the first three checks read every one of them.
//
// Third check: MSVC rejects one string literal over 16,380 bytes (C2026);
// clang takes it, so the Mac gates miss it. Split a long kernel into adjacent
// literals: ...)hlsl" R"hlsl(...

import { readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

const WIN = "src/platform/windows"
const FILES = [
    `${WIN}/D2DRenderer.cpp`,
    ...readdirSync(join(ROOT, WIN)).filter((n) => /^D2DRenderer\+\w+\.cpp$/.test(n)).sort().map((n) => `${WIN}/${n}`),
]

const DECL_PATTERNS = [
    // constexpr const char* kFooHLSL = R"hlsl( ... )hlsl";
    /^\s*(?:constexpr\s+)?const\s+char\s*\*\s*(k\w+)\s*=/,
    // struct FooParams { ... };
    /^\s*struct\s+(\w*Params)\s*\{/,
]

let failed = false
let scanned = 0

for (const rel of FILES) {
    let text
    try {
        text = readText(join(ROOT, rel))
    } catch {
        // The Windows sources are present in every checkout; a missing file is
        // a real problem, not something to skip past.
        console.error(`check-win-decl-order: cannot read ${rel}`)
        failed = true
        continue
    }
    const lines = text.split("\n")

    const declLine = new Map()
    lines.forEach((line, i) => {
        for (const re of DECL_PATTERNS) {
            const m = re.exec(line)
            if (m && !declLine.has(m[1])) declLine.set(m[1], i + 1)
        }
    })
    scanned += declLine.size

    for (const [name, decl] of declLine) {
        const use = new RegExp(`\\b${name}\\b`)
        for (let i = 0; i < lines.length; i++) {
            const lineNo = i + 1
            if (lineNo >= decl) break
            const line = lines[i]
            if (line.trimStart().startsWith("//")) continue
            if (!use.test(line)) continue
            failed = true
            console.error(
                `${rel}:${lineNo}: '${name}' is used here but declared at line ${decl}.\n` +
                `  MSVC rejects this (C2065) - an out-of-line member body only sees\n` +
                `  namespace-scope declarations that precede it. Move the declaration\n` +
                `  into an anonymous namespace ABOVE its first use.\n` +
                `  ${line.trim().slice(0, 100)}`
            )
            break
        }
    }
}

if (failed) {
    console.error("\ncheck-win-decl-order: Windows translation unit would not compile.")
    process.exit(1)
}

// Prewarm table parity

const PREWARM_FILE = FILES[0]
const texts = FILES.map((rel) => ({ rel, text: readText(join(ROOT, rel)) }))
const prewarmText = texts[0].text
const lineIn = (text, index) => text.slice(0, index).split("\n").length
const lineOf = (index) => lineIn(prewarmText, index)
const norm = (args) => args.replace(/\s+/g, " ").trim()

const tableStart = prewarmText.indexOf("void D2DRenderer::StartComputeShaderPrewarm")
const tableEnd = tableStart < 0 ? -1 : prewarmText.indexOf("});", tableStart)
if (tableStart < 0 || tableEnd < 0) {
    console.error(`check-win-decl-order: cannot find the prewarm table in ${PREWARM_FILE}`)
    process.exit(1)
}
const ROW = /^[ \t]*\{\s*(.*?"\w+")(?:\s*,\s*(?:kUnormU0|UavTypes\{\s*0x[0-9A-Fa-f]+\s*\}))?\s*\},?[ \t]*\r?$/gm
const SITE_UAV = /,\s*(?:UavTypesOf\(\{[^{}]*\}\)|uavTypes|kUnormU0)\s*$/
const tableRows = new Map()
for (const m of prewarmText.slice(tableStart, tableEnd).matchAll(ROW)) {
    tableRows.set(norm(m[1]), lineOf(tableStart + m.index))
}

const callSites = []
for (const { rel, text } of texts) {
    for (const m of text.matchAll(/GetOrCompileComputeShader\(([\s\S]*?)\);/g)) {
        // Only literal-entry call sites: the method's own definition forwards a
        // variable, and user Shader-node programs compile through the WithError path.
        const args = m[1].trim().replace(SITE_UAV, "")
        if (!/"\w+"\s*$/.test(args)) continue
        callSites.push({ key: norm(args), rel, line: lineIn(text, m.index) })
    }
    // RunCompute({ .hlsl = <source>, .entry = "<entry>", ... }) compiles the same way.
    for (const m of text.matchAll(/\.hlsl\s*=\s*([\s\S]*?),\s*\.entry\s*=\s*("\w+")/g)) {
        callSites.push({ key: norm(`${m[1]}, ${m[2]}`), rel, line: lineIn(text, m.index) })
    }
}

let prewarmFailed = false
for (const site of callSites) {
    if (tableRows.has(site.key)) continue
    prewarmFailed = true
    console.error(
        `${site.rel}:${site.line}: compute kernel has no prewarm row: { ${site.key} }\n` +
        `  It compiles on the main thread the first time it runs. Add the row, with\n` +
        `  the same source expression and entry point, to StartComputeShaderPrewarm.`
    )
}
const siteKeys = new Set(callSites.map((c) => c.key))
for (const [key, line] of tableRows) {
    if (siteKeys.has(key)) continue
    prewarmFailed = true
    console.error(
        `${PREWARM_FILE}:${line}: prewarm row matches no call site: { ${key} }\n` +
        `  It warms a kernel nobody asks for. Update it to the call site's source\n` +
        `  expression and entry point, or delete it.`
    )
}
if (prewarmFailed) {
    console.error("\ncheck-win-decl-order: the Windows compute-shader prewarm table has drifted.")
    process.exit(1)
}

// One dispatch path
// DispatchCompute refuses a kernel that reads past its constant upload; a raw
// Dispatch / CSSetShader skips that check.
const dispatchStart = prewarmText.indexOf("void D2DRenderer::DispatchCompute(")
const dispatchEnd = dispatchStart < 0 ? -1 : prewarmText.indexOf("\n}", dispatchStart)
const rawDispatch = texts.flatMap(({ rel, text }) => [...text.matchAll(/->(Dispatch|CSSetShader)\(/g)]
    .filter((m) => rel !== PREWARM_FILE || m.index < dispatchStart || m.index > dispatchEnd)
    .map((m) => ({ rel, line: lineIn(text, m.index), call: m[1] })))
for (const d of rawDispatch) {
    console.error(`${d.rel}:${d.line}: raw ${d.call}: dispatch through DispatchCompute(shader, x, y, z)`)
}
if (dispatchStart < 0 || rawDispatch.length) {
    if (dispatchStart < 0) console.error(`check-win-decl-order: no D2DRenderer::DispatchCompute in ${PREWARM_FILE}`)
    process.exit(1)
}

// One context path
// D3DImmediateContext hands the context out only with D2D's lock held (#417);
// GetImmediateContext would hand it out without.
const rawContext = texts.flatMap(({ rel, text }) => [...text.matchAll(/GetImmediateContext\(/g)]
    .map((m) => ({ rel, line: lineIn(text, m.index) })))
for (const c of rawContext) {
    console.error(`${c.rel}:${c.line}: GetImmediateContext: use _d3dContext.Lock()`)
}
if (rawContext.length) process.exit(1)

// MSVC string literal size
const MSVC_LITERAL_MAX = 16380
function sources(dir) {
    return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap(e => {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) return sources(rel)
        return /\.(cpp|h)$/.test(e.name) ? [rel] : []
    })
}
let literals = 0
const tooBig = []
for (const rel of [...sources("src/core"), ...sources("src/platform/windows")]) {
    const text = readText(join(ROOT, rel))
    for (const m of text.matchAll(/R"([^(\s]{0,16})\(([\s\S]*?)\)\1"/g)) {
        literals++
        const bytes = Buffer.byteLength(m[2], "utf8")
        if (bytes > MSVC_LITERAL_MAX) tooBig.push(`${rel}:${text.slice(0, m.index).split("\n").length}: raw string literal of ${bytes} bytes, MSVC stops at ${MSVC_LITERAL_MAX} (C2026): split it into adjacent literals, )${m[1]}" R"${m[1]}(`)
    }
}
for (const t of tooBig) console.error(t)
if (tooBig.length) {
    console.error("\ncheck-win-decl-order: a string literal is too long for MSVC.")
    process.exit(1)
}

console.log(
    `check-win-decl-order: ${scanned} file-local shader/param names, all declared before first use; ` +
    `${callSites.length} kernel call sites all prewarmed (${tableRows.size} rows); every dispatch checked; ` +
    `no GetImmediateContext; ${literals} raw string literals under MSVC's ${MSVC_LITERAL_MAX} bytes`
)
