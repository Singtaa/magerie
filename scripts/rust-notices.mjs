#!/usr/bin/env node
// rust-notices.mjs: the licence notices for the Rust crates the spreadsheet
// engine links (#1088), third-party/licenses/ironcalc/rust-crates.txt.
//
// Every package in src/core/sheet/engine/Cargo.lock except the engine itself,
// for every target (a superset of what one platform links), each distinct
// licence text once with the crates that use it, then the Rust standard
// library. Licence texts come from each crate's own files in cargo's registry
// (run a build or `cargo fetch --locked` in the engine folder first). IronCalc
// publishes its crate without them, so its texts are the repository's at the
// locked tag, kept beside the notices (LICENSE-MIT, LICENSE-Apache-2.0); any
// other crate that ships none gets the standard text of its licence from the
// pinned toolchain's share/doc/rust/licenses/. The standard library's section
// is Rust's COPYRIGHT, LICENSE-MIT and LICENSE-APACHE at the pinned version,
// kept there too (rust-std-*).
//
//   node scripts/rust-notices.mjs --write   regenerate the file (needs the registry)
//   node scripts/rust-notices.mjs --check   exit 1 when the file's crate list is not Cargo.lock's
//
// check-third-party.mjs runs the check through lockedCratesMissing().

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { realpathSync } from "node:fs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const ENGINE = path.join(ROOT, "src/core/sheet/engine")
export const NOTICES = "third-party/licenses/ironcalc/rust-crates.txt"
const RULE = "-".repeat(80)
const KEPT = path.join(ROOT, "third-party/licenses/ironcalc")
// Crates published without their licence files: the repository's texts.
const KEPT_TEXTS = { ironcalc_base: ["LICENSE-MIT", "LICENSE-Apache-2.0"] }

/** The locked packages, "name version", minus the engine crate, sorted. */
export function lockedCrates(root = ROOT) {
    const lock = fs.readFileSync(path.join(root, "src/core/sheet/engine/Cargo.lock"), "utf8").replace(/\r\n/g, "\n")
    const out = []
    for (const block of lock.split("[[package]]").slice(1)) {
        const name = /^name = "([^"]+)"/m.exec(block)?.[1]
        const version = /^version = "([^"]+)"/m.exec(block)?.[1]
        if (name && version && name !== "magerie_sheet") out.push(`${name} ${version}`)
    }
    return [...new Set(out)].sort()
}

/** The locked crates the notices file does not list (empty when it matches). */
export function lockedCratesMissing(root = ROOT) {
    const file = path.join(root, NOTICES)
    const listed = new Set(fs.existsSync(file)
        ? fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n").filter(l => l.startsWith("    ")).map(l => l.trim())
        : [])
    return lockedCrates(root).filter(c => !listed.has(c))
}

function toolchainChannel() {
    const toml = fs.readFileSync(path.join(ENGINE, "rust-toolchain.toml"), "utf8")
    return /channel = "([^"]+)"/.exec(toml)[1]
}

function crateDir(name, version) {
    const src = path.join(os.homedir(), ".cargo/registry/src")
    for (const reg of fs.existsSync(src) ? fs.readdirSync(src) : []) {
        const dir = path.join(src, reg, `${name}-${version}`)
        if (fs.existsSync(dir)) return dir
    }
    return null
}

function crateLicense(dir) {
    const toml = fs.readFileSync(path.join(dir, "Cargo.toml"), "utf8")
    return /^license\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? "unstated"
}

const LICENSE_FILE = /^(licen[cs]e|copying|copyright|notice)([-._].*)?$/i

function standardText(id, docDir) {
    const f = path.join(docDir, `${id}.txt`)
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null
}

function write() {
    const channel = toolchainChannel()
    const toolchains = path.join(os.homedir(), ".rustup/toolchains")
    const tc = fs.readdirSync(toolchains).find(t => t.startsWith(`${channel}-`))
    if (!tc) throw new Error(`toolchain ${channel} is not installed: run a build (or rustup show) in src/core/sheet/engine`)
    const docDir = path.join(toolchains, tc, "share/doc/rust/licenses")
    const byText = new Map()   // licence text -> { title, users }
    const missing = []
    for (const crate of lockedCrates()) {
        const [name, version] = crate.split(" ")
        const dir = crateDir(name, version)
        if (!dir) { missing.push(crate); continue }
        const license = crateLicense(dir)
        let texts = KEPT_TEXTS[name] ? KEPT_TEXTS[name].map(k => fs.readFileSync(path.join(KEPT, k), "utf8")) : fs.readdirSync(dir).filter(f => LICENSE_FILE.test(f) && fs.statSync(path.join(dir, f)).isFile())
            .sort().map(f => fs.readFileSync(path.join(dir, f), "utf8"))
        if (!texts.length) {
            // No file in the crate: the standard text of each licence its expression names.
            texts = license.split(/\s+(?:OR|AND|WITH)\s+|[()/]/).map(s => s.trim()).filter(Boolean)
                .map(id => standardText(id, docDir)).filter(Boolean)
        }
        if (!texts.length) throw new Error(`${crate}: no licence file and no standard text for "${license}"`)
        for (const text of texts) {
            const key = text.replace(/\r\n/g, "\n").trim()
            const e = byText.get(key) ?? { title: license, users: [] }
            e.users.push(crate)
            byText.set(key, e)
        }
    }
    if (missing.length) throw new Error(`not in cargo's registry (run cargo fetch --locked in src/core/sheet/engine): ${missing.join(", ")}`)
    const sections = [...byText.entries()].sort((a, b) => a[1].users[0].localeCompare(b[1].users[0]))
    const std = ["rust-std-COPYRIGHT", "rust-std-LICENSE-MIT", "rust-std-LICENSE-APACHE"]
        .map(k => fs.readFileSync(path.join(KEPT, k), "utf8").replace(/\r\n/g, "\n").trim()).join("\n\n")
    const out = [
        "Rust crates compiled into Magerie's spreadsheet engine (src/core/sheet/engine,",
        "the static library magerie_sheet): every package in its Cargo.lock, for every",
        "target. Generated by scripts/rust-notices.mjs from each crate's own licence",
        "files. Each licence text is given once, after the crates that use it. The last",
        `section is the Rust standard library, built with rustc ${channel}.`,
        "",
        ...sections.flatMap(([text, e]) => [RULE, `${e.title}`, "", "Used by:", ...e.users.map(u => `    ${u}`), "", text, ""]),
        RULE,
        "The Rust standard library (std, core, alloc and their dependencies)",
        "",
        "Used by:",
        `    magerie_sheet, built with rustc ${channel}`,
        "",
        std,
        "",
    ].join("\n")
    fs.mkdirSync(path.dirname(path.join(ROOT, NOTICES)), { recursive: true })
    fs.writeFileSync(path.join(ROOT, NOTICES), out)
    console.log(`rust-notices: ${lockedCrates().length} crates, ${sections.length} licence texts -> ${NOTICES}`)
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    if (process.argv.includes("--write")) write()
    else if (process.argv.includes("--check")) {
        const gone = lockedCratesMissing()
        if (gone.length) {
            console.error(`rust-notices: ${NOTICES} does not list ${gone.join(", ")}: run node scripts/rust-notices.mjs --write`)
            process.exit(1)
        }
    } else {
        console.error("usage: node scripts/rust-notices.mjs --write | --check")
        process.exit(2)
    }
}
