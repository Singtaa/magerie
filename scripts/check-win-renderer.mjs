#!/usr/bin/env node
// Windows renderer rules (#922 L9), each with
// a reasoned allowlist. Static text scan; runs on any platform.
//   1. Readback: a D2DRenderer method that reads a texture back to the CPU
//      (WithReadback / ReadTextureData) has a GPU path: RunCompute or a TryCompute* (#503).
//   2. No static-duration ComPtr: its atexit Release can run after the
//      providing DLL unloads, a 0xC0000005 at exit (#455, #492). Leak a raw
//      pointer instead (ThreadWicFactory).
//   3. D2D1::RoundedRect takes a radius ClampedCornerRadius/Radii has seen:
//      D2D clamps per axis, so radiusFull draws an ellipse, not a pill (#487).
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const WIN_DIR = path.join(ROOT, "src", "platform", "windows")
// D2DRenderer.cpp and the D2DRenderer+<Op>.cpp files split out of it (#190).
const RENDERERS = ["D2DRenderer.cpp", ...fs.readdirSync(WIN_DIR).filter((n) => /^D2DRenderer\+\w+\.cpp$/.test(n)).sort()]
    .map((n) => path.join(WIN_DIR, n))
const rel = (f) => path.relative(ROOT, f).split(path.sep).join("/")

// Off the per-frame / per-dab paths; the CPU read is the job.
const READBACK_OK = new Map([
    ["D2DRenderer::ReadTextureData", "the readback primitive itself"],
    ["D2DRenderer::ExportTextureToFile", "a file export: the bytes go to an encoder on the CPU"],
    ["D2DRenderer::CropExtendTexture", "one-shot crop / extend on a document edit, not per frame"],
    ["D2DRenderer::RotateTexture90", "one-shot rotate on a document edit, not per frame"],
])

// Functions in file order: { name, start, lines: [{ n, text }] }.
function functionsOf(file) {
    const lines = readText(file).split("\n")
    const fns = []
    let cur = null
    lines.forEach((text, i) => {
        const def = /^[A-Za-z_][\w:<>*&,\s]*?\b((?:\w+::)?~?\w+)\s*\(/.exec(text)
        if (def && !/;\s*$/.test(text) && !/^(namespace|using|return|if|for|while|switch)\b/.test(text)) {
            cur = { name: def[1], start: i + 1, lines: [], file }
            fns.push(cur)
        }
        if (cur) cur.lines.push({ n: i + 1, text })
    })
    return fns
}

const errors = []
const fns = RENDERERS.flatMap(functionsOf)

// 1. Readback without a GPU path.
const readbackHits = new Set()
for (const fn of fns) {
    if (!fn.name.startsWith("D2DRenderer::")) continue
    const body = fn.lines.map((l) => l.text).join("\n")
    if (!/\b(WithReadback|ReadTextureData)\s*\(/.test(body) || /\b(TryCompute\w*|RunCompute)\s*\(/.test(body)) continue
    readbackHits.add(fn.name)
    if (!READBACK_OK.has(fn.name)) {
        errors.push(`${rel(fn.file)}:${fn.start}: ${fn.name} reads a texture back to the CPU with no RunCompute or TryCompute* path:` +
            "give it a compute kernel, or allowlist it in READBACK_OK with the reason it is off the hot path")
    }
}
for (const name of READBACK_OK.keys()) {
    if (!readbackHits.has(name)) errors.push(`check-win-renderer: READBACK_OK lists ${name}, which no longer reads back without a GPU path: drop the row`)
}

// 2. Static-duration ComPtr anywhere in the Windows platform layer.
// A variable (not a function returning one): function-local or file static,
// or a namespace-scope global at column 0.
const comPtr = /^(?:\s*static\s+(?:inline\s+)?|(?=[A-Za-z]))(?:Microsoft::WRL::)?ComPtr<[^>]+>\s+\w+\s*[;={]/
for (const name of fs.readdirSync(WIN_DIR).filter((n) => /\.(cpp|h|mm)$/.test(n)).sort()) {
    const file = path.join(WIN_DIR, name)
    readText(file).split("\n").forEach((text, i) => {
        if (comPtr.test(text)) {
            errors.push(`${rel(file)}:${i + 1}: a static-duration ComPtr releases at exit, maybe after its DLL unloads: ` +
                "hold a raw pointer (leak it, or Release it in teardown), as ThreadWicFactory does")
        }
    })
}

// 3. Every D2D1::RoundedRect in a function that clamps first, or in one taking
// clamped radii, whose every call clamps.
const CLAMPED_PARAM = new Set(["D2DRenderer::FillRoundedShape"])
const clampCall = /\bClampedCornerRadi(?:us|i)\s*\(/
const clampDef = /^static \w+ ClampedCornerRadi(?:us|i)\b/
let rounded = 0
for (const fn of fns) {
    let clamped = CLAMPED_PARAM.has(fn.name)
    for (const { n, text } of fn.lines) {
        for (const sink of CLAMPED_PARAM) {
            const call = new RegExp(`\\b${sink.split("::").pop()}\\s*\\(`)
            if (fn.name !== sink && call.test(text) && !clampCall.test(text)) {
                errors.push(`${rel(fn.file)}:${n}: ${sink} takes clamped radii: pass ClampedCornerRadii(rect, radii)`)
            }
        }
        if (clampCall.test(text) && !clampDef.test(text)) clamped = true
        if (!/\bD2D1::RoundedRect\s*\(/.test(text)) continue
        rounded++
        if (!clamped) {
            errors.push(`${rel(fn.file)}:${n}: D2D1::RoundedRect in ${fn.name} before any ClampedCornerRadius/Radii: ` +
                "D2D clamps each axis alone, so a radius past h/2 draws an ellipse. Clamp the radius at entry")
        }
    }
}

if (errors.length) {
    for (const e of errors) console.error(e)
    console.error(`\ncheck-win-renderer: ${errors.length} Windows renderer rule(s) broken.`)
    process.exit(1)
}
console.log(`check-win-renderer: readback paths allowlisted (${READBACK_OK.size}), no static ComPtr, ${rounded} RoundedRect sites clamped`)
