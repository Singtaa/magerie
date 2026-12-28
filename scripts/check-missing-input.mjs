#!/usr/bin/env node
// check-missing-input.mjs: a node with nothing on an input it needs answers
// through waitingFor (js/src/nodes/_waiting.ts, #1402), never a hand-rolled
// error. A native twin (src/core/pipeline/ExecutorRegistry.cpp) answers
// through WaitingOutput, never ErrorOutput.
//
// An error marks the node Errored and puts the red chip on it, so a node just
// placed would go red. waitingFor answers empty with a quiet note the
// pipeline reports as `waiting`. This fails any node source whose error
// output or throw reads as a missing input ("Missing image input", "No
// inputs connected", "Connect an Image"). A wired input whose pixels would not
// read is not missing, so "Luminance: no input data available" passes. A
// message that reaches the error through a local helper (errOut("Missing
// image input")) is caught by its wording alone: any string in a node file
// that opens "Missing ... input" or says "inputs required".
//
// A plain empty is the other way to lose the note (#1404): a guard on a
// getInput result (!x, x.type !== ..., x === null) that answers
// { type: "empty" } with no waitingFor within four lines. Nothing marks the
// node, so an agent running the board headless cannot tell it from a node
// with nothing to draw. A cancelled run's empty is not a missing input and
// passes, as does a guard of another shape (a helper, a getInput inline in the
// condition): this reads the common one.
//
//   node scripts/check-missing-input.mjs    exit 1 on a hand-rolled one

import { join, dirname, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const MISSING = /^(Missing\b|No\b[^"`]*\b(inputs?|connected)\b|Connect (an?|the)\b|[^"`]*\bnot connected\b)/i
const MISSING_ANYWHERE = /^(Missing\b[^"`]*\binputs?\b|[^"`]*\binputs? (are )?required\b)/i
const LITERAL = /(["`])((?:(?!\1)[^\\]|\\.)*)\1/g
// The string a node fails with: an error output's message, a throw, or a
// native twin's ErrorOutput.
const MESSAGE = /(?:message:\s*|new Error\(\s*|ErrorOutput\([^,()]+,\s*)(["`])((?:(?!\1)[^\\]|\\.)*)\1/g

const files = execFileSync("git", ["ls-files", "js/src/nodes"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter(f => /\.tsx?$/.test(f))
    .concat("src/core/pipeline/ExecutorRegistry.cpp")

// A variable holding a getInput result, and an empty answer without a note.
const INPUT_VAR = /(?:const|let)\s+(\w+)\s*=\s*(?:await\s+)?context\.getInput\(/g
const PLAIN_EMPTY = /type:\s*"empty"(?![^}]*waitingFor)/
const COMMENT = /^\s*(\/\/|\*)/

/** Lines where a guard on an input answers a plain empty (#1404). */
function plainEmpties(text) {
    const vars = [...new Set([...text.matchAll(INPUT_VAR)].map(m => m[1]))]
    const lines = text.split("\n")
    const found = []
    lines.forEach((line, i) => {
        if (COMMENT.test(line) || !/\bif\s*\(/.test(line) || /isCancelled/.test(line)) return
        const guarded = vars.some(v => new RegExp(`(!\\s*${v}\\b(?!\\s*\\.)|\\b${v}\\??\\.type\\s*!==|\\b${v}\\s*===?\\s*(null|undefined))`).test(line))
        if (!guarded) return
        for (let j = i; j < Math.min(lines.length, i + 5); j++) {
            if (j > i && (/\bif\s*\(/.test(lines[j]) || /isCancelled/.test(lines[j]))) break
            if (PLAIN_EMPTY.test(lines[j])) { found.push(j); break }
        }
    })
    return found
}

const problems = []
const plain = []
for (const rel of files) {
    const text = readText(join(ROOT, rel))
    if (rel.startsWith("js/")) for (const j of plainEmpties(text)) plain.push(`${rel}:${j + 1}`)
    const lines = text.split("\n")
    lines.forEach((line, i) => {
        const found = new Set()
        for (const m of line.matchAll(MESSAGE)) if (MISSING.test(m[2])) found.add(m[2])
        if (!/^\s*(\/\/|\*)/.test(line)) for (const m of line.matchAll(LITERAL)) if (MISSING_ANYWHERE.test(m[2])) found.add(m[2])
        for (const text of found) problems.push(`${relative(ROOT, join(ROOT, rel))}:${i + 1}: "${text}"`)
    })
}

if (problems.length) {
    for (const p of problems) console.error(p)
    console.error(`\n${problems.length} missing-input error(s). Answer with waitingFor("<input port>") from js/src/nodes/_waiting.ts: an empty answer with a quiet note, not a red chip.`)
}
if (plain.length) {
    for (const p of plain) console.error(`${p}: a plain { type: "empty" } after a guard on the input`)
    console.error(`\n${plain.length} missing input(s) answered with no note (#1404). Answer with waitingFor("<input port>", <its output ports>) from js/src/nodes/_waiting.ts, so the pipeline reports the node as waiting.`)
}
if (problems.length || plain.length) process.exit(1)
console.log(`check-missing-input: OK, no node hand-rolls a missing-input error (${files.length} files).`)
