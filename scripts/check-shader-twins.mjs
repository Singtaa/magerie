#!/usr/bin/env node
// check-shader-twins.mjs — node-shader Metal/HLSL twin gate.
//
// Node kernels live as string constants in js/src/nodes (52 HLSL + 45 MSL
// on 2026-09-10) and every compileAndRunShader() call picks the dialect by
// hand: `isWindowsPlatform() ? FOO_SHADER_HLSL : FOO_SHADER`. Two ways that
// drifts, both invisible on a Mac-only session:
//   1. a new MSL kernel lands without its HLSL twin (the Windows executor
//      compiles nothing, or compiles the MSL text as HLSL and errors);
//   2. a call site passes one source unconditionally.
// The renderer kernels have kernel-parity fixtures (check-kernel-parity.mjs);
// the node kernels had nothing. This gate is static and runs on any platform.
//
// Single-source kernels (js/src/nodes/_kernel.ts) satisfy both checks by
// construction: `const X = defineFilterKernel({...})` emits MSL and HLSL from
// one body, and `X.forPlatform()` picks the dialect.
//
// Checks (TypeScript AST over js/src/nodes/**/*.ts):
//   A. every template-literal constant whose text contains `kernel void`
//      (MSL) must have a sibling constant in the same file whose name is the
//      MSL name with `_HLSL` appended or `_MSL` swapped for `_HLSL`, and that
//      sibling must contain `[numthreads(`. A constant initialised by
//      `defineFilterKernel(` counts as an MSL kernel WITH its HLSL twin.
//   B. every `compileAndRunShader(` first argument must be a
//      `isWindowsPlatform() ? A : B` conditional with A !== B, an identifier
//      initialised by such a conditional in the same file, or `X.forPlatform()`
//      where X is a `defineFilterKernel(` constant (declared in the same file,
//      imported from a module that declares it, or an identifier assigned
//      from such a constant). A zero-argument call to a function whose body
//      is a single `return <one of the above>` also counts (a helper such as
//      `patternShaderForPlatform()` / `getMaterialLitShader()`, declared in
//      the same file or imported from the module that declares it).
//      A call line ending in `// shader-twin: ok` is exempt (say why).
//
// Modes:
//   node scripts/check-shader-twins.mjs            report (always exit 0)
//   node scripts/check-shader-twins.mjs --check    gate: exit 1 on any hit

import { readdirSync, statSync, existsSync } from "node:fs"
import { join, dirname, resolve, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { readText } from "./read-text.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const NODES = join(ROOT, "js/src/nodes")
const require = createRequire(join(ROOT, "js/package.json"))
const ts = require("typescript")
const CHECK = process.argv.includes("--check")

function* walk(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) yield* walk(p)
        else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) yield p
    }
}

function isDefineFilterKernelCall(init) {
    if (ts.isParenthesizedExpression(init)) return isDefineFilterKernelCall(init.expression)
    return ts.isCallExpression(init) && /(^|\.)defineFilterKernel$/.test(init.expression.getText())
}

// Parse a file once and return its top-level const map. Used for the file
// under test and for the modules it imports a kernel from.
const parsedCache = new Map()
function parseFile(file) {
    if (parsedCache.has(file)) return parsedCache.get(file)
    const src = readText(file)
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true)
    const consts = new Map()
    const funcs = new Map()     // top-level function name -> FunctionDeclaration
    const imports = new Map()   // local name -> resolved file path
    function collect(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            consts.set(node.name.text, {
                init: node.initializer,
                text: node.initializer.getText(sf),
                line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            })
        }
        if (ts.isFunctionDeclaration(node) && node.name && node.body) {
            funcs.set(node.name.text, node)
        }
        if (ts.isImportDeclaration(node) && node.importClause?.namedBindings
            && ts.isNamedImports(node.importClause.namedBindings)
            && ts.isStringLiteral(node.moduleSpecifier)) {
            const spec = node.moduleSpecifier.text
            if (spec.startsWith(".")) {
                const base = resolve(dirname(file), spec)
                const target = [base + ".ts", base + ".tsx", join(base, "index.ts")].find(existsSync)
                if (target) {
                    for (const el of node.importClause.namedBindings.elements) {
                        imports.set(el.name.text, { file: target, exported: (el.propertyName ?? el.name).text })
                    }
                }
            }
        }
        ts.forEachChild(node, collect)
    }
    collect(sf)
    const parsed = { src, sf, consts, funcs, imports }
    parsedCache.set(file, parsed)
    return parsed
}

// Does `expr` (in the scope of `parsed`) pick the dialect? The forms are
// listed under check B in the header. `depth` bounds helper / alias chains.
function isPlatformPickIn(parsed, expr, depth = 0) {
    if (depth > 4) return false
    const { sf, consts } = parsed
    if (ts.isParenthesizedExpression(expr)) return isPlatformPickIn(parsed, expr.expression, depth)
    if (ts.isConditionalExpression(expr)) {
        const condText = expr.condition.getText(sf)
        const a = expr.whenTrue.getText(sf), b = expr.whenFalse.getText(sf)
        // `isWin ? ... : ...` where `const isWin = isWindowsPlatform()`
        const viaLocal = ts.isIdentifier(expr.condition) && /isWindowsPlatform\(\)/.test(consts.get(expr.condition.text)?.text ?? "")
        return (/isWindowsPlatform\(\)/.test(condText) || viaLocal) && a !== b
    }
    // `X.forPlatform()` where X is a defineFilterKernel constant; one
    // argument picks an `edges` kernel's wrap variant, still per platform.
    if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)
        && expr.expression.name.text === "forPlatform" && expr.arguments.length <= 1
        && ts.isIdentifier(expr.expression.expression)) {
        return isKernelConst(parsed, expr.expression.expression.text)
    }
    // `helper()` where helper's body is a single `return <pick>` (declared
    // here, or imported from the module that declares it).
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.arguments.length === 0) {
        const name = expr.expression.text
        let target = parsed, fn = parsed.funcs.get(name)
        if (!fn) {
            const imp = parsed.imports.get(name)
            if (!imp) return false
            target = parseFile(imp.file)
            fn = target.funcs.get(imp.exported)
        }
        if (!fn) return false
        const stmts = fn.body.statements
        return stmts.length === 1 && ts.isReturnStatement(stmts[0]) && !!stmts[0].expression
            && isPlatformPickIn(target, stmts[0].expression, depth + 1)
    }
    if (ts.isIdentifier(expr)) {
        const c = consts.get(expr.text)
        return !!c && isPlatformPickIn(parsed, c.init, depth + 1)
    }
    return false
}

// Is `name` (in the scope of `parsed`) a defineFilterKernel constant, either
// declared here, assigned from one here, or imported from a module that
// declares it? `depth` bounds alias chains.
function isKernelConst(parsed, name, depth = 0) {
    if (depth > 4) return false
    const c = parsed.consts.get(name)
    if (c) {
        if (isDefineFilterKernelCall(c.init)) return true
        if (ts.isIdentifier(c.init)) return isKernelConst(parsed, c.init.text, depth + 1)
        return false
    }
    const imp = parsed.imports.get(name)
    if (imp) return isKernelConst(parseFile(imp.file), imp.exported, depth + 1)
    return false
}

const problems = []
let mslCount = 0, hlslCount = 0, callCount = 0, singleSourceCount = 0

for (const file of walk(NODES)) {
    const rel = relative(ROOT, file).split(sep).join("/")
    const src0 = readText(file)
    if (!/kernel void|numthreads|compileAndRunShader|defineFilterKernel/.test(src0)) continue
    const parsed = parseFile(file)
    const { src, sf, consts } = parsed
    const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1

    // A. MSL constants need an HLSL sibling
    for (const [name, c] of consts) {
        if (isDefineFilterKernelCall(c.init)) {
            // One body, both dialects emitted: MSL + HLSL present by construction.
            mslCount++
            hlslCount++
            singleSourceCount++
            continue
        }
        const isTemplate = ts.isNoSubstitutionTemplateLiteral(c.init) || ts.isTemplateExpression(c.init)
        if (!isTemplate || !/kernel void/.test(c.text)) continue
        mslCount++
        const twinNames = name.endsWith("_MSL") ? [name.slice(0, -4) + "_HLSL"] : [name + "_HLSL"]
        const twin = twinNames.map(n => consts.get(n)).find(Boolean)
        if (!twin) {
            problems.push(`${rel}:${c.line}: MSL kernel \`${name}\` has no HLSL twin (expected \`${twinNames[0]}\` in the same file).`)
        } else if (!/numthreads/.test(twin.text)) {
            problems.push(`${rel}:${twin.line}: \`${twinNames[0]}\` exists but contains no [numthreads(...)] kernel; not an HLSL compute shader.`)
        } else {
            hlslCount++
        }
    }

    // B. call sites pick the dialect
    const isPlatformPick = (expr) => isPlatformPickIn(parsed, expr)
    function visit(node) {
        if (ts.isCallExpression(node) && /compileAndRunShader$/.test(node.expression.getText(sf)) && node.arguments.length > 0) {
            callCount++
            const line = lineOf(node)
            const lineText = src.split("\n")[line - 1] ?? ""
            const exempt = /shader-twin: ok/.test(lineText) || /shader-twin: ok/.test(src.split("\n")[line - 2] ?? "")
            if (!exempt && !isPlatformPick(node.arguments[0])) {
                problems.push(`${rel}:${line}: compileAndRunShader source is not \`isWindowsPlatform() ? X_HLSL : X\` or \`KERNEL.forPlatform()\` (got \`${node.arguments[0].getText(sf).slice(0, 60)}\`). Windows would compile the Mac source. Add \`// shader-twin: ok <why>\` on the call line if this is deliberate.`)
            }
        }
        ts.forEachChild(node, visit)
    }
    visit(sf)
}

console.log(`check-shader-twins: ${mslCount} MSL kernel constant(s), ${hlslCount} with an HLSL twin (${singleSourceCount} single-source via defineFilterKernel), ${callCount} compileAndRunShader call(s) in js/src/nodes`)
if (problems.length) {
    console.log(`${problems.length} problem(s):`)
    for (const p of problems) console.log(`- ${p}`)
    if (CHECK) process.exit(1)
} else {
    console.log("  clean")
}
