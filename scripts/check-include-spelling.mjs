#!/usr/bin/env node
// check-include-spelling.mjs: one spelling per native header (#926 A12).
// A header reached by two spellings ("SqliteFile.h" beside it, "storage/
// SqliteFile.h" elsewhere) is grep-blind and lets a stray include root
// decide what a name means. So:
//   - Magerie's own include roots are exactly src, src/core and
//     src/core/layout (Yoga's <yoga/...> only); a new root fails.
//   - Every quoted include in our files is its header's one spelling: a core
//     header from src/core ("fs/FileSystem.h"), a platform header from src
//     ("platform/windows/WindowsClipboard.h"), with no same-folder shortcut
//     and no "../". A vendored library header keeps its library's spelling
//     ("quickjs.h", "vterm.h", "tesselator.h", "sqlite3.h"); generated and
//     SDK headers are listed below.
//
//   node scripts/check-include-spelling.mjs --check

import { execFileSync } from "node:child_process"
import { dirname, join, posix, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const ROOTS = ["src", "src/core", "src/core/layout"]
// Not in src: build/generated, SDKs CMake points at, and the folder a checkout
// may not have (src/core/mesh/parts/README.md).
const OUTSIDE = new Set(["MagerieDevBuild.h", "MagerieSourceStamp.h", "Velopack.hpp", "mesh/body/BodyPart.h"])
const VENDOR = /^src\/core\/(layout\/yoga\/|scripting\/quickjs\/|storage\/sqlite3|path\/libtess2\/|terminal\/libvterm\/|renderer\/libdeflate\/|crypto\/tweetnacl)/

const cmake = readText(join(ROOT, "CMakeLists.txt"))
const magerieRoots = [...cmake.matchAll(/target_include_directories\(Magerie PRIVATE([^)]*)\)/g)]
    .flatMap(m => [...m[1].matchAll(/\$\{CMAKE_SOURCE_DIR\}\/(src[^\s"]*)/g)].map(r => r[1]))
const libRoots = [...cmake.matchAll(/target_include_directories\((?:quickjs|sqlite3|libtess2|libvterm) PUBLIC([^)]*)\)/g)]
    .flatMap(m => [...m[1].matchAll(/\$\{CMAKE_SOURCE_DIR\}\/(src[^\s"]*)/g)].map(r => r[1]))

const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter(f => f && existsSync(join(ROOT, f)))
const known = new Set(tracked)
const ours = tracked.filter(f => /\.(cpp|h|hpp|mm|m|inl|c)$/.test(f) && !VENDOR.test(f))

const failures = []
const extra = magerieRoots.filter(r => !ROOTS.includes(r))
const missing = ROOTS.filter(r => !magerieRoots.includes(r))
if (extra.length) failures.push(`CMakeLists.txt gives Magerie an include root beyond ${ROOTS.join(", ")}: ${extra.join(", ")}.\n    Fix: spell the include from src/core or src instead of adding a root.`)
if (missing.length) failures.push(`CMakeLists.txt lost the include root(s) ${missing.join(", ")}; this gate expects exactly ${ROOTS.join(", ")}.`)

const search = [...ROOTS, ...libRoots]
let checked = 0
for (const f of ours) {
    readText(join(ROOT, f)).split("\n").forEach((line, i) => {
        const m = /^\s*#\s*(?:include|import)\s+"([^"]+)"/.exec(line)
        if (!m) return
        checked++
        const inc = m[1]
        const target = [posix.dirname(f), ...search].map(r => posix.normalize(posix.join(r, inc))).find(c => known.has(c))
        if (!target) {
            if (!OUTSIDE.has(inc)) failures.push(`${f}:${i + 1} "${inc}" resolves to no file in src.\n    Fix: spell it from src/core or src, or list a generated / SDK header in OUTSIDE.`)
            return
        }
        if (VENDOR.test(target)) return
        const want = target.startsWith("src/core/") ? target.slice(9) : target.slice(4)
        if (inc !== want) failures.push(`${f}:${i + 1} "${inc}" should be "${want}" (one spelling per header: from src/core for core, from src for platform).`)
    })
}
if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`)
    process.exit(1)
}
console.log(`✓ include spelling: ${checked} quoted includes, one spelling each; roots ${ROOTS.join(", ")}`)
