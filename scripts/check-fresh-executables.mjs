#!/usr/bin/env node
// check-fresh-executables.mjs: no check or test links or copies node to a new path (#1291).
// On the Mac, one launch of node from a path syspolicyd has not seen (a hard link counts) cost it
// 2.7-3.5 GB, and two gates doing it pushed a full under the memory watchdog's floor. A check that
// needs a process at a path of its own launches a stand-in from scripts/stand-in.mjs instead.
//
// Scans every tracked .mjs/.js/.cjs/.ts/.tsx/.sh/.ps1 file for a link or copy whose source is
// node: process.execPath in JS, `command -v node` / `which node` / $NODE in shell, node.exe or
// `Get-Command node` in PowerShell. A source held in a variable first is not seen: name it in
// the call. --self-test plants each shape and a clean file, and must flag the shapes only.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const SELF = "scripts/check-fresh-executables.mjs"
const RULES = [
    { ext: /\.(mjs|js|cjs|ts|tsx)$/, re: /\b(?:linkSync|symlinkSync|copyFileSync|cpSync|link|symlink|copyFile|cp)\s*\(\s*process\.execPath\b/ },
    { ext: /\.sh$/, re: /(?:^|[\s;&|(])(?:cp|ln|ditto|install)\b[^\n#]*(?:\$\(\s*(?:command -v|which)\s+node\s*\)|\$\{?NODE\}?\b|\/bin\/node\b)/ },
    { ext: /\.ps1$/, re: /(?:Copy-Item|New-Item\b[^\n#]*-ItemType\s+(?:HardLink|SymbolicLink))[^\n#]*(?:node\.exe\b|Get-Command\s+node\b)/i },
]

/** Every line of `files` (repo-relative, under `root`) that links or copies node: "file:line: text". */
export function freshCopies(root, files) {
    const hits = []
    for (const rel of files) {
        const rules = RULES.filter(r => r.ext.test(rel))
        if (!rules.length || rel === SELF) continue
        let text
        try { text = fs.readFileSync(path.join(root, rel), "utf8") } catch { continue }
        text.split("\n").forEach((line, i) => {
            if (rules.some(r => r.re.test(line))) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`)
        })
    }
    return hits
}

function selfTest() {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "check-fresh-exe-")))
    const plants = {
        "a.mjs": "try { fs.linkSync(process.execPath, exe) } catch {}\n",
        "b.mjs": "fs.copyFileSync( process.execPath, to)\n",
        "c.ts": "await fsp.cp(process.execPath, dest)\n",
        "d.sh": "ln \"$(command -v node)\" \"$APP/Contents/MacOS/Magerie\"\n",
        "e.sh": "cp $NODE \"$tmp/x\"\n",
        "f.ps1": "Copy-Item (Get-Command node).Source $fake\n",
        "g.ps1": "New-Item -ItemType HardLink -Path $exe -Target \"$dir\\node.exe\"\n",
    }
    const clean = {
        "ok.mjs": "spawn(process.execPath, [script])\nfs.copyFileSync(bundle, dest)\nconst s = placeStandIn(exe)\n",
        "ok.sh": "cp -cR \"$APP\" \"$STAGED\"\nnode scripts/x.mjs\n",
        "ok.ps1": "Copy-Item \"$env:SystemRoot\\System32\\PING.EXE\" $fake\n& node scripts/x.mjs\n",
    }
    try {
        for (const [f, s] of Object.entries({ ...plants, ...clean })) fs.writeFileSync(path.join(dir, f), s)
        const hits = freshCopies(dir, [...Object.keys(plants), ...Object.keys(clean)]).map(h => h.split(":")[0])
        const missed = Object.keys(plants).filter(f => !hits.includes(f))
        const wrong = Object.keys(clean).filter(f => hits.includes(f))
        if (missed.length || wrong.length) {
            console.error(`check-fresh-executables self-test FAILED: missed ${missed.join(", ") || "none"}; flagged clean ${wrong.join(", ") || "none"}`)
            process.exit(1)
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
}

selfTest()
const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean)
const hits = freshCopies(ROOT, files)
if (hits.length) {
    for (const h of hits) console.error(`  FAIL ${h}`)
    console.error("A link or copy of node runs from a path syspolicyd has not seen, at 2.7-3.5 GB a launch on the Mac (#1291): launch a stand-in from scripts/stand-in.mjs instead")
    process.exit(1)
}
console.log("No check or test links or copies node to a new path")
