#!/usr/bin/env node
// check-bundled-assets.mjs — brush-asset bundling drift gate (#555).
//
// The runtime references bundled brush textures via shapeAssetPath /
// grainAssetPath string literals (js/src/brush-library/defaults.ts,
// js/src/brush-simple/categories.ts). Three sync-locked lists must carry
// every referenced file, or a clean-room payload ships a brush with a
// missing texture while dev trees mask it with stale full-directory
// copies (exactly how crusty.jpg slipped through: referenced by 06cdbd93
// for the Charcoal simple-mode tip, absent from every list, caught only in
// the #555 Steam depot rehearsal):
//
//   - CMakeLists.txt MAGERIE_BUNDLED_SHAPES / MAGERIE_BUNDLED_GRAINS, the
//     one list each that both platforms' bundle copies use (#982)
//   - scripts/windows-payload.ps1 $script:PayloadDefaultShapes, the shape
//     keep-list both Windows release lanes share (#739)
//
// This gate parses the references and fails when any list misses one, or
// when a referenced file is missing from assets/ on disk. Run by test.sh
// and test.ps1 alongside the other drift gates.

import { readdirSync, existsSync } from "node:fs"
import { join, dirname, basename } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

function* walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) yield* walk(p)
        else if (/\.(ts|tsx)$/.test(e.name)) yield p
    }
}

const refs = new Set()
for (const f of walk(join(ROOT, "js/src"))) {
    const src = readText(f)
    for (const m of src.matchAll(/(?:shape|grain)AssetPath:\s*"(assets\/brush-[^"]+)"/g)) {
        refs.add(m[1])
    }
}
if (refs.size === 0) {
    console.error("bundled-assets: found ZERO shapeAssetPath/grainAssetPath references — the parser is broken, not the lists")
    process.exit(1)
}

const cmake = readText(join(ROOT, "CMakeLists.txt"))
const PAYLOAD_PS = "scripts/windows-payload.ps1"
const payloadPs = readText(join(ROOT, PAYLOAD_PS))
const shapeKeep = payloadPs.match(/\$script:PayloadDefaultShapes\s*=\s*@\(([^)]*)\)/)

/** The body of `set(NAME ...)`, which both platforms' bundle copies use. */
function cmakeList(name) {
    const m = cmake.match(new RegExp(`\\bset\\(${name}\\b([^)]*)\\)`))
    if (!m) {
        console.error(`bundled-assets: no set(${name} ...) in CMakeLists.txt, the parser is broken, not the lists`)
        process.exit(1)
    }
    return m[1]
}

const problems = []
for (const ref of [...refs].sort()) {
    const name = basename(ref)
    if (!existsSync(join(ROOT, ref))) {
        problems.push(`${ref}: referenced but missing from assets/ on disk`)
        continue
    }
    const listName = ref.startsWith("assets/brush-shapes/") ? "MAGERIE_BUNDLED_SHAPES" : "MAGERIE_BUNDLED_GRAINS"
    const list = cmakeList(listName)
    if (!list.includes(`\${CMAKE_SOURCE_DIR}/${ref}`)) {
        problems.push(`${ref}: missing from CMakeLists.txt ${listName}`)
    }
    // The Windows payload curation keep-lists the shapes dir (test runs
    // mirror every authoring shape into build\Release).
    if (ref.startsWith("assets/brush-shapes/")) {
        if (!shapeKeep || !shapeKeep[1].includes(`"${name}"`)) {
            problems.push(`${ref}: missing from ${PAYLOAD_PS} $script:PayloadDefaultShapes keep-list`)
        }
    }
}

if (problems.length) {
    console.error("Bundled brush-asset drift (referenced by shapeAssetPath/grainAssetPath but not shipped):")
    for (const p of problems) console.error("  - " + p)
    console.error("Fix: add the file to MAGERIE_BUNDLED_SHAPES / MAGERIE_BUNDLED_GRAINS in CMakeLists.txt and the Windows payload keep-list (scripts/windows-payload.ps1).")
    process.exit(1)
}
console.log(`bundled-assets: ${refs.size} referenced brush asset(s) all shipped (CMake bundle lists, Windows payload keep-list)`)
