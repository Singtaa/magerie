#!/usr/bin/env node
// check-binding-decls.mjs — native binding surface vs TypeScript declarations.
//
// ~800 native entry points, registered by hand in src/core/scripting/bindings
// and typed by hand in js/src/magerie*.d.ts. A local `declare const magerie`
// shadow is how a binding stays undeclared: one file types it privately, the
// next caller can't see it, the shapes drift.
//
// Three checks:
//   1. every `runtime.NewFunction("name", ...)` in src/ appears as an
//      identifier somewhere in js/src/magerie*.d.ts (KNOWN_GAPS below, with a
//      reason each, is the only escape hatch)
//   2. no NEW file under js/src (outside examples/ and fixtures/, which are
//      dev-only) declares a local `declare const magerie`. The files that did
//      so before this gate existed are listed in LOCAL_SHADOWS as a ratchet:
//      a listed file that no longer shadows fails as stale, so the list only
//      shrinks. Migrate a shadow by moving its members into the matching
//      magerie-*.d.ts sibling (see the index comment in js/src/magerie.d.ts).
//   3. every declaration file under js/src typechecks. tsconfig's skipLibCheck
//      skips them all, so an import of a name its module never exports, or a
//      DOM type QuickJS has no lib for, quietly became `any` (#926:
//      magerie.mcp's request and response, TextDecoder.decode's input).
//
// Modes:
//   node scripts/check-binding-decls.mjs            report (always exit 0)
//   node scripts/check-binding-decls.mjs --check    gate: exit 1 on any hit

import { readdirSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const CHECK = process.argv.includes("--check")

// Native names that are intentionally not in any .d.ts. Reason required.
const KNOWN_GAPS = {
    // Standard timer globals: registered on the runtime (JSRuntime.cpp), not
    // under magerie.*, and typed in js/src/globals.d.ts.
    setTimeout: "globals.d.ts", clearTimeout: "globals.d.ts",
    setInterval: "globals.d.ts", clearInterval: "globals.d.ts",
    requestAnimationFrame: "globals.d.ts", cancelAnimationFrame: "globals.d.ts",
    // A global of the scratch runtime _heldCallbackReloadProbeForTests builds
    // (BindingStates.cpp, #828); the app's own JS never sees it.
    __called: "scratch-runtime probe global",
}

// Files that carried a local `declare const magerie` before the gate landed.
// Ratchet: delete the entry when you migrate the file to the shared .d.ts.
const LOCAL_SHADOWS = new Set([
    "js/src/addons/httpDownloader.ts",
    "js/src/addons/manager.ts",
    "js/src/addons/nativeDownloader.ts",
    "js/src/addons/quarantine.ts",
    "js/src/canvas2d/rasterize.ts",
    "js/src/components/Icon/registry.ts",
    "js/src/components/ImagePreview.tsx",
    "js/src/components/styled-text-edit/useTextEditModel.ts",
    "js/src/fs/native.ts",
    "js/src/keybindings/KeybindingsProvider.tsx",
    "js/src/library/blobExtraction.ts",
    "js/src/mal/MalProvider.tsx",
    "js/src/mcp/clientRegistration.ts",
    "js/src/mcp/pathPolicy.ts",
    "js/src/mcp/pipelineRefs.ts",
    "js/src/node-graph/OmniAssetsTab.tsx",
    "js/src/node-graph/Renderer2DNode.tsx",
    "js/src/node-graph/controls/ImageControl.tsx",
    "js/src/node-graph/controls/NodePreview.tsx",
    "js/src/nodes/addon/knownAddons.ts",
    "js/src/user-library/UserLibraryProvider.tsx",
    "js/src/user-library/loader.ts",
])

// Every path predicate below, and every LOCAL_SHADOWS key, is written with
// forward slashes. On Windows join() produces backslashes, so without this
// normalisation the vendor/ and examples|fixtures/ exclusions never fire and
// no ratchet key ever matches: the gate reported 42 "new" shadows and 28
// "stale" entries on a tree that is clean on Mac.
const posix = (p) => (sep === "/" ? p : p.split(sep).join("/"))

function walk(dir, out, filter) {
    // `filter` sees the forward-slash form; `out` keeps native paths to read.
    for (const entry of readdirSync(dir)) {
        const p = join(dir, entry)
        const st = statSync(p)
        if (st.isDirectory()) {
            if (entry === "node_modules" || entry === "dist") continue
            walk(p, out, filter)
        } else if (filter(posix(p))) out.push(p)
    }
    return out
}
const rel = (p) => posix(p.slice(ROOT.length + 1))

// 1. native names vs .d.ts identifiers
const nativeFiles = walk(join(ROOT, "src"), [], (p) => /\.(cpp|mm|h)$/.test(p) && !/\/vendor\//.test(p))
const nativeNames = new Map() // name -> first file
for (const f of nativeFiles) {
    const src = readText(f)
    for (const m of src.matchAll(/NewFunction\("([A-Za-z_][A-Za-z0-9_]*)"/g)) {
        if (!nativeNames.has(m[1])) nativeNames.set(m[1], rel(f))
    }
}
const dtsFiles = walk(join(ROOT, "js/src"), [], (p) => /magerie[^/]*\.d\.ts$/.test(p))
const declared = new Set()
for (const f of dtsFiles) {
    for (const m of readText(f).matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)) declared.add(m[0])
}
const undeclared = [...nativeNames].filter(([n]) => !declared.has(n) && !(n in KNOWN_GAPS))

// 2. local `declare const magerie` shadows
const tsFiles = walk(join(ROOT, "js/src"), [], (p) => /\.(ts|tsx)$/.test(p) && !/\.d\.ts$/.test(p) && !/\/(examples|fixtures)\//.test(p))
const shadowsNow = new Set()
for (const f of tsFiles) {
    if (/^declare const magerie\b/m.test(readText(f))) shadowsNow.add(rel(f))
}
const newShadows = [...shadowsNow].filter((f) => !LOCAL_SHADOWS.has(f)).sort()
const staleEntries = [...LOCAL_SHADOWS].filter((f) => !shadowsNow.has(f)).sort()

// 3. declaration files typecheck (skipLibCheck hides them)
const ts = createRequire(join(ROOT, "js/package.json"))("typescript")
const tsconfigPath = join(ROOT, "js/tsconfig.json")
const tsconfig = ts.parseJsonConfigFileContent(ts.readConfigFile(tsconfigPath, ts.sys.readFile).config, ts.sys, dirname(tsconfigPath))
const program = ts.createProgram(tsconfig.fileNames, { ...tsconfig.options, skipLibCheck: false, noEmit: true })
const declErrors = []
for (const sf of program.getSourceFiles()) {
    if (!sf.isDeclarationFile || !posix(relative(join(ROOT, "js/src"), sf.fileName)).match(/^[^.]/)) continue
    for (const d of program.getSemanticDiagnostics(sf)) {
        const { line } = sf.getLineAndCharacterOfPosition(d.start ?? 0)
        declErrors.push(`${rel(sf.fileName)}:${line + 1} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`)
    }
}

// Report
console.log(`check-binding-decls: ${nativeNames.size} native bindings, ${dtsFiles.length} declaration files, ${shadowsNow.size} local shadow file(s) (ratchet: ${LOCAL_SHADOWS.size})`)
let bad = 0
if (undeclared.length) {
    bad += undeclared.length
    console.log(`\n${undeclared.length} native binding(s) declared in no js/src/magerie*.d.ts:`)
    for (const [n, f] of undeclared) {
        console.log(`- "${n}" (registered in ${f})`)
        console.log(`    Fix: declare it in the matching magerie-*.d.ts sibling (index in js/src/magerie.d.ts), or add a KNOWN_GAPS entry with a reason.`)
    }
}
if (newShadows.length) {
    bad += newShadows.length
    console.log(`\n${newShadows.length} NEW local \`declare const magerie\` shadow(s):`)
    for (const f of newShadows) {
        console.log(`- ${f}`)
        console.log(`    Fix: delete the local declaration and add the members you need to the matching magerie-*.d.ts sibling, so every caller sees one shape.`)
    }
}
if (staleEntries.length) {
    bad += staleEntries.length
    console.log(`\n${staleEntries.length} stale LOCAL_SHADOWS entr(y/ies) (file no longer shadows; remove from scripts/check-binding-decls.mjs):`)
    for (const f of staleEntries) console.log(`- ${f}`)
}
if (declErrors.length) {
    bad += declErrors.length
    console.log(`\n${declErrors.length} error(s) in js/src declaration files (tsc skips them: skipLibCheck):`)
    for (const e of declErrors) console.log(`- ${e}`)
    console.log(`    Fix: import the name from the module that exports it, or declare the type here; an unresolved type is silently any.`)
}
if (!bad) console.log("  clean")
if (bad && CHECK) process.exit(1)
