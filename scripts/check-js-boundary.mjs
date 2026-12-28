#!/usr/bin/env node
// check-js-boundary.mjs — every native function JS can call is guarded (#829).
//
// QuickJS is C. A C++ exception thrown under a binding that is not guarded
// unwinds through its interpreter frames: the JS call never returns, no JS
// try/catch runs, and QuickJS skips its own frame exit (#826 hung a test run
// that way). src/core/scripting/JSBoundary.h is the guard: a throw becomes a
// JS InternalError at the call site.
//
// Fails on:
//   - a raw JS_NewCFunction / JS_NewCFunction2 / JS_NewCFunctionData /
//     JS_NewCFunctionMagic anywhere in src/ (vendored C excepted) outside
//     JSBoundary.cpp, unless the line before it carries the marker
//     "js-boundary: guarded trampoline" (JSRuntime::NewFunction's, which
//     catches itself). Fix: NewGuardedCFunction / NewGuardedCFunctionData.
//   - a JSClassDef finalizer or gc_mark, or a JS_SetInterruptHandler
//     callback, not declared noexcept. QuickJS calls these with no JS caller
//     to throw to (during GC, between bytecodes), so a throw must stop at its
//     source. Fix: add noexcept to the function's definition.
//   - a `*ForTests` binding registered with SetProperty / JS_SetPropertyStr
//     instead of SetTestOnlyProperty / SetTestOnlyPropertyStr: the test-only
//     surface must not exist in a shipped app, where a JavaScript node can
//     reach globalThis.magerie (2026-10-19 health report M1). Fix: register
//     it through scripting/bindings/TestOnlyBindings.h.
//   - in TestInjectionBindings.cpp or InputInjectionBindings.cpp, a
//     magerie.SetProperty of any name not in PRODUCTION_IN_TEST_FILE: those
//     files are the test surface, so a new name is
//     test-only unless it has a production caller (#922 M1). Fix:
//     SetTestOnlyProperty, or list it here with the caller that needs it.
//   - JS_GetArrayBuffer / JS_GetTypedArrayBuffer / JS_GetUint8Array outside
//     scripting/bindings/JSBytes.cpp: each throws on a value of the wrong
//     kind, and a binding that probes one then falls back returns a good
//     result with the exception left pending (#1093). Fix: ReadJSBytes.
//   - a JS_GetException within a few lines after a SafeJSCall or a
//     HeldCallback Call (#1096): SafeJSCall has taken and logged the throw
//     already, so that take finds nothing. Fix: drop it; pass a
//     JSCallFailure for the message.
//   - a SafeJSCallPropagating outside PROPAGATING_FILES, or without a
//     "// Propagating: <who receives the throw>" line right above it, or
//     whose result the next lines neither return nor test with
//     JS_IsException: it leaves the exception pending, which is right only
//     for a binding that hands it straight back to its JS caller (#1096).
//
// Modes:
//   node scripts/check-js-boundary.mjs            report (always exit 0)
//   node scripts/check-js-boundary.mjs --check    gate: exit 1 on any hit

import { readdirSync, statSync } from "node:fs"
import { join, dirname, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = join(ROOT, "src")
const CHECK = process.argv.includes("--check")

const VENDORED = ["src/core/scripting/quickjs/", "/yoga/", "/sqlite/", "/libtess2/", "/libvterm/"]
const GUARD_FILE = "src/core/scripting/JSBoundary.cpp"
const BYTES_FILE = "src/core/scripting/bindings/JSBytes.cpp"
const BYTE_PROBE = /\bJS_Get(?:ArrayBuffer|TypedArrayBuffer|Uint8Array)\s*\(/
const MARKER = "js-boundary: guarded trampoline"
const RAW = /\bJS_NewCFunction(?:2|Data|Magic)?\s*\(/
const EXT = /\.(c|cc|cpp|h|hpp|mm|m)$/
const TEST_ONLY_BYPASS = /(\.SetProperty|\bJS_SetPropertyStr|\bJS_DefinePropertyValueStr)\s*\([^;]*"\w+ForTests"/
const TEST_FILES = new Set([
    "src/core/scripting/bindings/TestInjectionBindings.cpp",
    "src/core/scripting/bindings/InputInjectionBindings.cpp",
])
const CALL = /\bSafeJSCall\s*\(|(?:->|\.)Call\s*\(/
const PROPAGATING = /\bSafeJSCallPropagating\s*\(/
const PROPAGATING_FILES = new Set([
    "src/core/scripting/JSCallSafe.cpp",
    "src/core/scripting/JSCallSafe.h",
    "src/core/scripting/bindings/StrokeCoordinatorBindings.cpp",
    "src/core/scripting/bindings/StrokeRouterBindings.cpp",
])
const UNGATED = /\bmagerie\.SetProperty\s*\(\s*"(\w+)"/
// Production APIs registered in the test file, each with a caller in js/src.
const PRODUCTION_IN_TEST_FILE = new Set([
    "getenv", "getMemoryFootprint", "systemUptime",   // diag switches, paintLivePointer timing
    "injectPointerEvent", "refreshHoverState",        // ContextMenu re-dispatches a backdrop press
    "advanceTime",                                    // MarchingAnts, budgetedTaskQueue
    "getFocusedTestId", "setFocusByTestId",           // focus get/set (TextInput, OmniMenu, ...)
    "exitApp",                                        // fixture bundles
    "setGlobalKeyHandler", "setGlobalModifierObserver", // keybindings
])

function walk(dir, out = []) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p, out)
        else if (EXT.test(name)) out.push(p)
    }
    return out
}

// The definition of `name` in `text` (not a declaration ending in `;`), and
// whether it is noexcept: `name(...) noexcept {`.
function definitionIsNoexcept(text, name) {
    const def = new RegExp(`\\b${name}\\s*\\(([^()]|\\([^()]*\\))*\\)\\s*(noexcept\\s*)?\\{`, "g")
    let found = false
    for (const m of text.matchAll(def)) {
        found = true
        if (!m[2]) return { found: true, noexcept: false }
    }
    return { found, noexcept: found }
}

const hits = []
for (const file of walk(SRC)) {
    const rel = relative(ROOT, file).split(sep).join("/")
    if (VENDORED.some(v => rel.includes(v))) continue
    const text = readText(file)
    const lines = text.split("\n")

    if (rel !== GUARD_FILE) {
        lines.forEach((line, i) => {
            if (!RAW.test(line)) return
            if (line.trimStart().startsWith("//")) return
            if (i > 0 && lines[i - 1].includes(MARKER)) return
            hits.push(`${rel}:${i + 1}: raw ${line.match(RAW)[0].replace(/\s*\($/, "")}: use NewGuardedCFunction / NewGuardedCFunctionData (scripting/JSBoundary.h)`)
        })
    }

    if (rel !== BYTES_FILE) {
        lines.forEach((line, i) => {
            if (!BYTE_PROBE.test(line) || line.trimStart().startsWith("//")) return
            hits.push(`${rel}:${i + 1}: ${line.match(BYTE_PROBE)[0].replace(/\s*\($/, "")} throws on a value of the wrong kind and leaves the exception pending: read bytes with ReadJSBytes (scripting/bindings/JSBytes.h)`)
        })
    }

    lines.forEach((line, i) => {
        if (!TEST_ONLY_BYPASS.test(line) || line.trimStart().startsWith("//")) return
        hits.push(`${rel}:${i + 1}: a *ForTests binding registered unconditionally: use SetTestOnlyProperty / SetTestOnlyPropertyStr (scripting/bindings/TestOnlyBindings.h)`)
    })

    lines.forEach((line, i) => {
        if (!CALL.test(line) || line.trimStart().startsWith("//")) return
        const j = lines.slice(i + 1, i + 9).findIndex(l => /\bJS_GetException\s*\(/.test(l) && !l.trimStart().startsWith("//"))
        if (j < 0) return
        hits.push(`${rel}:${i + j + 2}: a JS_GetException after SafeJSCall finds nothing: SafeJSCall takes and logs a throw itself (#1096); drop it, or pass a JSCallFailure for the message`)
    })

    lines.forEach((line, i) => {
        if (!PROPAGATING.test(line) || line.trimStart().startsWith("//")) return
        if (rel === "src/core/scripting/JSCallSafe.cpp" || rel === "src/core/scripting/JSCallSafe.h") return
        if (!PROPAGATING_FILES.has(rel)) {
            hits.push(`${rel}:${i + 1}: SafeJSCallPropagating leaves the exception pending (#1096): use SafeJSCall, unless this binding returns JS_EXCEPTION straight to its JS caller (then add the file to PROPAGATING_FILES in this gate)`)
            return
        }
        if (!/^\s*\/\/ Propagating: \S/.test(lines[i - 1] ?? "")) {
            hits.push(`${rel}:${i + 1}: SafeJSCallPropagating needs "// Propagating: <who receives the throw>" on the line above it (#1096)`)
        }
        const v = /(\w+)\s*=[^=]*SafeJSCallPropagating/.exec(line)?.[1]
        const after = lines.slice(i + 1, i + 7).join("\n")
        if (!v || !new RegExp(`return\\s+${v}\\b|JS_IsException\\(${v}\\)`).test(after)) {
            hits.push(`${rel}:${i + 1}: SafeJSCallPropagating's result is neither returned nor tested with JS_IsException in the next lines: an exception left pending with no JS caller to take it (#1096)`)
        }
    })

    if (TEST_FILES.has(rel)) {
        lines.forEach((line, i) => {
            const m = UNGATED.exec(line)
            if (!m || line.trimStart().startsWith("//") || PRODUCTION_IN_TEST_FILE.has(m[1])) return
            hits.push(`${rel}:${i + 1}: "${m[1]}" registered unconditionally in the test surface: use SetTestOnlyProperty, or add it to PRODUCTION_IN_TEST_FILE in this gate with its production caller`)
        })
    }

    const callbacks = []
    for (const m of text.matchAll(/JSClassDef\s+\w+\s*=\s*\{\s*"[^"]*"\s*,\s*(\w+)\s*,\s*(\w+)/g)) {
        callbacks.push(["finalizer", m[1], m.index], ["gc_mark", m[2], m.index])
    }
    for (const m of text.matchAll(/\.(finalizer|gc_mark)\s*=\s*(\w+)/g)) callbacks.push([m[1], m[2], m.index])
    for (const m of text.matchAll(/JS_SetInterruptHandler\s*\(\s*\w+\s*,\s*(\w+)/g)) callbacks.push(["interrupt handler", m[1], m.index])
    for (const [role, name, at] of callbacks) {
        if (name === "nullptr" || name === "NULL") continue
        const line = text.slice(0, at).split("\n").length
        const def = definitionIsNoexcept(text, name)
        if (!def.found) hits.push(`${rel}:${line}: ${role} ${name}: no definition in this file to check; define it here, noexcept`)
        else if (!def.noexcept) hits.push(`${rel}:${line}: ${role} ${name} is not noexcept: QuickJS calls it with no JS caller to throw to; add noexcept to its definition`)
    }
}

console.log(`check-js-boundary: ${hits.length} unguarded native entr${hits.length === 1 ? "y" : "ies"}`)
for (const h of hits) console.log(`  ${h}`)
if (CHECK && hits.length > 0) process.exit(1)
