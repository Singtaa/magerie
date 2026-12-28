#!/usr/bin/env node
// check-metal-dispatch.mjs: Metal compute goes through MetalComputePass (#934).
//
// MetalComputePass (src/platform/apple/shared/MetalCompute.h) refuses a
// dispatch whose kernel reads a buffer bound short or not at all, or writes
// one bound as bytes, against the arguments MetalKernels::Make reflected. A raw encoder,
// pipeline, bind or dispatch call skips that check. Twin of the raw
// Dispatch / CSSetShader rule in check-win-decl-order.mjs.
//
//   node scripts/check-metal-dispatch.mjs    exit 1 on any raw call

import { readdirSync, statSync } from "node:fs"
import { join, dirname, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const DIR = join(ROOT, "src", "platform", "apple")
const OWNER = "src/platform/apple/shared/MetalCompute.mm"
const RAW = /\b(computeCommandEncoder|setComputePipelineState:|setBytes:|setBuffers?:|setBufferOffset:|dispatchThreadgroups:|dispatchThreads:|newComputePipelineStateWith\w+:)/g

function* walk(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) yield* walk(p)
        else if (/\.(mm|m|h)$/.test(name)) yield p
    }
}

// Comments blanked, line breaks kept.
const code = src => src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, m => m.replace(/[^\n]/g, " "))

const hits = []
let files = 0
for (const file of walk(DIR)) {
    const rel = relative(ROOT, file).split("\\").join("/")
    if (rel === OWNER) continue
    files++
    const text = code(readText(file))
    for (const m of text.matchAll(RAW)) {
        const line = text.slice(0, m.index).split("\n").length
        hits.push(`${rel}:${line}: raw ${m[1].replace(/:$/, "")}: use MetalComputePass / MetalKernels::Make (MetalCompute.h)`)
    }
}
if (hits.length) {
    for (const h of hits) console.error(h)
    process.exit(1)
}
console.log(`check-metal-dispatch: OK, ${files} Apple sources, compute only through MetalComputePass.`)
