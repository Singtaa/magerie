#!/usr/bin/env node
// source-stamp.mjs: a content hash of the native sources the app binary is
// built from (#922 M18). The build compiles it into the binary; -NoBuild /
// --no-build compare it with the tree, so a run never tests a stale binary
// under a normal-looking pass count. Content, not git: an uncommitted edit
// counts, and a checkout without git works.
//
//   node scripts/source-stamp.mjs [--platform macos|windows]
//       Prints the stamp of the tree for that platform (default: this one).
//   node scripts/source-stamp.mjs --header <out.h> [--platform p]
//       Writes the generated header CMake compiles in (SourceStamp.cpp);
//       rewrites it only when the stamp changed, so an unchanged tree
//       recompiles nothing.
//   node scripts/source-stamp.mjs --check <binary> --how <flag> [--platform p]
//       Exits 1 with one line naming the fix when the binary's stamp is not
//       the tree's, or the binary has none; 0 when they match.
//   node scripts/source-stamp.mjs --self-check
//       Plants a tree and a fake binary in a temp dir: a match is accepted, a
//       mismatch and an unstamped binary are refused, an edit to a built file
//       changes the stamp, and a doc, a test or the other platform's file
//       does not. Exits 1 on any miss (a run-gates gate).

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
export const MARKER = "MAGERIE_SOURCE_STAMP="
const STAMP_LEN = 16
const SOURCE_EXT = /\.(c|cpp|h|hpp|inc|m|mm|in|metal|rs)$/
// The spreadsheet engine's crate (#1088): its manifest, lockfile and toolchain pin.
const SOURCE_NAMES = /(^|\/)(Cargo\.toml|Cargo\.lock|rust-toolchain\.toml)$/
const QJS = "src/core/scripting/quickjs/"
const QJS_PROGRAMS = new Set(["api-test.c", "ctest.c", "fuzz.c", "qjs.c", "qjsc.c", "run-test262.c", "unicode_gen.c"])

export const hostPlatform = () => (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform)

function skipped(rel, platform) {
    if (rel.startsWith("src/tools/")) return true
    if (platform === "windows" && rel.startsWith("src/platform/apple/")) return true
    if (platform === "macos" && rel.startsWith("src/platform/windows/")) return true
    if (rel.startsWith(QJS)) {
        const sub = rel.slice(QJS.length)
        if (QJS_PROGRAMS.has(sub) || /^(examples|gen|tests|docs)\//.test(sub)) return true
    }
    return false
}

function walk(root, dir, out) {
    const abs = join(root, dir)
    if (!existsSync(abs)) return
    for (const e of readdirSync(abs, { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(root, rel, out)
        else if (e.isFile()) out.push(rel)
    }
}

// What is hashed: what builds the binary. CMakeLists.txt, and under src/ the
// C, C++, Objective-C++ and resource sources and headers, minus the other
// platform's folder, src/tools/ (bundlec, its own executable) and QuickJS's
// own programs, tests and docs, which no target builds; also the Rust
// spreadsheet engine's sources and its Cargo.toml, Cargo.lock and
// rust-toolchain.toml (#1088; cargo builds into build/, not src/). On macOS also
// shaders/metal/ (the metallib ships beside the binary), on Windows the icon
// Magerie.rc embeds. Line endings are normalised, so a CRLF checkout and an
// LF one of the same commit agree.

/** The files the stamp covers, repo-relative with forward slashes, sorted. */
export function stampInputs(root = ROOT, platform = hostPlatform()) {
    const src = []
    walk(root, "src", src)
    const files = ["CMakeLists.txt", ...src.filter(f => (SOURCE_EXT.test(f) || SOURCE_NAMES.test(f)) && !skipped(f, platform))]
    if (platform === "macos") {
        const metal = []
        walk(root, "shaders/metal", metal)
        files.push(...metal.filter(f => f.endsWith(".metal")))
    }
    if (platform === "windows") files.push("assets/windows/Magerie.ico")
    return files.filter(f => existsSync(join(root, f))).sort()
}

const CR = 0x0d
const LF = 0x0a
function normalised(buf) {
    if (buf.indexOf(CR) < 0) return buf
    const out = Buffer.allocUnsafe(buf.length)
    let n = 0
    for (let i = 0; i < buf.length; i++) {
        if (buf[i] === CR && buf[i + 1] === LF) continue
        out[n++] = buf[i]
    }
    return out.subarray(0, n)
}

export function sourceStamp(root = ROOT, platform = hostPlatform()) {
    const h = createHash("sha256")
    for (const rel of stampInputs(root, platform)) {
        const buf = readFileSync(join(root, rel))
        h.update(rel)
        h.update("\0")
        h.update(rel.endsWith(".ico") ? buf : normalised(buf))
        h.update("\0")
    }
    return h.digest("hex").slice(0, STAMP_LEN)
}

/** The stamp compiled into a binary, or null when it has none. */
export function binaryStamp(binaryPath) {
    const buf = readFileSync(binaryPath)
    const at = buf.indexOf(MARKER, 0, "latin1")
    if (at < 0) return null
    const s = buf.toString("latin1", at + MARKER.length, at + MARKER.length + STAMP_LEN)
    return /^[0-9a-f]+$/.test(s) && s.length === STAMP_LEN ? s : null
}

/** null when the binary matches the tree, else the one line that says why not and the fix. */
export function checkBinary(binaryPath, how, root = ROOT, platform = hostPlatform()) {
    const built = binaryStamp(binaryPath)
    if (built === null) return `${how} would test a binary that predates the source stamp: run without ${how} once so it rebuilds.`
    const tree = sourceStamp(root, platform)
    if (built !== tree) return `${how} would test a binary built from other native sources than src/ holds now (binary ${built}, tree ${tree}): run without ${how} so it rebuilds.`
    return null
}

export function headerText(stamp) {
    return [
        "// GENERATED by scripts/source-stamp.mjs at build time: do not edit.",
        "// The content hash of the native sources this binary was built from",
        "// (#922 M18); SourceStamp.cpp is its one includer.",
        "#pragma once",
        `#define MAGERIE_SOURCE_STAMP "${stamp}"`,
        "",
    ].join("\n")
}

function writeHeader(out, platform) {
    const text = headerText(sourceStamp(ROOT, platform))
    if (existsSync(out) && readFileSync(out, "utf8") === text) return
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, text)
}

function selfCheck() {
    const dir = mkdtempSync(join(tmpdir(), "source-stamp-"))
    const misses = []
    const put = (rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text) }
    const binary = join(dir, "Magerie.exe")
    const plantBinary = (stamp) => writeFileSync(binary, Buffer.concat([Buffer.alloc(64, 7), Buffer.from(stamp === null ? "no stamp here" : `${MARKER}${stamp}`, "latin1"), Buffer.alloc(64, 0)]))
    try {
        put("CMakeLists.txt", "project(Magerie)\n")
        put("src/core/app/App.cpp", "int main() { return 0; }\n")
        put("src/core/app/App.h", "#pragma once\n")
        put("src/core/app/README.md", "# app\n")
        put("src/platform/windows/WinMain.cpp", "// windows\n")
        put("src/platform/apple/macos/main.mm", "// mac\n")
        put(`${QJS}qjs.c`, "// a QuickJS program no target builds\n")
        put(`${QJS}quickjs.c`, "// built\n")
        put("docs/notes.md", "notes\n")
        put("js/tests/a.test.tsx", "test\n")
        const platform = "windows"
        const before = sourceStamp(dir, platform)

        plantBinary(before)
        if (checkBinary(binary, "--no-build", dir, platform) !== null) misses.push("a binary with the tree's stamp was refused")
        plantBinary(before.replace(/^./, c => (c === "0" ? "1" : "0")))
        if (checkBinary(binary, "--no-build", dir, platform) === null) misses.push("a binary with another stamp was accepted")
        plantBinary(null)
        if (checkBinary(binary, "--no-build", dir, platform) === null) misses.push("an unstamped binary was accepted")

        const unchanged = (what, edit) => {
            edit()
            if (sourceStamp(dir, platform) !== before) misses.push(`${what} changed the stamp`)
        }
        unchanged("a README edit under src/", () => put("src/core/app/README.md", "# app, edited\n"))
        unchanged("a doc edit", () => put("docs/notes.md", "edited\n"))
        unchanged("a test edit", () => put("js/tests/a.test.tsx", "edited\n"))
        unchanged("the other platform's file", () => put("src/platform/apple/macos/main.mm", "// mac, edited\n"))
        unchanged("a QuickJS program no target builds", () => put(`${QJS}qjs.c`, "// edited\n"))
        unchanged("CRLF line endings", () => put("src/core/app/App.cpp", "int main() { return 0; }\r\n"))

        const changed = (what, edit, undo) => {
            edit()
            if (sourceStamp(dir, platform) === before) misses.push(`${what} left the stamp as it was`)
            undo()
        }
        changed("a dirty edit to a built .cpp", () => put("src/core/app/App.cpp", "int main() { return 1; }\n"), () => put("src/core/app/App.cpp", "int main() { return 0; }\n"))
        changed("a header edit", () => put("src/core/app/App.h", "#pragma once\n#define X 1\n"), () => put("src/core/app/App.h", "#pragma once\n"))
        changed("a new untracked source", () => put("src/core/app/New.cpp", "// new\n"), () => rmSync(join(dir, "src/core/app/New.cpp")))
        changed("a CMakeLists.txt edit", () => put("CMakeLists.txt", "project(Magerie2)\n"), () => put("CMakeLists.txt", "project(Magerie)\n"))
        changed("this platform's file", () => put("src/platform/windows/WinMain.cpp", "// windows, edited\n"), () => put("src/platform/windows/WinMain.cpp", "// windows\n"))
        plantBinary(before)
        changed("a refused dirty edit", () => {
            put("src/core/app/App.cpp", "int main() { return 2; }\n")
            if (checkBinary(binary, "--no-build", dir, platform) === null) misses.push("--no-build accepted the binary after a dirty edit")
        }, () => put("src/core/app/App.cpp", "int main() { return 0; }\n"))
        if (sourceStamp(dir, platform) !== before) misses.push("undoing the edits did not bring the stamp back")

        // The real tree: every source CMakeLists.txt names for this platform is hashed.
        const cmake = readText(join(ROOT, "CMakeLists.txt"))
        const listed = new Set(cmake.match(/src\/[\w./-]+\.(?:c|cpp|mm|m)\b/g) ?? [])
        const hashed = new Set(stampInputs(ROOT, hostPlatform()))
        const other = hostPlatform() === "windows" ? "src/platform/apple/" : "src/platform/windows/"
        for (const f of listed) {
            if (f.startsWith(other) || f.startsWith("src/tools/") || !existsSync(join(ROOT, f))) continue
            if (!hashed.has(f)) misses.push(`${f} is built (CMakeLists.txt names it) but not hashed`)
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
    if (misses.length) {
        console.error(`source-stamp self-check FAILED:\n  ${misses.join("\n  ")}`)
        process.exit(1)
    }
    console.log("source-stamp self-check passed")
}

function opt(name) {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : undefined
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    const platform = opt("--platform") ?? hostPlatform()
    if (process.argv.includes("--self-check")) {
        selfCheck()
    } else if (opt("--header")) {
        writeHeader(resolve(opt("--header")), platform)
    } else if (opt("--check")) {
        const why = checkBinary(resolve(opt("--check")), opt("--how") ?? "--no-build", ROOT, platform)
        if (why) {
            console.error(why)
            process.exit(1)
        }
    } else {
        console.log(sourceStamp(ROOT, platform))
    }
}
