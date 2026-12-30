#!/usr/bin/env node
// Check the finished bundle, including every slice of helpers and dlopen'd
// libraries. A newer SDK must not silently raise the minimum (#1527). Sparkle
// supports older systems than the app: lower is fine for all but the app.
import { execFileSync } from "node:child_process"
import { closeSync, openSync, readSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"

const contents = join(process.argv[2] ?? "build/Magerie.app", "Contents")
const run = (tool, ...args) => execFileSync(tool, args, { encoding: "utf8" }).trim()
const plist = (key) => run("plutil", "-extract", key, "raw", join(contents, "Info.plist"))
const minimum = plist("LSMinimumSystemVersion")
const main = join("MacOS", plist("CFBundleExecutable"))

// Match thin and universal Mach-O headers in either byte order. Neither a
// filename extension nor an executable bit is required for a library.
const magic = new Set(["feedface", "cefaedfe", "feedfacf", "cffaedfe",
    "cafebabe", "bebafeca", "cafebabf", "bfbafeca"])
function isMachO(path) {
    const fd = openSync(path, "r")
    try {
        const header = Buffer.alloc(4)
        return readSync(fd, header) === 4 && magic.has(header.toString("hex"))
    } finally {
        closeSync(fd)
    }
}

// 1 when a is the newer version, -1 when b is, 0 when equal ("15" is "15.0").
function compare(a, b) {
    const [x, y] = [a, b].map(v => v.split(".").map(Number))
    for (let i = 0; i < 3; i++) {
        const d = (x[i] ?? 0) - (y[i] ?? 0)
        if (d) return Math.sign(d)
    }
    return 0
}

let foundMain = false
for (const entry of readdirSync(contents, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    if (!isMachO(path)) continue
    const name = relative(contents, path)
    if (name === main) foundMain = true
    for (const arch of run("lipo", "-archs", path).split(/\s+/)) {
        const build = run("xcrun", "vtool", "-arch", arch, "-show-build", path)
        // LC_BUILD_VERSION says minos, the older LC_VERSION_MIN_MACOSX version.
        const minos = build.match(/^\s*minos\s+([\d.]+)/m)?.[1]
            ?? build.match(/LC_VERSION_MIN_MACOSX[^]*?^\s*version\s+([\d.]+)/m)?.[1]
        const wrong = !minos || compare(minos, minimum) > 0 || (name === main && compare(minos, minimum) !== 0)
        console.log(`${wrong ? "WRONG " : ""}${name} (${arch}): minos ${minos ?? "missing"}, Info.plist LSMinimumSystemVersion ${minimum}`)
        if (wrong) process.exitCode = 1
    }
}
if (!foundMain) throw new Error(`Missing Mach-O executable: ${main}`)
