#!/usr/bin/env node
// The test files nearest a branch's changes: the run before the gate,
// instead of a full. The gate's full is still the proof.
// The rules, measured: scripts/README.md.
//
//   node scripts/affected-tests.mjs [--base <ref>] [--files a,b] [--json | --shell] [--why <test>]
//   ./test.sh --affected [--affected-base <ref>]     runs them (test.ps1 -Affected)
//
// Changed: what differs from the merge base with origin/main, working tree
// and untracked files included (or --files). From each, walk importers out,
// stop at hubs (over HUB_FAN_IN importers), except for tests using matching re-exports.
//   js/src, js/tests   the test bundle's import graph (build.js --graph)
//   node definitions   plus the files naming a reached node's type id; a type
//                      added or removed, the tests marked // @census nodes
//   other js/ files    the graph files naming the file
//   assets/            tests and helpers naming the file or folder, plus
//                      shipped library readers for brush pictures and MAL
//   Handbook pages    the test that reads them at runtime
//   native (src/)      the #include graph to *Bindings.cpp, then the JS
//                      names they register, scoped by the diff's hunks
//   the JS build       everything (ALL)
// Output: the comma-separated files for ./test.sh --filter, "ALL" or "NONE";
// reasons on stderr.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const JS = path.join(ROOT, "js")
const ts = createRequire(path.join(JS, "package.json"))("typescript")
export const HUB_FAN_IN = 25
const GENERIC_NAME = 60
const PLUMBING = 3
// A quick test that walks every registered node (#1440).
const CENSUS = /^\/\/ @census nodes\r?$/m

// Git in a repo (the checkout by default). A branch far from main gives a patch
// of many megabytes (diffHunks reads it whole): execFileSync's 1 MB default
// buffer threw ENOBUFS and --affected ran nothing (#1260).
const GIT_BUFFER = 1024 * 1024 * 1024
const gitIn = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: GIT_BUFFER }).trim()
const git = (...a) => gitIn(ROOT, ...a)
const lines = (s) => s.split("\n").map((l) => l.trim()).filter(Boolean)
const isTestFile = (f) => /^tests\/[^/]+\.test\.tsx?$/.test(f)
const NATIVE = /^src\/.*\.(cpp|cc|c|h|hpp|mm|m|metal|hlsl)$/
const ALL_PATTERNS = [[/^js\/(build\.js|build-shims\/|package(-lock)?\.json|tsconfig[^/]*\.json)$/, "the JS build: every bundle changes"]]

export function changedFiles(base) {
    const mergeBase = git("merge-base", "HEAD", base)
    return [...new Set([...lines(git("diff", "--name-only", mergeBase)), ...lines(git("ls-files", "--others", "--exclude-standard"))])].sort()
}

// Node type id -> the file under js/src/nodes that defines it, at `ref` or in
// the working tree. A definition has a displayName; a param schema's
// `type: "slider"` does not.
export function declaredTypes(ref = null) {
    const found = git("grep", "-E", ...(ref ? [] : ["--untracked"]), '^ {4}(type|displayName): "', ...(ref ? [ref] : []), "--", "js/src/nodes")
    const files = new Map()
    for (const line of found.split("\n")) {
        const m = line.match(/^(?:[^:]+:)?(js\/src\/nodes\/[^:]+): {4}(type|displayName): "([^"]+)"/)
        if (!m) continue
        const at = files.get(m[1]) ?? { ids: [], named: false }
        files.set(m[1], at)
        if (m[2] === "type") at.ids.push(m[3])
        else at.named = true
    }
    return new Map([...files].flatMap(([file, { ids, named }]) => named ? ids.map((id) => [id, file]) : []))
}

// The types only one side has, each in a changed file.
export function typesChanged(before, after, changed) {
    const only = (a, b) => [...a].filter(([id, file]) => !b.has(id) && changed.includes(file)).map(([id, file]) => ({ id, file }))
    return [...only(after, before), ...only(before, after)]
}

export function loadGraph() {
    const out = path.join(JS, "dist", "test-graph.json")
    execFileSync(process.execPath, ["build.js", "--test", "--graph", out], { cwd: JS, stdio: ["ignore", "ignore", "inherit"] })
    return JSON.parse(fs.readFileSync(out, "utf8"))
}

function reverseOf(edges) {
    const rev = new Map()
    for (const [file, deps] of edges) {
        for (const dep of new Set(deps)) {
            if (!rev.has(dep)) rev.set(dep, [])
            rev.get(dep).push(file)
        }
    }
    return rev
}

// Outward from the seeds through importers, never through a hub (a seed is walked even if it is one).
function walk(seeds, rev, via, stopAt = () => false, extraImporters = () => []) {
    const queue = [...seeds]
    while (queue.length > 0) {
        const file = queue.shift()
        if (stopAt(file)) continue
        const importers = rev.get(file) ?? []
        if (importers.length > HUB_FAN_IN && via.get(file) !== null) continue
        for (const importer of [...importers, ...extraImporters(file, importers)]) {
            if (via.has(importer)) continue
            via.set(importer, file)
            queue.push(importer)
        }
    }
}

function namedExports(statement) {
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly
        || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) return []
    return statement.exportClause.elements.filter((entry) => !entry.isTypeOnly)
}

function importsName(statement, names) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause || statement.importClause.isTypeOnly) return false
    const { name, namedBindings } = statement.importClause
    if (name && names.has("default")) return true
    return namedBindings && (ts.isNamespaceImport(namedBindings)
        || namedBindings.elements.some((entry) => !entry.isTypeOnly && names.has((entry.propertyName ?? entry.name).text)))
}

// The graph already resolved which files are linked. Read the names only for
// edges through a hub, so a Slider change reaches tests that take Slider
// from components/index.ts. Other app callers still stop at the hub.
function namedBarrelTestImporters(rev, readText) {
    const statements = new Map()
    const stripExt = (file) => file.replace(/\.[cm]?[jt]sx?$/, "")
    const isHub = (file) => (rev.get(file)?.length ?? 0) > HUB_FAN_IN
    const links = (file, dependency) => {
        if (!statements.has(file)) {
            const ast = ts.createSourceFile(file, readText(file), ts.ScriptTarget.Latest)
            statements.set(file, ast.statements.filter((s) => s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier)))
        }
        const stem = stripExt(dependency)
        return statements.get(file).filter((s) => {
            const spec = s.moduleSpecifier.text
            if (!spec.startsWith(".")) return false
            const target = stripExt(path.posix.join(path.posix.dirname(file), spec))
            return target === stem || `${target}/index` === stem
        })
    }
    return (file, importers) => {
        const barrels = importers.filter(isHub)
        if (barrels.length === 0) return []
        const matched = new Set()
        const seen = new Map()
        const follow = (barrel, exports) => {
            const visited = seen.get(barrel) ?? new Set()
            const names = new Set(exports.filter((name) => !visited.has(name)))
            if (names.size === 0) return
            names.forEach((name) => visited.add(name))
            seen.set(barrel, visited)
            for (const importer of rev.get(barrel) ?? []) {
                for (const statement of links(importer, barrel)) {
                    if (importer.startsWith("tests/") && importsName(statement, names)) matched.add(importer)
                    const forwarded = namedExports(statement)
                        .filter((entry) => names.has((entry.propertyName ?? entry.name).text)).map((entry) => entry.name.text)
                    if (forwarded.length > 0) follow(importer, forwarded)
                }
            }
        }
        for (const barrel of barrels) {
            follow(barrel, links(barrel, file).flatMap(namedExports).map((entry) => entry.name.text))
        }
        return matched
    }
}

// The native #include graph: file -> the files it includes (resolved by path suffix).
export function loadIncludes() {
    const files = lines(git("ls-files", "src")).filter((f) => NATIVE.test(f))
    const bySuffix = new Map()
    for (const f of files) {
        const parts = f.split("/")
        for (let i = 0; i < parts.length; i++) {
            const key = parts.slice(i).join("/")
            if (!bySuffix.has(key)) bySuffix.set(key, [])
            bySuffix.get(key).push(f)
        }
    }
    const edges = []
    for (const f of files) {
        const text = fs.readFileSync(path.join(ROOT, f), "utf8")
        const deps = []
        for (const m of text.matchAll(/^\s*#\s*(?:include|import)\s+"([^"]+)"/gm)) {
            const near = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]))
            const hits = files.includes(near) ? [near] : bySuffix.get(m[1]) ?? []
            if (hits.length === 1) deps.push(hits[0])
        }
        edges.push([f, deps])
    }
    return new Map(edges)
}

// A binding file's registrations, each with its block: the lines from it to the next one.
function bindingBlocks(file) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8")
    const starts = []
    for (const m of text.matchAll(/(?:SetProperty|NewFunction|SetTestOnlyProperty\(\s*\w+\s*,)\s*\(?\s*"([A-Za-z_$][\w$]*)"/g)) {
        starts.push({ name: m[1], line: text.slice(0, m.index).split("\n").length })
    }
    const all = text.split("\n")
    return starts.map((b, i) => {
        const end = i + 1 < starts.length ? starts[i + 1].line : all.length + 1
        return { ...b, end, body: all.slice(b.line - 1, end - 1).join("\n") }
    })
}

const NOT_SYMBOLS = new Set(["const", "return", "static", "nullptr", "uint32_t", "uint64_t", "int32_t", "int64_t", "size_t", "double", "float", "string", "vector", "std", "auto", "void", "bool", "true", "false", "struct", "class", "include", "define", "endif", "ifdef", "ifndef", "JSValue", "JSContext", "else", "while", "break", "continue", "nil", "self", "NSString", "this", "override", "virtual", "inline", "unsigned", "template", "typename", "namespace"])

// The symbols a native change touches: identifiers in its changed lines and in
// the function context git names in each hunk header.
export function diffHunks(from, to, repo = ROOT) {
    const args = ["diff", "-U0", "--no-color", from, ...(to ? [to] : []), "--", "src"]
    const out = new Map()
    let file = null
    for (const line of gitIn(repo, ...args).split("\n")) {
        if (line.startsWith("+++ ")) {
            file = line.startsWith("+++ b/") ? line.slice(6) : null
            if (file) out.set(file, { lines: [], symbols: new Set() })
            continue
        }
        if (!file) continue
        const h = out.get(file)
        const at = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@(.*)$/)
        let text = null
        if (at) {
            const start = Number(at[1]), n = at[2] === undefined ? 1 : Number(at[2])
            h.lines.push([start, start + Math.max(n, 1) - 1])
            text = at[3]
        } else if (/^[+-](?![+-]{2} )/.test(line)) text = line.slice(1)
        if (!text) continue
        for (const m of text.replace(/\/\/.*$/, "").matchAll(/[A-Za-z_]\w{4,}/g)) {
            if (/[A-Z]/.test(m[0]) && !NOT_SYMBOLS.has(m[0])) h.symbols.add(m[0])
        }
    }
    return out
}

// Tests open assets at runtime. Look in tests and their helpers directly, so
// the MAL and brush-library barrels neither hide readers nor select every
// importer of an unrelated export (#1524).
function assetReaders(assets, graph, readText) {
    const readers = new Map(assets.map(asset => [asset, new Set()]))
    const byName = new Map()
    const add = (name, asset) => {
        if (!byName.has(name)) byName.set(name, [])
        byName.get(name).push(asset)
    }
    for (const asset of assets) {
        const dir = path.posix.dirname(asset)
        const name = path.posix.basename(asset)
        // "assets/" alone also names blobs embedded in documents. Take a
        // filename on its own as a string literal ("magerie" is also a global).
        add(dir === "assets" ? asset : dir, asset)
        for (const quote of ["\"", "'", "`"]) add(quote + name + quote, asset)
        if (/^assets\/(brush-(shapes|grains)\/|mal\/library\.mage$)/.test(asset)) {
            for (const key of ["loadMal", "getMalSingleton", "getMalBrushPresets", "assets/mal/library.mage"]) add(key, asset)
        }
    }
    // One scan even when a change replaces a whole folder of pictures.
    const pattern = [...byName.keys()].map(n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")
    const match = new RegExp(`(?<![\\w-])(?:${pattern})(?![\\w.-])`, "g")
    for (const file of Object.keys(graph)) {
        if (!file.startsWith("tests/")) continue
        for (const [key] of readText(file).matchAll(match)) {
            for (const asset of byName.get(key)) readers.get(asset).add(file)
        }
    }
    return readers
}

export function select(changed, graph, includes = null, hunks = null, readText = (f) => fs.readFileSync(path.join(JS, f), "utf8"), nodeTypes = []) {
    const rev = reverseOf(Object.entries(graph))
    const barrelTestImporters = namedBarrelTestImporters(rev, readText)
    const registered = new Set((graph["tests/index.tsx"] ?? []).filter(isTestFile))
    const reasons = []
    const via = new Map()       // graph file -> the file it was reached from (null: a seed)
    const seedOf = new Map()    // seed graph file -> the changed file it stands for
    const seed = (file, why) => { if (!via.has(file)) { via.set(file, null); seedOf.set(file, why) } }
    let all = false
    let gates = false
    const dataFiles = []
    const assets = []
    const nativeFiles = []
    for (const f of changed) {
        const hit = ALL_PATTERNS.find(([re]) => re.test(f))
        if (hit) { all = true; reasons.push(`${f}: ${hit[1]}`); continue }
        if (NATIVE.test(f)) { nativeFiles.push(f); continue }
        if (!f.startsWith("js/src/") && !f.startsWith("js/tests/")) {
            gates = true
            if (f.startsWith("assets/")) assets.push(f)
            continue
        }
        const rel = f.slice(3)
        if (rel === "tests/index.tsx") continue
        if (!graph[rel] && isTestFile(rel)) {
            // One name the bundle does not have stops the whole run.
            try { readText(rel) } catch { reasons.push(`${f}: deleted`); continue }
        }
        if (graph[rel] || isTestFile(rel)) { seed(rel, f); continue }
        if (/\.(md|txt)$/.test(rel)) continue
        if (/\.(tsx?|js)$/.test(rel)) { reasons.push(`${f}: not in the test bundle (type-only, the app shell, or deleted)`); continue }
        dataFiles.push(f)
    }
    if (all) return { mode: "all", files: [], reasons, gates: true, via, seedOf }
    if (assets.length) {
        // Follow named imports through helper barrels. Track each asset
        // separately so a test already selected still counts as a reader.
        for (const [asset, readers] of assetReaders(assets, graph, readText)) {
            const reached = new Map([...readers].map(file => [file, null]))
            walk(readers, rev, reached, isTestFile, barrelTestImporters)
            const tests = [...reached.keys()].filter(file => registered.has(file))
            for (const test of tests) seed(test, asset)
            if (!tests.length) reasons.push(`${asset}: no test names the asset or its folder`)
        }
    }

    let texts = null
    const graphTexts = () => texts ??= Object.keys(graph).filter((g) => /^(src|tests)\//.test(g)).map((g) => {
        try { return [g, readText(g)] } catch { return [g, ""] }
    })
    for (const f of dataFiles) {
        const tail = f.split("/").slice(-2).join("/")
        const users = graphTexts().filter(([, t]) => t.includes(tail) || t.includes(path.basename(f)) && t.includes(path.basename(path.dirname(f))))
        for (const [g] of users) seed(g, f)
        if (users.length === 0) reasons.push(`${f}: no test or source names it`)
    }

    if (nativeFiles.length > 0) {
        gates = true
        includes ??= loadIncludes()
        const nrev = reverseOf(includes)
        const nvia = new Map()
        for (const f of nativeFiles) {
            nvia.set(f, null)
            const header = f.replace(/\.(cpp|cc|mm|m)$/, ".h")
            if (header !== f && includes.has(header)) nvia.set(header, null)
            // A platform twin (src/platform/<os>/...) implements a header of src/core: its stem's header.
            const stem = path.basename(f).replace(/\.[^.]+$/, "")
            for (const h of includes.keys()) if (h.startsWith("src/core/") && path.basename(h) === `${stem}.h`) nvia.set(h, null)
        }
        walk([...nvia.keys()], nrev, nvia, (f) => /Bindings\.(cpp|mm)$/.test(f) && nvia.get(f) !== null)
        const bindingFiles = [...nvia.keys()].filter((f) => /Bindings\.(cpp|mm)$/.test(f))
        // Which registrations: in a binding file the branch changed, those whose
        // block it changed; in one it reached, those whose block uses a symbol
        // the branch changed. With no diff to read (--files), every one.
        // A symbol more than PLUMBING binding files use (GetApp, SetProperty,
        // JS_NewBool, NSString) is plumbing: it says nothing about which binding.
        const allBindings = [...includes.keys()].filter((f) => /Bindings\.(cpp|mm)$/.test(f)).map((f) => fs.readFileSync(path.join(ROOT, f), "utf8"))
        const symbols = new Set()
        for (const f of nativeFiles) {
            for (const sym of hunks?.get(f)?.symbols ?? []) {
                const re = new RegExp(`\\b${sym}\\b`)
                if (allBindings.filter((t) => re.test(t)).length <= PLUMBING) symbols.add(sym)
            }
        }
        const symbolRe = symbols.size > 0 ? new RegExp(`\\b(${[...symbols].join("|")})\\b`) : null
        const names = new Set()
        for (const b of bindingFiles) {
            const changedHere = hunks?.get(b)
            for (const block of bindingBlocks(b)) {
                const take = !hunks
                    || changedHere && changedHere.lines.some(([a, z]) => a < block.end && z >= block.line)
                    || symbolRe && symbolRe.test(block.body)
                if (take) names.add(block.name)
            }
        }
        let used = 0
        for (const name of names) {
            const re = new RegExp(`[.\\s"'\`]${name.replace(/\$/g, "\\$")}\\b`)
            const users = graphTexts().filter(([, t]) => re.test(t))
            if (users.length === 0 || users.length > GENERIC_NAME) continue
            used++
            for (const [g] of users) seed(g, `${nativeFiles[0]}${nativeFiles.length > 1 ? ` (+${nativeFiles.length - 1})` : ""}: binding ${name}`)
        }
        if (bindingFiles.length === 0) reasons.push(`No test could be selected through the JS bindings for ${nativeFiles.length} native file(s), including ${nativeFiles[0]}`)
        else reasons.push(`${nativeFiles.length} native file(s) reach ${bindingFiles.length} binding file(s), ${used} of ${names.size} names specific enough to select by`)
    }

    walk([...via.keys()], rev, via, isTestFile, barrelTestImporters)
    // Tests reach a node through the registry by its type id (createNode("edges")),
    // not by import: a reached file that declares a node type selects the files
    // that name the id.
    const ids = new Map()
    for (const f of via.keys()) {
        if (!f.startsWith("src/") || (rev.get(f)?.length ?? 0) > HUB_FAN_IN) continue
        const text = graphTexts().find(([g]) => g === f)?.[1] ?? ""
        for (const m of text.matchAll(/^ {4}type: "([A-Za-z][\w-]*)",?$/gm)) ids.set(m[1], f)
    }
    const before = via.size
    for (const [id, f] of ids) {
        const users = graphTexts().filter(([g, t]) => g !== f && (t.includes(`"${id}"`) || t.includes(`'${id}'`)))
        if (users.length === 0 || users.length > GENERIC_NAME) continue
        for (const [g] of users) if (!via.has(g)) { via.set(g, f); seedOf.set(g, `node type "${id}" (${f})`) }
    }
    if (via.size > before) walk([...via.keys()].slice(before), rev, via, isTestFile, barrelTestImporters)
    // A test that walks every node imports the registry (a hub) and names no
    // id, so a type added or removed selects it by its mark.
    if (nodeTypes.length > 0) {
        const why = `node type ${nodeTypes.map((t) => `"${t.id}"`).join(", ")} added or removed (${nodeTypes[0].file})`
        for (const [g, t] of graphTexts()) if (isTestFile(g) && CENSUS.test(t) && !via.has(g)) { via.set(g, null); seedOf.set(g, why) }
    }
    via.delete("tests/index.tsx")
    const files = [...via.keys()].filter((f) => isTestFile(f) && (registered.has(f) || seedOf.has(f))).sort()
    const mode = files.length > 0 ? "files" : "none"
    return { mode, files, reasons, gates: gates || mode !== "none", via, seedOf }
}

export function chain(result, test) {
    const out = []
    for (let f = test; f; f = result.via.get(f)) out.push(f)
    return [...out, `(changed: ${result.seedOf.get(out[out.length - 1])})`]
}

// A native patch past execFileSync's 1 MB default buffer (#1260): a scratch repo
// whose one commit rewrites a 3 MB source file, read through diffHunks whole.
function largeDiff(fail) {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "affected-large-diff-"))
    try {
        const g = (...a) => gitIn(repo, "-c", "user.name=self-check", "-c", "user.email=self-check@localhost", "-c", "commit.gpgsign=false", ...a)
        g("init", "-q")
        // `made-by-test`: the machine's cleaner may delete this repo if a killed run leaves it.
        fs.writeFileSync(path.join(repo, ".git", "made-by-test"), "")
        fs.mkdirSync(path.join(repo, "src"))
        const file = path.join(repo, "src", "Large.cpp")
        const rows = (word) => Array.from({ length: 60000 }, (_, i) => `int ${word}Value${i} = ${i};`).join("\n") + "\n"
        fs.writeFileSync(file, rows("Before"))
        g("add", "-A")
        g("commit", "-q", "-m", "before")
        fs.writeFileSync(file, rows("After"))
        g("commit", "-q", "-am", "after")
        const bytes = Buffer.byteLength(g("diff", "-U0", "--no-color", "HEAD~1", "HEAD", "--", "src"))
        if (bytes <= 1024 * 1024) fail.push(`the large-diff case made a patch of only ${bytes} bytes, not past 1 MB`)
        const hunks = diffHunks("HEAD~1", "HEAD", repo).get("src/Large.cpp")
        if (!hunks || !hunks.symbols.has("AfterValue59999")) fail.push("a patch past 1 MB is read whole: src/Large.cpp's last changed symbol not found")
    } catch (e) {
        fail.push(`a patch past 1 MB is read whole: ${String(e.message ?? e).split("\n")[0]}`)
    } finally {
        fs.rmSync(repo, { recursive: true, force: true })
    }
}

// --self-check (a gate, scripts/run-gates.mjs): each rule on a graph built for it,
// then the real graph: the suite registers its files, and a leaf test selects itself alone.
function selfCheck() {
    const fail = []
    const expect = (what, got, want) => {
        const g = JSON.stringify([...got].sort()), w = JSON.stringify([...want].sort())
        if (g !== w) fail.push(`${what}: got ${g}, want ${w}`)
    }
    const hubImporters = Array.from({ length: HUB_FAN_IN + 1 }, (_, i) => `tests/h${i}.test.tsx`)
    const graph = {
        "tests/index.tsx": ["tests/a.test.tsx", "tests/b.test.tsx", "tests/n.test.tsx", "tests/d.test.tsx", "tests/c.test.tsx", ...hubImporters],
        "tests/c.test.tsx": [],
        "tests/a.test.tsx": ["src/leaf.ts"],
        "tests/b.test.tsx": ["src/mid.ts"],
        "tests/n.test.tsx": [],
        "tests/d.test.tsx": [],
        "src/mid.ts": ["src/leaf.ts", "src/hub.ts"],
        "src/leaf.ts": [],
        "src/hub.ts": ["src/node/definition.ts"],
        "src/node/definition.ts": [],
        ...Object.fromEntries(hubImporters.map((t) => [t, ["src/hub.ts"]])),
    }
    const texts = {
        "src/node/definition.ts": 'export const d = {\n    type: "widget",\n}',
        "tests/n.test.tsx": 'createNode("widget")',
        "tests/d.test.tsx": 'load("fixtures/table.json")',
        "tests/c.test.tsx": "// Every node type.\r\n// @census nodes\r\n",
    }
    const read = (f) => {
        if (f === "tests/gone.test.tsx") throw new Error("ENOENT")
        return texts[f] ?? ""
    }
    const run = (changed) => select(changed, graph, new Map(), null, read)
    expect("a leaf reaches its importers, transitively", run(["js/src/leaf.ts"]).files, ["tests/a.test.tsx", "tests/b.test.tsx"])
    expect("a walk never passes a hub", run(["js/src/node/definition.ts"]).files, ["tests/n.test.tsx"])
    if (run(["js/src/hub.ts"]).files.length !== HUB_FAN_IN + 2) fail.push(`a changed hub selects its ${HUB_FAN_IN + 1} test importers and mid's: got ${run(["js/src/hub.ts"]).files.length}`)
    expect("a node type selects the files that name its id", run(["js/src/node/definition.ts"]).files, ["tests/n.test.tsx"])
    const definition = "js/src/node/definition.ts"
    const census = select([definition], graph, new Map(), null, read, [{ id: "widget", file: definition }])
    expect("a new node type selects the census tests as well", census.files, ["tests/c.test.tsx", "tests/n.test.tsx"])
    if (!chain(census, "tests/c.test.tsx").join(" ").includes('node type "widget"')) fail.push(`--why names the new node type: got ${chain(census, "tests/c.test.tsx")}`)
    const old = new Map([["kept", "a.ts"], ["moved", "a.ts"], ["gone", "a.ts"]])
    const now = new Map([["kept", "a.ts"], ["moved", "b.ts"], ["added", "b.ts"]])
    expect("a type added or removed is a change, one that moved is not", typesChanged(old, now, ["a.ts", "b.ts"]).map((t) => t.id), ["added", "gone"])
    expect("a type in a file outside the change is not", typesChanged(old, now, ["a.ts"]).map((t) => t.id), ["gone"])
    const [namedUser, otherUser, appUser] = hubImporters
    const barrelGraph = {
        "tests/index.tsx": hubImporters,
        ...Object.fromEntries(hubImporters.map((file) => [file, ["src/controls.ts"]])),
        [appUser]: ["src/panel.ts"],
        "src/panel.ts": ["src/controls.ts"],
        "src/controls.ts": ["src/slider.ts", "src/button.ts"],
        "src/slider.ts": [],
        "src/button.ts": [],
    }
    const barrelTexts = {
        "src/controls.ts": 'export { Slider as Knob } from "./slider"\nexport { Button } from "./button"',
        [namedUser]: 'import { Knob as Slider } from "../src/controls"',
        [otherUser]: 'import { Button } from "../src/controls"',
        "src/panel.ts": 'import { Knob } from "./controls"',
    }
    expect("a hub re-export selects its named test consumer without opening the app's fan-in",
        select(["js/src/slider.ts"], barrelGraph, new Map(), null, (f) => barrelTexts[f] ?? "").files, [namedUser])
    const helperGraph = {
        "tests/index.tsx": hubImporters,
        ...Object.fromEntries(hubImporters.map(file => [file, ["tests/helpers.ts"]])),
        "tests/helpers.ts": ["tests/tiles.ts"],
        "tests/tiles.ts": [],
    }
    const helperTexts = {
        "tests/tiles.ts": 'export const tiles = list("assets/tiles")',
        "tests/helpers.ts": 'export { tiles } from "./tiles"',
        [namedUser]: 'import { tiles } from "./helpers"',
        [otherUser]: 'import { other } from "./helpers"',
    }
    expect("an asset in a shared helper selects only its named consumer",
        select(["assets/tiles/stone.png"], helperGraph, null, null, f => helperTexts[f] ?? "").files, [namedUser])
    expect("a changed test file selects itself", run(["js/tests/n.test.tsx"]).files, ["tests/n.test.tsx"])
    expect("an added test file not yet registered selects itself", run(["js/tests/new.test.tsx"]).files, ["tests/new.test.tsx"])
    expect("a deleted test file is not selected", run(["js/tests/gone.test.tsx", "js/tests/n.test.tsx"]).files, ["tests/n.test.tsx"])
    expect("a data file selects the files that name it", run(["js/tests/fixtures/table.json"]).files, ["tests/d.test.tsx"])
    const assetGraph = {
        ...graph,
        "tests/a.test.tsx": ["tests/helper.ts"],
        "tests/helper.ts": [],
        "tests/unused.ts": [],
    }
    const assetTexts = {
        "tests/helper.ts": 'read("assets/tiles/" + name)',
        "tests/b.test.tsx": 'load("stone.png")',
        "tests/c.test.tsx": 'list("assets/tiles-old")',
        "tests/d.test.tsx": "getMalBrushPresets(registry)",
        "tests/n.test.tsx": "getMalSingleton()",
        "tests/unused.ts": 'read("assets/other/lost.png")',
        [namedUser]: "loadMal()",
    }
    const assets = (...paths) => select(paths, assetGraph, null, null, f => assetTexts[f] ?? "")
    const lost = "assets/other/lost.png"
    const mixed = assets("assets/tiles/stone.png", lost)
    expect("an asset reaches a filename and a folder in a helper", mixed.files, ["tests/a.test.tsx", "tests/b.test.tsx"])
    if (mixed.reasons.length !== 1 || !mixed.reasons[0].includes(lost)) fail.push("name only the asset that reaches no test")
    for (const file of ["assets/brush-shapes/tip.png", "assets/brush-grains/grain.png", "assets/mal/library.mage"]) {
        expect(file + " reaches the library readers", assets(file).files, ["tests/d.test.tsx", "tests/n.test.tsx", namedUser])
    }
    if (run(["js/build.js"]).mode !== "all") fail.push("the JS build must select everything (mode all)")
    const docs = run(["docs/a.md", "scripts/x.mjs"])
    if (docs.mode !== "none" || !docs.gates) fail.push(`docs and scripts select no test and run the gates: got ${docs.mode}, gates ${docs.gates}`)
    if (run(["js/tests/n.test.tsx"]).gates !== true) fail.push("a run with test files runs the gates")
    largeDiff(fail)

    const real = loadGraph()
    const registered = (real["tests/index.tsx"] ?? []).filter(isTestFile).length
    if (registered < 1000) fail.push(`the real graph registers ${registered} test files: tests/index.tsx not read?`)
    const leaf = select(["js/tests/stroke-coordinator-settle.test.tsx"], real)
    const charcoal = select(["assets/brush-shapes/charcoal_1.png"], real)
    const icon = select(["assets/windows/Magerie.ico"], real)
    for (const test of ["tests/dab-oracle.test.tsx", "tests/mal-brush-live-tip.test.tsx"]) {
        if (!charcoal.files.includes(test)) fail.push(`#1524: charcoal_1.png must select ${test}`)
        if (icon.files.includes(test)) fail.push(`#1524: Magerie.ico must skip ${test}`)
    }
    expect("a real leaf test selects itself alone", leaf.files, ["tests/stroke-coordinator-settle.test.tsx"])
    const sliderCommit = select([
        "js/src/components/Slider.tsx", "js/src/components/VerticalSlider.tsx",
        "js/tests/slider.test.tsx", "js/tests/vertical-slider.test.tsx",
    ], real)
    if (!sliderCommit.files.includes("tests/number-drag-pins.test.tsx")) {
        fail.push("the #1421 change (98e61d06f) must select number-drag-pins through the components barrel")
    }
    const types = declaredTypes()
    if (types.size < 100 || types.get("makeItTile") !== "js/src/nodes/filters/makeItTile/definition.ts") fail.push(`the node types declared under js/src/nodes: ${types.size} read, makeItTile in ${types.get("makeItTile")}`)
    // Neither test names a type written tomorrow. Make It Tile's merge
    // (b77680cf4) turned both red on main, its own affected run green (#1440).
    const fresh = "js/src/nodes/filters/brandNew/definition.ts"
    const added = select([fresh], real, new Map(), null, undefined, [{ id: "brandNew", file: fresh }]).files
    for (const test of ["tests/port-follows.test.tsx", "tests/port-labels.test.tsx"]) {
        if (!added.includes(test)) fail.push(`a new node type must select ${test} (its // @census nodes line)`)
    }
    if (fail.length > 0) {
        console.error("✗ affected-tests self-check:\n  " + fail.join("\n  "))
        process.exit(1)
    }
    console.log(`✓ affected-tests: every rule holds; the real graph registers ${registered} test files`)
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
if (isMain && process.argv.includes("--self-check")) {
    selfCheck()
} else if (isMain) {
    const arg = (name) => { const i = process.argv.indexOf(name); return i === -1 ? null : process.argv[i + 1] }
    const listed = arg("--files")
    const changed = listed ? listed.split(",").map((s) => s.trim()).filter(Boolean) : changedFiles(arg("--base") ?? "origin/main")
    const base = arg("--base") ?? "origin/main"
    const mergeBase = git("merge-base", "HEAD", base)
    const nodeTypes = changed.some((f) => f.startsWith("js/src/nodes/")) ? typesChanged(declaredTypes(mergeBase), declaredTypes(), changed) : []
    const result = select(changed, loadGraph(), null, listed ? null : diffHunks(mergeBase), undefined, nodeTypes)
    const why = arg("--why")
    for (const reason of result.reasons) console.error(`affected: ${reason}`)
    if (why) {
        const test = why.replace(/^js\//, "").replace(/^(?!tests\/)/, "tests/")
        console.log(result.via.has(test) ? chain(result, test).join("\n  <- ") : `${test} is not selected`)
    } else if (process.argv.includes("--shell")) {
        // For test.sh / test.ps1: KEY=value lines, values without spaces or quotes.
        console.log(`AFFECTED_MODE=${result.mode}`)
        console.log(`AFFECTED_GATES=${result.gates ? 1 : 0}`)
        console.log(`AFFECTED_COUNT=${result.files.length}`)
        console.log(`AFFECTED_FILES=${result.files.map((f) => path.basename(f).replace(/\.tsx?$/, "")).join(",")}`)
    } else if (process.argv.includes("--json")) {
        console.log(JSON.stringify({ mode: result.mode, files: result.files, reasons: result.reasons, gates: result.gates, changed }, null, 2))
    } else {
        console.log(result.mode === "all" ? "ALL" : result.mode === "none" ? "NONE" : result.files.map((f) => path.basename(f)).join(","))
    }
}
