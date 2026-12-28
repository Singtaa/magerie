#!/usr/bin/env node
// check-handle-ownership.mjs: every binding that hands back something to
// release says who releases it (#926 A4).
//
// Ownership types: js/src/magerie-handles.d.ts (OwnedTexture,
// BorrowedTexture, OwnedId, Subscription) and every `*Handle` interface. A
// member's result: its return type plus each function-typed parameter (what
// native passes back).
//
//   1. OwnedTexture / OwnedId / Subscription need `@owns <release>`,
//      BorrowedTexture `@borrowed <holder>`, a *Handle either.
//   2. A tag on a member that hands none of them back is stale.
//   3. Native cross-check: TextureRegistry::GenerateId mints every texture id.
//      A binding calling a TextureRegistry method that reaches it must be
//      declared OwnedTexture / BorrowedTexture, so a new producer typed
//      `string` fails. NOT_TEXTURE_RESULTS is the escape, a reason each.
//   4. `@owns releaseTexture`: every native registration of the name hands
//      its id out through HandOutTexture (bindings/RuntimeLedger.h, #1092) or
//      a helper that does, and builds no other JS string than "" or an error.
//
// Other ids (canvas, graph, session, terminal, video) are minted in their own
// registries, no shared point: rule 1 holds their hand-written types.
//
//   node scripts/check-handle-ownership.mjs            report (exit 0)
//   node scripts/check-handle-ownership.mjs --check    gate: exit 1 on any hit

import { readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const CHECK = process.argv.includes("--check")
const DECL_DIR = join(ROOT, "js/src")
const BINDINGS_DIR = join(ROOT, "src/core/scripting/bindings")
const REGISTRY_CPP = join(ROOT, "src/core/renderer/TextureRegistry.cpp")

// Bindings that mint a texture through TextureRegistry but hand none back
// (they release it before returning). Reason required.
const NOT_TEXTURE_RESULTS = {
}

const ts = createRequire(join(ROOT, "js/package.json"))("typescript")
const failures = []

// Declarations
const declFiles = readdirSync(DECL_DIR).filter(n => /^magerie.*\.d\.ts$/.test(n))
const sources = declFiles.map(f => ts.createSourceFile(f, readText(join(DECL_DIR, f)), ts.ScriptTarget.Latest, true))
const handleTypes = new Set()
for (const src of sources) {
    ts.forEachChild(src, n => { if (ts.isInterfaceDeclaration(n) && /Handle$/.test(n.name.text)) handleTypes.add(n.name.text) })
}
const OWNED = new Set(["OwnedTexture", "OwnedId", "Subscription"])
const TEXTURE = new Set(["OwnedTexture", "BorrowedTexture"])

const typeNames = node => {
    const names = new Set()
    const visit = n => { if (ts.isTypeReferenceNode(n)) names.add(n.typeName.getText()); ts.forEachChild(n, visit) }
    if (node) visit(node)
    return names
}
// The method signature, or the function type a property holds.
const signatureOf = node => {
    if (ts.isMethodSignature(node)) return node
    if (ts.isPropertySignature(node) && node.type && ts.isFunctionTypeNode(node.type)) return node.type
    return null
}
const hasFunction = n => { let found = false; const v = c => { if (ts.isFunctionTypeNode(c)) found = true; else ts.forEachChild(c, v) }; v(n); return found }
const tagText = (node, tag) => {
    const t = ts.getJSDocTags(node).find(x => x.tagName.text === tag)
    if (!t) return null
    return (typeof t.comment === "string" ? t.comment : (t.comment ?? []).map(c => c.text).join("")).trim()
}

const members = []   // { name, where, result: Set<string> }
for (const src of sources) {
    const visit = node => {
        const sig = (ts.isMethodSignature(node) || ts.isPropertySignature(node)) && node.name ? signatureOf(node) : null
        if (sig) {
            const result = typeNames(sig.type)
            for (const p of sig.parameters) if (p.type && hasFunction(p.type)) for (const n of typeNames(p.type)) result.add(n)
            const where = `js/src/${src.fileName}:${src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1}`
            const name = node.name.getText(src)
            const owned = [...result].filter(n => OWNED.has(n))
            const borrowed = result.has("BorrowedTexture")
            const handles = [...result].filter(n => handleTypes.has(n))
            const owns = tagText(node, "owns"), borrows = tagText(node, "borrowed")
            members.push({ name, where, result, owns })
            const need = []
            if (owned.length && !owns) need.push(`@owns (it hands back ${owned.join(", ")})`)
            if (borrowed && borrows === null) need.push("@borrowed (it hands back BorrowedTexture)")
            if (handles.length && !owns && borrows === null) need.push(`@owns or @borrowed (it hands back ${handles.join(", ")})`)
            for (const n of need) failures.push(`${where} ${name}: needs ${n}`)
            if (owns === "" || borrows === "") failures.push(`${where} ${name}: an empty ownership tag; say how to release, or who frees it`)
            if (owns !== null && !owned.length && !handles.length) failures.push(`${where} ${name}: @owns, but it hands back no OwnedTexture, OwnedId, Subscription or *Handle`)
            if (borrows !== null && !borrowed && !handles.length) failures.push(`${where} ${name}: @borrowed, but it hands back no BorrowedTexture or *Handle`)
        }
        ts.forEachChild(node, visit)
    }
    visit(src)
}

// Native cross-check
const registry = readText(REGISTRY_CPP)
const bodies = new Map()
const def = /^[\w:<>,\s*&]*?\bTextureRegistry::(\w+)\s*\([^]*?\)\s*(?:const\s*)?\{\n([^]*?)\n\}\n/gm
for (let m; (m = def.exec(registry));) bodies.set(m[1], m[2])
if (!/\bGenerateId\s*\(/.test(bodies.get("RegisterTexture") ?? "")) {
    failures.push("src/core/renderer/TextureRegistry.cpp: RegisterTexture no longer calls GenerateId; update this gate's mint point")
}
const minting = new Set(["RegisterTexture"])
for (let grew = true; grew;) {
    grew = false
    for (const [name, body] of bodies) {
        if (!minting.has(name) && [...minting].some(x => new RegExp(`\\b${x}\\s*\\(`).test(body))) { minting.add(name); grew = true }
    }
}
const callsMint = new RegExp(`(?:->|\\.)(?:${[...minting].join("|")})\\s*\\(`)
let producers = 0
for (const file of readdirSync(BINDINGS_DIR).filter(n => /\.(cpp|mm)$/.test(n))) {
    // Each registration's body runs to the next registration.
    for (const part of readText(join(BINDINGS_DIR, file)).split(/NewFunction\("/).slice(1)) {
        const name = part.slice(0, part.indexOf("\""))
        if (!callsMint.test(part)) continue
        producers++
        if (name in NOT_TEXTURE_RESULTS) continue
        const decls = members.filter(m => m.name === name)
        if (!decls.some(m => [...m.result].some(n => TEXTURE.has(n)))) {
            failures.push(`src/core/scripting/bindings/${file} ${name}: mints a texture id through TextureRegistry, but its declaration ${decls.length ? `(${decls.map(m => m.where).join(", ")}) hands back no OwnedTexture or BorrowedTexture` : "is missing"}`)
        }
    }
}
for (const name of Object.keys(NOT_TEXTURE_RESULTS)) {
    if (!readdirSync(BINDINGS_DIR).some(f => readText(join(BINDINGS_DIR, f)).includes(`NewFunction("${name}"`))) failures.push(`NOT_TEXTURE_RESULTS lists ${name}, which no binding registers; delete the entry`)
}

// Rule 4: owned textures go through the ledger
const REGISTRATION = /NewFunction\("(\w+)"|JS_SetPropertyStr\(\w+, [\w>.-]+, "(\w+)",\s*NewGuardedCFunction/g
const NOT_A_TEXTURE = /^""$|error|Error|message|why/
const bindingFiles = readdirSync(BINDINGS_DIR).filter(n => /\.(cpp|mm)$/.test(n)).map(f => [f, readText(join(BINDINGS_DIR, f))])
const helpers = new Set()
// A top-level definition: the name is the last identifier before its parameter list.
const fnDef = /^[^\s#/][^\n]*?\b(\w+)\((?:[^()]|\([^()]*\))*\)\s*(?:const\s*)?\{\n([^]*?)\n\}\n/gm
for (const [, text] of bindingFiles) for (let m; (m = fnDef.exec(text));) if (/\bHandOutTexture\s*\(/.test(m[2])) helpers.add(m[1])
const handsOut = new RegExp(`\\b(?:${["HandOutTexture", ...helpers].join("|")})\\s*\\(`)
const registrations = new Map()   // name -> [{ file, body }]
for (const [file, text] of bindingFiles) {
    const starts = [...text.matchAll(REGISTRATION)].map(m => ({ name: m[1] ?? m[2], at: m.index }))
    starts.forEach((s, i) => {
        const body = text.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : text.length)
        if (!registrations.has(s.name)) registrations.set(s.name, [])
        registrations.get(s.name).push({ file, body })
    })
}
let ledgered = 0
for (const m of members.filter(x => x.result.has("OwnedTexture") && x.owns === "releaseTexture")) {
    const regs = registrations.get(m.name) ?? []
    if (!regs.length) { failures.push(`${m.where} ${m.name}: @owns releaseTexture, but no binding registers ${m.name}`); continue }
    ledgered++
    for (const { file, body } of regs) {
        const where = `src/core/scripting/bindings/${file} ${m.name}`
        if (!handsOut.test(body)) failures.push(`${where}: hands out an OwnedTexture without HandOutTexture, so its runtime's teardown cannot release it (#1092)`)
        for (const s of body.matchAll(/JS_NewString(?:Len)?\(\w+,\s*([^;]*?)(?:\.c_str\(\))?\)/g)) {
            if (!NOT_A_TEXTURE.test(s[1].trim())) failures.push(`${where}: builds a JS string from ${s[1].trim()}; hand a texture out with HandOutTexture`)
        }
    }
}

const tagged = members.filter(m => [...m.result].some(n => OWNED.has(n) || TEXTURE.has(n) || handleTypes.has(n))).length
if (failures.length) {
    console.log(`✗ handle ownership: ${failures.length} problem(s)`)
    for (const f of failures) console.log(`  ${f}`)
    console.log("  Fix: type what the member hands back with the js/src/magerie-handles.d.ts types (or a *Handle) and tag it @owns <how to release> or @borrowed <who frees it>. An @owns releaseTexture binding returns its id through HandOutTexture.")
    process.exit(CHECK ? 1 : 0)
}
console.log(`✓ handle ownership: ${tagged} members say who releases what they hand back; ${producers} native texture producers typed (${minting.size} TextureRegistry mint paths); ${ledgered} owned-texture handouts go through the ledger`)
