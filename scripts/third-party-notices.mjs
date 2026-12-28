#!/usr/bin/env node
// third-party-notices.mjs — the third-party notices file Magerie ships (#886).
//
// MIT, BSD and most of the other licences here require their notice to ship
// with the binaries, not only beside the source. This writes
// THIRD-PARTY-NOTICES.txt from third-party/manifest.json (every component,
// its licence files and which optional part of a build ships it) and the npm
// packages esbuild packs into bundle.js, each licence in full. CMake runs it
// with the optional parts its build includes and copies the result into
// Contents/Resources on the Mac and beside Magerie.exe on Windows.
//
//   node scripts/third-party-notices.mjs --out <file> [--with sparkle,velopack,onnxruntime,conpty]
//
// scripts/check-third-party.mjs checks the manifest against the tree;
// js/tests/third-party-notices.test.tsx reads the copy the built app carries.

import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readText } from "./read-text.mjs"

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")

/** The parts a build ships only when it includes them; a component with no
 *  `ships` is in every build. */
export const OPTIONAL_PARTS = ["sparkle", "velopack", "onnxruntime", "conpty", "webview2", "sherpa-onnx"]

export const NOTICES_FILE = "THIRD-PARTY-NOTICES.txt"

export function loadManifest(root = ROOT) {
    return JSON.parse(readText(path.join(root, "third-party", "manifest.json")))
}

/** The npm packages the app's bundle.js packs, as { name, dir }, sorted.
 *  Same entry and resolution as js/build.js's main bundle: those decide which
 *  packages go in, so a change there belongs here too. */
export async function bundledPackages(root = ROOT) {
    const jsDir = path.join(root, "js")
    const esbuild = createRequire(path.join(jsDir, "package.json"))("esbuild")
    const result = await esbuild.build({
        absWorkingDir: jsDir,
        entryPoints: ["src/index.tsx"],
        bundle: true,
        write: false,
        metafile: true,
        logLevel: "silent",
        format: "iife",
        target: "es2020",
        platform: "neutral",
        mainFields: ["module", "main"],
        alias: { "magerie-react": "./src/magerie-react.ts" },
        define: {
            "process.env.NODE_ENV": '"production"',
            "__DEV__": "false",
            "process.env.MAGERIE_API": '""',
            "process.env.MAGERIE_BAKE_PROFILE": '""',
            "__TEST_BUNDLE__": "false",
        },
    })
    const dirs = new Map()
    for (const input of Object.keys(result.metafile.inputs)) {
        const m = input.match(/^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//)
        if (m) dirs.set(m[2], path.join(jsDir, m[1]))
    }
    return [...dirs].map(([name, dir]) => ({ name, dir })).sort((a, b) => a.name.localeCompare(b.name))
}

const LICENSE_NAME = /^(licen[cs]e|copying)([.-][^/]*)?$/i

/** A bundled package's own licence files, sorted. */
export function packageLicenseFiles(dir) {
    return fs.readdirSync(dir).filter(f => LICENSE_NAME.test(f)).sort().map(f => path.join(dir, f))
}

/** What the notices say about one bundled package. The manifest's `npm`
 *  entry supplies the licence for a package that ships none. */
export function packageEntry(pkg, manifest, root = ROOT) {
    const meta = JSON.parse(fs.readFileSync(path.join(pkg.dir, "package.json"), "utf8"))
    const override = manifest.npm?.[pkg.name]
    const files = override ? override.licenseFiles.map(f => path.join(root, f)) : packageLicenseFiles(pkg.dir)
    const repo = typeof meta.repository === "string" ? meta.repository : meta.repository?.url
    const url = meta.homepage ?? (repo ? repo.replace(/^git\+/, "").replace(/\.git$/, "") : `https://www.npmjs.com/package/${pkg.name}`)
    return { title: `${pkg.name} ${meta.version}`, url, license: meta.license ?? "", files }
}

/** Licence text as it ships: no byte-order mark, LF line ends (a lone CR too), one final newline. */
function licenceText(file) {
    return readText(file).replace(/^﻿/, "").replace(/\r/g, "\n").replace(/\s+$/, "") + "\n"
}

export function componentsFor(manifest, withParts) {
    return manifest.components.filter(c => !c.ships || withParts.has(c.ships))
}

const RULE = "=".repeat(80)
const THIN = "-".repeat(80)

/** The notices for a build that includes `withParts`. */
export async function renderNotices({ root = ROOT, withParts = new Set() } = {}) {
    const manifest = loadManifest(root)
    const entries = componentsFor(manifest, withParts).map(c => ({
        title: c.version ? `${c.name} ${c.version}` : c.name,
        url: c.url,
        license: c.license,
        texts: c.publicDomain ? [`${c.publicDomain}\n`] : c.licenseFiles.map(f => licenceText(path.join(root, f))),
    }))
    for (const pkg of await bundledPackages(root)) {
        const entry = packageEntry(pkg, manifest, root)
        if (entry.files.length === 0) {
            throw new Error(`${pkg.name} is in bundle.js but ships no licence file: add it under "npm" in third-party/manifest.json with its licence text`)
        }
        entries.push({ ...entry, texts: entry.files.map(licenceText) })
    }
    const lines = [
        "Third-party software in Magerie",
        "",
        "Magerie includes the software below. Each part is under its own license,",
        "given in full after the list.",
        "",
        ...entries.map(e => `    ${e.title}`),
        "",
    ]
    for (const e of entries) {
        lines.push(RULE, e.title, e.url, `License: ${e.license}`, THIN, "", e.texts.join(`\n${THIN}\n\n`))
    }
    return lines.join("\n")
}

export function parseWith(value) {
    const parts = new Set((value ?? "").split(",").map(s => s.trim()).filter(Boolean))
    for (const p of parts) {
        if (!OPTIONAL_PARTS.includes(p)) throw new Error(`unknown part '${p}' (known: ${OPTIONAL_PARTS.join(", ")})`)
    }
    return parts
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
    // `--name value` or `--name=value` (CMake passes `--with=` for a build with no optional part).
    const arg = (name) => {
        const eq = process.argv.find(a => a.startsWith(`${name}=`))
        if (eq) return eq.slice(name.length + 1)
        const i = process.argv.indexOf(name)
        return i > 0 ? process.argv[i + 1] : undefined
    }
    const out = arg("--out")
    if (!out) {
        console.error("usage: node scripts/third-party-notices.mjs --out <file> [--with sparkle,velopack,onnxruntime,conpty]")
        process.exit(2)
    }
    try {
        const text = await renderNotices({ withParts: parseWith(arg("--with")) })
        fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
        fs.writeFileSync(out, text)
    } catch (e) {
        console.error(`third-party-notices: ${e.message}`)
        process.exit(1)
    }
}
