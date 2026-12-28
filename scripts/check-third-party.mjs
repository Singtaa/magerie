#!/usr/bin/env node
// check-third-party.mjs — every third-party part Magerie ships has its
// licence in the notices (#886).
//
// scripts/third-party-notices.mjs builds THIRD-PARTY-NOTICES.txt from
// third-party/manifest.json and the npm packages bundle.js packs. This gate
// fails when that file would be missing something, or when the manifest no
// longer matches the tree:
//   - a component's licence file is missing or empty, or a public-domain one
//     says nothing; its tree or one of its files is gone; or its fetched
//     version moved (`pin` text no longer in its file: the licence text is
//     the old version's);
//   - a folder under src/ holds a LICENSE / COPYING / NOTICE file that no
//     component owns (a vendored tree nobody listed);
//   - a source file under src/ or js/src/ carries a third-party licence
//     header outside every component's tree and files (a vendored file
//     dropped into a Magerie folder);
//   - bundle.js packs an npm package with no licence file and no "npm"
//     entry in the manifest, or the manifest keeps an "npm" entry for a
//     package that is not packed or ships its own licence.
// A vendored file with no licence header and no licence file beside it
// (TweetNaCl is one) is invisible to every rule here: list it by hand.
//
//   node scripts/check-third-party.mjs --check

import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { ROOT, OPTIONAL_PARTS, loadManifest, bundledPackages, packageLicenseFiles } from "./third-party-notices.mjs"
import { readText } from "./read-text.mjs"
import { lockedCratesMissing, NOTICES as RUST_NOTICES } from "./rust-notices.mjs"

const errors = []
const fail = (msg) => errors.push(msg)
const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/")
const exists = (p) => fs.existsSync(path.join(ROOT, p))

const manifest = loadManifest()
const ids = new Set()
for (const c of manifest.components) {
    const where = `third-party/manifest.json: ${c.id ?? c.name ?? "a component"}`
    if (!c.id || !c.name || !c.license || !c.url) fail(`${where}: needs id, name, license and url`)
    if (ids.has(c.id)) fail(`${where}: the id is used twice`)
    ids.add(c.id)
    if (c.ships && !OPTIONAL_PARTS.includes(c.ships)) fail(`${where}: ships "${c.ships}", not one of ${OPTIONAL_PARTS.join(", ")}`)
    if (c.publicDomain) {
        if (c.licenseFiles) fail(`${where}: public domain and licence files both; keep one`)
        if (!c.publicDomain.trim()) fail(`${where}: the public-domain statement is empty`)
    } else if (!c.licenseFiles?.length) {
        fail(`${where}: no licenseFiles (add the upstream licence text; under third-party/licenses/ for a part fetched at build time)`)
    }
    for (const f of c.licenseFiles ?? []) {
        if (!exists(f)) fail(`${where}: licence file ${f} is missing (copy the upstream text for version ${c.version ?? "in use"})`)
        else if (!readText(path.join(ROOT, f)).trim()) fail(`${where}: licence file ${f} is empty`)
    }
    if (c.tree && !exists(c.tree)) fail(`${where}: its tree ${c.tree} is gone; drop the component or fix the path`)
    for (const f of c.files ?? []) if (!exists(f)) fail(`${where}: its file ${f} is gone; drop it or fix the path`)
    if (c.pin) {
        const pinned = exists(c.pin.file) ? readText(path.join(ROOT, c.pin.file)) : ""
        if (!pinned.includes(c.pin.text)) {
            fail(`${where}: ${c.pin.file} no longer has "${c.pin.text}". The fetched version moved: update version, pin and the licence text under third-party/licenses/ to the new version's`)
        }
    }
}

const inComponent = (file) => manifest.components.some(c =>
    (c.tree && (file === c.tree || file.startsWith(c.tree + "/"))) ||
    (c.files ?? []).includes(file) || (c.licenseFiles ?? []).includes(file))

// Untracked files too, so a tree vendored but not yet committed is caught.
const tracked = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "src", "js/src"], { cwd: ROOT, encoding: "utf8" })
    .split("\0").filter(f => f && exists(f))

const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)([.-][^/]*)?$/i
for (const file of tracked) {
    if (!file.startsWith("src/") || !LICENSE_FILE.test(path.posix.basename(file))) continue
    if (!inComponent(file)) fail(`${file}: a licence file no component owns. List its library in third-party/manifest.json (tree + licenseFiles)`)
}

const SOURCE = /\.(c|cc|cpp|cxx|h|hh|hpp|m|mm|metal|hlsl|inc|js|mjs|ts|tsx)$/
const HEADER = /Permission is hereby granted|Redistribution and use in source and binary forms|Licensed under the|SPDX-License-Identifier|disclaims copyright|(dedicated to|placed in|released into|is in) the public domain|GNU (Lesser |Library )?General Public License|Mozilla Public License|Permission to use, copy, modify/i
for (const file of tracked) {
    if (!SOURCE.test(file) || inComponent(file)) continue
    const fd = fs.openSync(path.join(ROOT, file), "r")
    const buf = Buffer.alloc(8192)
    const n = fs.readSync(fd, buf, 0, buf.length, 0)
    fs.closeSync(fd)
    const m = buf.toString("utf8", 0, n).match(HEADER)
    if (m) fail(`${file}: carries a third-party licence header ("${m[0]}") but no component lists it. Add it to third-party/manifest.json (files or tree) with its licence`)
}

const packages = await bundledPackages()
const packed = new Set(packages.map(p => p.name))
for (const pkg of packages) {
    const own = packageLicenseFiles(pkg.dir)
    const override = manifest.npm?.[pkg.name]
    if (!own.length && !override) {
        fail(`bundle.js packs ${pkg.name}, which ships no licence file: add it under "npm" in third-party/manifest.json with its licence text (${rel(pkg.dir)})`)
    }
    if (own.length && override) fail(`third-party/manifest.json: npm ${pkg.name} now ships its own licence (${rel(own[0])}); drop its "npm" entry`)
    for (const f of override?.licenseFiles ?? []) if (!exists(f)) fail(`third-party/manifest.json: npm ${pkg.name}: licence file ${f} is missing`)
}
for (const name of Object.keys(manifest.npm ?? {})) {
    if (!packed.has(name)) fail(`third-party/manifest.json: npm ${name} is no longer in bundle.js; drop its "npm" entry`)
}

// The spreadsheet engine's crates (#1088): every package Cargo.lock locks is in
// the generated notices, so a dependency change cannot ship without its licence.
const unlisted = lockedCratesMissing()
if (unlisted.length) fail(`${RUST_NOTICES} does not list ${unlisted.join(", ")} from src/core/sheet/engine/Cargo.lock: run node scripts/rust-notices.mjs --write`)

if (errors.length) {
    console.error(`check-third-party: ${errors.length} problem(s):`)
    for (const e of errors) console.error(`  ${e}`)
    process.exit(1)
}
console.log(`check-third-party: ${manifest.components.length} components and ${packages.length} bundled npm packages, every one with its licence`)
