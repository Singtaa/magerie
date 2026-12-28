#!/usr/bin/env node
// check-skip-keys.mjs: the skip-baseline gate, read from the source instead of
// a run. A full run holds the skip(reason) tally against
// skip-baseline.<platform>.json (skip-reasons.mjs, #922 M12), so a branch that
// adds a skip the baseline does not hold goes red only at the full run, after
// it was sent. This counts, per held key, the skip sites the branch adds
// against its base and fails when the baseline it carries does not grow with
// them. presend.mjs runs it; a full run measures the real tally.
//
//   node scripts/check-skip-keys.mjs --base <ref> [--root <checkout>] [--platform darwin|win32]
//       --root: the tree to read (presend's merged worktree); default this one.
//
// A site is a call of a skips.ts kind (optIn, pending, platform, ...) with
// literal arguments, in a file that imports it from the framework. What it
// cannot see, the full run still catches: a key built from a template, a
// reason held in a const and skipped from several places, a site in a loop.
// missing(...) keys are not counted: they fire only on a box without the
// capability, and a full run's box has them. `run: `, `not in this run: ` and
// `not built: ` keys are never held (skip-reasons.mjs).

import { execFileSync } from "node:child_process"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"

const args = process.argv.slice(2)
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null }
const ROOT = resolve(option("--root") ?? join(dirname(fileURLToPath(import.meta.url)), ".."))
const ts = createRequire(join(ROOT, "js/package.json"))("typescript")
const base = option("--base")
if (!base) {
    console.error("usage: check-skip-keys.mjs --base <ref> [--root <checkout>] [--platform darwin|win32]")
    process.exit(2)
}
const host = option("--platform") ?? process.platform
const MAC = host !== "win32"
const BASELINE = `scripts/skip-baseline.${MAC ? "mac" : "win"}.json`

const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] })
const show = (rev, path) => { try { return git("show", `${rev}:${path}`) } catch { return "" } }

// The key each kind builds, as js/tests/framework/skips.ts builds it.
const KINDS = {
    missing: a => `missing: ${[...new Set(a)].sort().join("+")}`,
    optIn: a => `opt-in: ${a[0]}`,
    diagnostic: a => `diagnostic: ${a[0]}`,
    notBuilt: a => `not built: ${a[0]}`,
    pending: a => `pending: #${a[0]}`,
    platform: a => `platform: ${a[0]} only`,
    notInRun: a => `not in this run: ${a[0]}`,
    progress: a => `progress: ${a[0]}`,
    runState: a => `run: ${a[0]}`,
}
const counted = key => !/^(missing|run|not in this run|not built): /.test(key)
// A platform skip fires on the OTHER platform: the suite is by design one platform's.
const firesHere = key => key === "platform: windows only" ? MAC : key === "platform: macos only" ? !MAC : true

/** key -> number of literal skip-kind call sites in one file's text. */
function sites(path, text) {
    const out = new Map()
    if (!text) return out
    const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const local = new Map()   // local name -> kind
    for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || !/(^|\/)framework(\/skips)?$/.test(st.moduleSpecifier.text)) continue
        const named = st.importClause?.namedBindings
        if (!named || !ts.isNamedImports(named)) continue
        for (const el of named.elements) {
            const kind = (el.propertyName ?? el.name).text
            if (KINDS[kind]) local.set(el.name.text, kind)
        }
    }
    if (local.size === 0) return out
    const literal = n => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : ts.isNumericLiteral(n) ? n.text : null
    const visit = node => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && local.has(node.expression.text)) {
            const kind = local.get(node.expression.text)
            // missing() takes every argument; the others key on the first.
            const keyed = kind === "missing" ? [...node.arguments] : node.arguments.slice(0, 1)
            const values = keyed.map(literal)
            if (values.length > 0 && values.every(v => v !== null)) {
                const key = KINDS[kind](values)
                out.set(key, (out.get(key) ?? 0) + 1)
            }
        }
        ts.forEachChild(node, visit)
    }
    visit(sf)
    return out
}

const mb = git("merge-base", base, "HEAD").trim()
const changed = git("diff", "--name-only", `${mb}`, "HEAD", "--", "js/tests").split("\n")
    .filter(p => /\.(ts|tsx)$/.test(p) && !p.endsWith("framework/skips.ts"))

const added = new Map()   // key -> { n, files }
for (const path of changed) {
    const before = sites(path, show(mb, path))
    const after = sites(path, show("HEAD", path))
    for (const [key, n] of after) {
        const d = n - (before.get(key) ?? 0)
        if (d <= 0 || !counted(key) || !firesHere(key)) continue
        const a = added.get(key) ?? { n: 0, files: [] }
        a.n += d
        a.files.push(path)
        added.set(key, a)
    }
}

const parse = text => { try { return JSON.parse(text || "{}") } catch { return {} } }
const was = parse(show(mb, BASELINE))
const now = parse(show("HEAD", BASELINE))
const red = []
for (const [key, a] of added) {
    const grew = (now[key] ?? 0) - (was[key] ?? 0)
    if (grew >= a.n) continue
    red.push({ key, ...a, holds: now[key] ?? 0, want: (was[key] ?? 0) + a.n })
}

if (red.length === 0) {
    console.log(`Skip keys: every skip the branch adds is held by ${BASELINE}`)
    process.exit(0)
}
console.log(`✗ ${red.length} skip key(s) the branch adds beyond what ${BASELINE} holds. A full run on the ${MAC ? "Mac" : "Windows box"} goes red on skip-baseline:`)
for (const r of red) console.log(`  "${r.key}": +${r.n} site(s) in ${r.files.join(", ")}; the baseline holds ${r.holds}`)
console.log(`  Fix: in ${BASELINE}, set (a count above what fires is harmless):`)
for (const r of red) console.log(`    "${r.key}": ${r.want}`)
console.log(`  or, after a full run: node scripts/skip-reasons.mjs --update-baseline ${BASELINE}`)
process.exit(1)
