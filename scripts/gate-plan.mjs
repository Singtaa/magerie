#!/usr/bin/env node
// gate-plan.mjs: the steps a merge-gate tree runs, from the paths it changes.
//
//   node scripts/gate-plan.mjs [<base> [<tree>]]     (default: origin/main HEAD)
//
// The gate's only job is keeping main working for run.sh / run.ps1 tries
// (docs/merge-gate.md "Gate rules (2026-10-18)").
// Only the stack's top tree is gated, and the Mac's set merges it (docs/
// merge-gate.md "Mac merge, Windows after"). This prints:
//   - per platform, whether the golden path runs: not when the tree changes
//     neither that platform's app nor the golden itself (scripts/
//     app-unchanged.mjs, which builds the JS app bundle twice to decide when
//     no build input says it first);
//   - the test files the tree adds or changes: the gate runs them 3x on the
//     Mac top (--repeat 3: one bundle, three fresh processes), not Windows;
//     the sender runs each once (docs/merge-gate.md "Test-less");
//   - whether `golden-path --crash` runs: only when a changed path is on
//     CRASH_PATHS below (plus one nightly run on main). --crash is 7.5 min a
//     run on the Mac and 8 on Windows, and it only sees code that a killed
//     session, an autosave, a timelapse recording or a save goes through;
//   - whether a `./test.sh --shader-validation` full runs on the Mac: when a
//     changed path is on SHADER_PATHS, a JS kernel or a GPU-comparing test;
//   - comment-only tree (.md, the hygiene baseline, code comment-only-diff
//     finds unchanged): build and full; no golden, --crash, shader (#926).
//
// It runs no app and no test.

import { execFileSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { goldenVerdicts } from "./app-unchanged.mjs"
import { commentOnlyVerdicts, isCFamily, isScript } from "./source-comments.mjs"

// Each entry: a path prefix and why a change there can break what --crash
// checks (scripts/golden-path.mjs, crashCheck: kills at a named point, then
// reopen, Restore, Save As and read the saved file).
export const CRASH_PATHS = [
    ["src/core/session/", "the autosave timer, the crash state and Restore: every --crash step kills a live session and restores it"],
    ["src/core/canvas/", "timelapse segments (CanvasRecorder) and the layer files a killed autosave or save must leave whole (steps A, B, C, E-G)"],
    ["src/core/storage/", "the blob store and the .mage archive: a manifest that names only committed bytes (B, T, H)"],
    ["src/core/fs/", "atomic writes, replace and publish, which every save and autosave goes through"],
    ["src/platform/apple/shared/AppleFileSystem", "the Mac side of src/core/fs"],
    ["src/platform/windows/WindowsFileSystem", "the Windows side of src/core/fs (held-file retries, MoveFileEx)"],
    ["src/platform/apple/shared/MagerieDocument", "NSDocument's File > Save and Save As (H, T)"],
    ["src/core/scripting/bindings/Session", "the session's binding surface (autosave, recovery, instance folders)"],
    ["src/core/scripting/bindings/BlobStore", "the blob store's binding surface"],
    ["src/core/scripting/bindings/FileSystem", "the fs binding surface the document writes use"],
    ["js/src/document/", "save, load and the archive's JS side (io.ts): what Restore and the saved file read back"],
    ["js/src/app/useSession", "when autosave runs and what it skips"],
    ["js/src/app/useDocument", "File > Save, Save As, Open and New"],
    ["js/src/app/paintPersistence.ts", "the layer bake an autosave or save writes"],
    ["js/src/app/recoveryArchive.ts", "the crash backup's archive: what every --crash Restore opens"],
    ["js/src/app/applyOpenedDocument.ts", "what a reopen and a Restore put back on the board"],
    ["js/src/magerie-session.d.ts", "the session binding's declared shape"],
    ["js/src/magerie-blobstore.d.ts", "the blob store binding's declared shape"],
    ["scripts/golden-path.mjs", "the --crash steps themselves"],
    ["scripts/golden-world.mjs", "the world --crash runs in"],
]

// A change here can make a kernel load or store past a buffer it was given:
// what only Metal's shader validation sees (#934). A short or missing bind is
// API validation's, which --metal-debug runs. The gate adds one
// `./test.sh --shader-validation` full on the Mac top tree (about 1.2x a
// full); the normal full beside it still holds the wall-time budgets that run
// skips.
export const SHADER_PATHS = [
    ["src/platform/apple/", "the Metal renderer: every kernel, its param structs and its binds"],
    ["src/core/renderer/", "IRenderer, the calls both renderers' kernels are reached through"],
    ["js/src/sl/", "the shader language: the MSL it emits and the params it packs"],
    ["js/src/nodes/shaderOutputFormat.ts", "the output format every JS kernel's target is made in"],
    ["shaders/", "the Metal shader sources the renderer builds"],
    ["src/core/canvas/", "the canvas: its brush stamps' dispatch and batching, and the GPU passes it runs"],
    ["src/platform/windows/D2DRenderer", "the Windows kernels: their Metal twins and the tests that compare the two"],
]

// A test that compares GPU output: it reads a texture back and checks the
// bytes, so how a kernel was compiled can change its answer. m174 added one
// (dab-batch-split, #1130's strict stamps) and touched no SHADER_PATHS prefix
// on the Mac; its first shader-validation full, in m176, was red on main
// (#1136). The rule: a stack touching shaders, GPU
// kernels or GPU-comparing tests gets the shader full. A test file or harness
// under js/tests counts when it calls one of the readbacks below.
const GPU_READBACK = /\b(?:readbackTexture(?:Float)?|readTexture|strokeBufferForTests)\(/

/** Why `path` with contents `text` is a test that compares GPU output, or null. */
export function gpuComparingTest(path, text) {
    if (!/^js\/tests\/.*\.(?:tsx?|m?js)$/.test(path)) return null
    return GPU_READBACK.test(text) ? "a test that compares GPU output (reads a texture back)" : null
}

// The JS kernels no prefix can name: they live beside their nodes all over
// js/src. A file counts when it calls defineFilterKernel (a kernel), calls
// .compileAndRunShader (a kernel's params and binds), or holds shader text
// without either: a template literal with a shader vector type, as the
// preludes and bodies kept in their own files do (_dither, _luma).
// Examples and declarations ship no kernel.
const SHADER_TEXT = /\b(?:float|half|int|uint)[234](?:x[234])?\b/
const TEMPLATE_LITERAL = /`(?:[^`\\]|\\[\s\S])*`/g

/** Why `path` with contents `text` is a JS kernel file, or null. */
export function kernelSource(path, text) {
    if (!/^js\/src\/.*\.(?:tsx?|m?js)$/.test(path) || path.endsWith(".d.ts") || path.startsWith("js/src/examples/")) return null
    if (/defineFilterKernel\(/.test(text)) return "defines a kernel (defineFilterKernel)"
    if (/\.compileAndRunShader\(/.test(text)) return "runs a kernel: its params and binds (compileAndRunShader)"
    if ((text.match(TEMPLATE_LITERAL) ?? []).some(t => SHADER_TEXT.test(t))) return "holds kernel text (a template literal with shader types)"
    return null
}

// Node code: a node's body, chrome or definition. A change here can break a
// suite that mounts every registered node type (node-body-audit,
// pill-context-click) while the node's own tests pass: m94's new Spreadsheet
// node read a hook that needs a KeybindingsProvider those two mount without,
// and only the gate's full found it. The sender's slot runs
// those suites once, beside the repeats.
export const NODE_PATHS = ["js/src/node-graph/", "js/src/nodes/", "js/src/components/nodes/", "js/src/node-types/"]

// A suite counts when it walks the node registry (calls getAll() on it), so a
// new suite of that kind joins the list with nothing to keep by hand.
export const EVERY_TYPE = /\b(?:nodeRegistry|registry|getNodeRegistry\(\))\.getAll\(\)/

/** The js/tests file stems at `tree` that walk every registered node type. */
export function everyTypeSuites(tree, cwd) {
    const run = args => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 26 })
    let hits = ""
    // git grep exits 1 when nothing matches.
    try { hits = run(["grep", "-l", "-F", ".getAll()", tree, "--", "js/tests"]) } catch (e) { if (e.status !== 1) throw e }
    return hits.split("\n").filter(Boolean)
        .map(h => h.slice(tree.length + 1))
        .filter(p => /^js\/tests\/[^/]+\.test\.tsx?$/.test(p) && EVERY_TYPE.test(run(["show", `${tree}:${p}`])))
        .map(p => p.replace(/^js\/tests\//, "").replace(/\.test\.tsx?$/, ""))
        .sort()
}

// Worker sub-projects with their own npm suite; run-gates runs one when the
// tree changes its folder (audit L12).
export const SUBPROJECTS = []

function git(...args) {
    return execFileSync("git", args, { encoding: "utf8" }).trim()
}

/** The machine whose build compiles a path: a src/platform/<os>/ file is
 *  built on that one only, so --crash on the other would rerun the base. */
export function machineFor(prefix) {
    if (prefix.startsWith("src/platform/windows/")) return "Windows"
    if (prefix.startsWith("src/platform/apple/")) return "the Mac"
    return "both machines"
}

/** The comment hygiene ratchet's baseline: a tree that only cuts comments
 *  must shrink it (check-comment-hygiene.mjs is exact), and the build + full
 *  of the reduced plan still runs that gate. This one path, no other JSON. */
export const HYGIENE_BASELINE = "scripts/comment-hygiene-baseline.json"

/** True when every changed path is a .md, HYGIENE_BASELINE, or a source file
 *  whose code is unchanged (comment-only-diff's verdict, against `base` at
 *  `tree`). */
export function commentOnly(base, tree, paths) {
    const sources = paths.filter(p => isScript(p) || isCFamily(p))
    const allowed = p => p.endsWith(".md") || p === HYGIENE_BASELINE || sources.includes(p)
    if (paths.length === 0 || !paths.every(allowed)) return false
    return commentOnlyVerdicts(base, tree, sources).every(v => v.verdict === "ok")
}

/** { crash: [{ prefix, why, paths, machine }], crashOn, shader: [{ prefix, why, paths }],
 *  tests: [file stem], suites: [sub-project], nodeCode: [path on NODE_PATHS] }. A README or other .md under a
 *  listed prefix changes no code, so it does not count. crashOn: "Windows",
 *  "the Mac", "both machines" or null. `read(path)`, when given, returns a
 *  changed file's text (at the tree, or at the merge base when deleted), and
 *  the JS kernel files and GPU-comparing tests among the paths join `shader`. */
export function planFor(paths, read) {
    const crash = []
    for (const [prefix, why] of CRASH_PATHS) {
        const hit = paths.filter(p => p.startsWith(prefix) && !p.endsWith(".md"))
        if (hit.length > 0) crash.push({ prefix, why, paths: hit, machine: machineFor(prefix) })
    }
    const shader = []
    for (const [prefix, why] of SHADER_PATHS) {
        const hit = paths.filter(p => p.startsWith(prefix) && !p.endsWith(".md"))
        if (hit.length > 0) shader.push({ prefix, why, paths: hit })
    }
    if (read) {
        const listed = new Set(shader.flatMap(s => s.paths))
        for (const p of paths) {
            const text = listed.has(p) ? null : read(p)
            const why = text === null ? null : (kernelSource(p, text) ?? gpuComparingTest(p, text))
            if (why) shader.push({ prefix: p, why, paths: [p] })
        }
    }
    const machines = new Set(crash.map(c => c.machine))
    const crashOn = machines.size === 0 ? null : machines.size === 1 ? [...machines][0] : "both machines"
    const tests = paths
        .filter(p => /^js\/tests\/[^/]+\.test\.tsx?$/.test(p))
        .map(p => p.replace(/^js\/tests\//, "").replace(/\.test\.tsx?$/, ""))
    const suites = SUBPROJECTS.filter(d => paths.some(p => p.startsWith(`${d}/`)))
    const nodeCode = paths.filter(p => NODE_PATHS.some(n => p.startsWith(n)) && !p.endsWith(".md"))
    return { crash, crashOn, shader, tests, suites, nodeCode }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
    const base = process.argv[2] ?? "origin/main"
    const tree = process.argv[3] ?? "HEAD"
    const mergeBase = git("merge-base", base, tree)
    // Added, copied, modified, renamed (new name), type-changed; a deleted
    // test file has nothing left to run.
    const paths = git("diff", "--name-only", "--diff-filter=ACMRT", mergeBase, tree).split("\n").filter(Boolean)
    const deleted = git("diff", "--name-only", "--diff-filter=D", mergeBase, tree).split("\n").filter(Boolean)
    const gone = new Set(deleted)
    const read = p => execFileSync("git", ["show", `${gone.has(p) ? mergeBase : tree}:${p}`], { encoding: "utf8", maxBuffer: 1 << 28 })
    const { crash, crashOn, shader, suites, nodeCode } = planFor([...paths, ...deleted], read)
    const existing = planFor(paths).tests

    console.log(`gate plan: ${git("rev-parse", "--short=9", tree)} against ${base} (${paths.length + deleted.length} paths changed)`)
    console.log("  the full suite: once, on the stack's top tree, on the Mac with --metal-debug; its Mac set merges the stack, and Windows runs full + golden (+ -Crash below) on main's tip after, a green moving origin windows-green; a lower tree runs only to bisect a red on the top")
    // Any failure (no js/node_modules before npm ci) falls back to the safe plan.
    let comments = false
    try { comments = commentOnly(mergeBase, tree, [...paths, ...deleted]) } catch (e) {
        console.log(`  comment-only check failed, so the normal plan: ${String(e.message).split("\n")[0]}`)
    }
    if (comments) {
        console.log("  comment-only (comment-only-diff: code identical in every changed source file): build and full on each machine, no golden, no --crash, no --shader-validation")
    } else {
        let golden
        try { golden = goldenVerdicts(base, tree).platforms } catch (e) {
            const run = { run: true, reason: `app-unchanged failed: ${String(e.message).split("\n")[0]}` }
            golden = { mac: run, windows: run }
        }
        for (const [p, name] of [["mac", "the Mac"], ["windows", "Windows"]]) {
            console.log(`  golden, ${name}: ${golden[p].run ? `runs (${golden[p].reason})` : `skipped, ${golden[p].reason}`}`)
        }
    }
    if (existing.length === 0) {
        console.log("  no test file added or changed")
    } else {
        console.log(`  the repeats, the gate's on the Mac top; the sender runs these once, without --repeat (Windows repeats only a test this stack made platform-gated or Windows-specific):`)
        console.log(`    ./test.sh --no-build --filter <file,file> --repeat 3 (Windows: .\\test.ps1 -NoBuild -Filter <file> -Repeat 3)`)
        console.log(`    ${existing.join(" ")}`)
    }
    if (nodeCode.length > 0) {
        const everyType = everyTypeSuites(tree)
        console.log(`  node code changed (${nodeCode.length} path(s), ${nodeCode[0]} first): the sender's slot also runs, once, the ${everyType.length} suites that mount every registered node type:`)
        console.log(`    ./test.sh --no-build --filter ${everyType.join(",")}`)
    }
    console.log(suites.length === 0
        ? `  sub-project suites: none (${SUBPROJECTS.map(d => `${d}/`).join(", ")} unchanged)`
        : `  sub-project suites, run by the Mac's full suite: ${suites.map(d => `${d}/`).join(" ")}`)
    if (comments) {
        console.log("  --crash: no (comment-only)")
    } else if (crash.length === 0) {
        console.log("  --crash: no (no changed code path is on CRASH_PATHS)")
    } else {
        console.log(`  --crash: yes, on ${crashOn}, because:`)
        for (const c of crash) {
            const only = c.machine === "both machines" ? "" : ` [${c.machine} only]`
            console.log(`    ${c.prefix} (${c.paths.length})${only}: ${c.why}`)
        }
    }
    if (comments) {
        console.log("  --shader-validation: no (comment-only)")
    } else if (shader.length === 0) {
        console.log("  --shader-validation: no (no changed code path is on SHADER_PATHS, is a JS kernel file or is a GPU-comparing test)")
    } else {
        console.log("  --shader-validation: yes, one Mac full on the top tree, beside the normal one, because:")
        for (const s of shader) console.log(`    ${s.prefix} (${s.paths.length}): ${s.why}`)
    }
}
