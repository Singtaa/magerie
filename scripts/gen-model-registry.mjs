#!/usr/bin/env node
// Generate the on-device model addon registry (registry.json) for #343 / #361.
//
// Walks each *downloadable* .mlpackage, hashes every inner file, and emits a
// schema-1 manifest plus a staged publish tree mirroring the R2 layout:
//
//   <stageDir>/registry.json
//   <stageDir>/<addonId>/<version>/<pkg>.mlpackage/<inner files...>
//
// Upload <stageDir>/ to  R2:<bucket>/models/  (see scripts/publish-models.sh).
// The registry is then served at  <baseUrl>/models/registry.json  and each file
// at  <baseUrl>/models/<addonId>/<version>/<pkg>.mlpackage/<inner...> , which is
// exactly the URL this script bakes into each AddonFile.
//
// The bundled-vs-download split is declared ONCE in scripts/models.config.json
// (the single source of truth shared with CMakeLists.txt, #364 lean-core). This
// script publishes every model marked delivery:"download"; CMake bundles the
// delivery:"bundled" ones (zero-bundle end state #473: all three download).
//
// Per-platform builds: each model's `pkg` (.mlpackage directory) becomes the
// {platform:"mac", runtime:"coreml"} build; its `onnx` (single .onnx file,
// produced by scripts/export-onnx-models.py) becomes the {platform:"windows",
// runtime:"onnx"} build (#355). A declared artifact that is missing on disk
// fails the run - publishing a registry with silently-dropped builds is worse
// than failing here.
//
// An addon for a part of the app (`feature`, no `op`) has Windows files alone:
// `windowsFiles`, each by its SHA-256, in <modelsDir>/<id>/.
//
// The emitted shape MUST satisfy js/src/addons/manifest.ts `parseAddonManifest`.
// selfValidate() below mirrors that validator so a bad run fails loudly here
// rather than 404/parse-failing in the app. Keep the two in sync; the contract
// is pinned by js/tests/addon-registry-contract.test.tsx.

import { createHash } from "node:crypto"
import {
    readFileSync,
    writeFileSync,
    readdirSync,
    statSync,
    mkdirSync,
    copyFileSync,
    rmSync,
} from "node:fs"
import { join, relative, dirname } from "node:path"
import { fileURLToPath } from "node:url"

// The unsigned schema-1 shape js/src/addons/manifest.ts parses.
const MANIFEST_SCHEMA = 1

// Models config lives next to this script so the source of truth resolves
// regardless of the caller's cwd.
const MODELS_CONFIG = join(dirname(fileURLToPath(import.meta.url)), "models.config.json")

// The models published via download = delivery:"download" in models.config.json.
function loadPublished() {
    let cfg
    try {
        cfg = JSON.parse(readFileSync(MODELS_CONFIG, "utf8"))
    } catch (e) {
        throw new Error(`could not read ${MODELS_CONFIG}: ${e.message}`)
    }
    if (!Array.isArray(cfg.models)) throw new Error(`${MODELS_CONFIG}: missing "models" array`)
    return cfg.models.filter(m => m.delivery === "download")
}

const VALID_OPS = new Set(["background-removal", "upscale", "selection", "inpaint"])
const VALID_FEATURES = new Set(["voice-notes"])

function parseArgs(argv) {
    const a = {
        modelsDir: "assets/models",
        baseUrl: "https://dl.magerie.com",
        stageDir: "build/model-registry",
        publishedAt: new Date().toISOString(),
    }
    for (let i = 2; i < argv.length; i++) {
        const next = argv[i + 1]
        switch (argv[i]) {
            case "--models-dir": a.modelsDir = next; i++; break
            case "--base-url": a.baseUrl = String(next).replace(/\/+$/, ""); i++; break
            case "--stage-dir": a.stageDir = next; i++; break
            case "--published-at": a.publishedAt = next; i++; break
            case "-h": case "--help":
                console.log("Usage: gen-model-registry.mjs [--models-dir d] [--base-url u] [--stage-dir d] [--published-at iso]")
                process.exit(0)
                break
            default: throw new Error(`unknown arg: ${argv[i]}`)
        }
    }
    return a
}

// All file paths under root, recursive, sorted for deterministic output.
function walkFiles(root) {
    const out = []
    const rec = dir => {
        for (const name of readdirSync(dir).sort()) {
            const p = join(dir, name)
            const st = statSync(p)
            if (st.isDirectory()) rec(p)
            else if (st.isFile()) out.push(p)
        }
    }
    rec(root)
    return out
}

function sha256(path) {
    return createHash("sha256").update(readFileSync(path)).digest("hex")
}

// Stage one file into the publish tree and return its AddonFile entry.
// `rel` is the path within the addon install dir, forward slashes so the
// manifest is platform-neutral (the manager places each file at
// join(installDir, path)).
function stageFile(abs, rel, model, opts) {
    const bytes = statSync(abs).size
    const entry = {
        path: rel,
        url: `${opts.baseUrl}/models/${model.id}/${model.version}/${rel}`,
        sha256: sha256(abs),
        bytes,
    }
    const dest = join(opts.stageDir, model.id, model.version, rel)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(abs, dest)
    return entry
}

// The mac build: a .mlpackage DIRECTORY fanned out into N inner files whose
// rel paths reconstruct the package under the install dir.
function buildMac(model, opts) {
    const pkgRoot = join(opts.modelsDir, model.pkg)
    let st
    try {
        st = statSync(pkgRoot)
    } catch {
        throw new Error(`model package not found: ${pkgRoot} (run from repo root, or pass --models-dir)`)
    }
    if (!st.isDirectory()) throw new Error(`${pkgRoot} is not a directory (.mlpackage expected)`)

    const files = walkFiles(pkgRoot).map(abs =>
        stageFile(abs, `${model.pkg}/${relative(pkgRoot, abs).split(/[\\/]/).join("/")}`, model, opts))
    if (files.length === 0) throw new Error(`${pkgRoot} has no files`)
    const totalBytes = files.reduce((s, f) => s + f.bytes, 0)
    return { platform: "mac", runtime: "coreml", files, totalBytes }
}

// The windows build (#355): a single self-contained .onnx file (produced by
// scripts/export-onnx-models.py; external-data sidecars are NOT supported —
// re-export single-file if ORT ever emits one).
function buildWindows(model, opts) {
    const onnxPath = join(opts.modelsDir, model.onnx)
    let st
    try {
        st = statSync(onnxPath)
    } catch {
        throw new Error(`onnx artifact not found: ${onnxPath} (run scripts/export-onnx-models.py, or pass --models-dir)`)
    }
    if (!st.isFile()) throw new Error(`${onnxPath} is not a file (single .onnx expected)`)

    const files = [stageFile(onnxPath, model.onnx, model, opts)]
    return { platform: "windows", runtime: "onnx", files, totalBytes: files[0].bytes }
}

// A feature addon's windows build: the files the app opens by name, each the
// very bytes the config pins.
function buildFeatureFiles(model, opts) {
    const files = Object.entries(model.windowsFiles ?? {}).map(([name, want]) => {
        const abs = join(opts.modelsDir, model.id, name)
        let file
        try {
            file = stageFile(abs, name, model, opts)
        } catch {
            throw new Error(`${model.id}: file not found: ${abs} (get it from ${model.source}/${name})`)
        }
        if (file.sha256 !== want) throw new Error(`${model.id}: ${abs} is another file: sha256 ${file.sha256}, not ${want}`)
        return file
    })
    if (files.length === 0) throw new Error(`${model.id}: no windowsFiles`)
    return { platform: "windows", runtime: "onnx", files, totalBytes: files.reduce((s, f) => s + f.bytes, 0) }
}

function buildFeatureDescriptor(model, opts) {
    return {
        id: model.id,
        name: model.name,
        kind: "feature",
        feature: model.feature,
        platforms: model.platforms,
        version: model.version,
        license: model.license,
        description: model.description,
        builds: [buildFeatureFiles(model, opts)],
    }
}

// Build one AddonDescriptor (all declared platform builds) and stage its
// files into the publish tree.
function buildDescriptor(model, opts) {
    if (model.feature) return buildFeatureDescriptor(model, opts)
    const builds = [buildMac(model, opts)]
    if (model.onnx) builds.push(buildWindows(model, opts))

    return {
        id: model.id,
        name: model.name,
        kind: "model",
        op: model.op,
        version: model.version,
        license: model.license,
        description: model.description,
        builds,
    }
}

// Mirror of js/src/addons/manifest.ts validation. Fail loudly at gen time.
function selfValidate(manifest) {
    const fail = m => { throw new Error(`registry self-validation failed: ${m}`) }
    if (manifest.schema !== MANIFEST_SCHEMA) fail(`schema ${manifest.schema} != ${MANIFEST_SCHEMA}`)
    if (!Array.isArray(manifest.addons) || manifest.addons.length === 0) fail("no addons")
    const ids = new Set()
    for (const d of manifest.addons) {
        if (!d.id) fail("missing id")
        if (ids.has(d.id)) fail(`duplicate id "${d.id}"`)
        ids.add(d.id)
        if (!d.name) fail(`${d.id}: missing name`)
        if (d.kind === "feature") {
            if (!VALID_FEATURES.has(d.feature)) fail(`${d.id}: unknown feature "${d.feature}"`)
            if (!Array.isArray(d.platforms) || d.platforms.length === 0) fail(`${d.id}: no platforms`)
        } else {
            if (d.kind !== "model") fail(`${d.id}: bad kind`)
            if (!VALID_OPS.has(d.op)) fail(`${d.id}: bad op "${d.op}"`)
        }
        if (!d.version) fail(`${d.id}: missing version`)
        if (!d.license) fail(`${d.id}: missing license`)
        if (!Array.isArray(d.builds) || d.builds.length === 0) fail(`${d.id}: no builds`)
        for (const b of d.builds) {
            if (!Array.isArray(b.files) || b.files.length === 0) fail(`${d.id}: build has no files`)
            let sum = 0
            for (const f of b.files) {
                if (!f.path) fail(`${d.id}: file missing path`)
                if (!f.url) fail(`${d.id}: ${f.path} missing url`)
                if (typeof f.sha256 !== "string" || f.sha256.length !== 64) fail(`${d.id}: ${f.path} bad sha256`)
                if (typeof f.bytes !== "number" || f.bytes <= 0) fail(`${d.id}: ${f.path} bad bytes`)
                sum += f.bytes
            }
            if (b.totalBytes !== sum) fail(`${d.id}: totalBytes ${b.totalBytes} != sum ${sum}`)
        }
    }
}

function main() {
    const opts = parseArgs(process.argv)
    rmSync(opts.stageDir, { recursive: true, force: true })
    mkdirSync(opts.stageDir, { recursive: true })

    const published = loadPublished()
    if (published.length === 0) throw new Error("no models marked delivery:\"download\" in models.config.json")
    const addons = published.map(m => buildDescriptor(m, opts))
    const manifest = { schema: MANIFEST_SCHEMA, publishedAt: opts.publishedAt, addons }
    selfValidate(manifest)

    const outPath = join(opts.stageDir, "registry.json")
    writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n")

    console.log(`✓ Wrote ${outPath}`)
    for (const d of addons) {
        for (const b of d.builds) {
            const mb = (b.totalBytes / (1024 * 1024)).toFixed(1)
            console.log(`  ${d.id} v${d.version}  ${b.platform}/${b.runtime}  (${d.op ?? d.feature}, ${b.files.length} files, ${mb} MB)`)
        }
    }
    console.log(`  Staged publish tree: ${opts.stageDir}/  ->  upload to R2:<bucket>/models/`)
}

main()
