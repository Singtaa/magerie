// source-comments.mjs: code tokens and comment lines of a source file, any
// language the repo writes: TS/JS (the TypeScript parser), C, C++, ObjC,
// Metal, HLSL (lexC), shell and PowerShell (whole-line # comments); and the
// comment-only verdict between two trees. Used by comment-only-diff.mjs,
// check-comment-hygiene.mjs and gate-plan.mjs.

import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
let ts = null
const typescript = () => ts ??= createRequire(join(ROOT, "js/package.json"))("typescript")

export const isCFamily = f => /\.(c|cc|cpp|cxx|h|hh|hpp|m|mm|metal|hlsl)$/.test(f)
export const isScript = f => /\.(ts|tsx|mjs|cjs|js)$/.test(f)
export const isShell = f => /\.(sh|ps1)$/.test(f)

// Longest first: `+ +` joined into `++` must change the stream.
const PUNCT = [">>=", "<<=", "<=>", "->*", "...", "::", "->", "++", "--", "<<", ">>", "<=", ">=", "==", "!=",
    "&&", "||", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "##", ".*"]

/** C-family lexer: tokens with their offsets, and comment spans. A splice
 *  (backslash-newline) is whitespace in code but continues a // comment
 *  (translation phase 2). Literals stay verbatim, raw strings included:
 *  shader source in a string is code. Numbers take digit separators. */
export function lexC(src) {
    const tokens = [], starts = [], comments = [], n = src.length
    const splice = i => src[i] !== "\\" ? 0 : src[i + 1] === "\n" ? 2 : src[i + 1] === "\r" && src[i + 2] === "\n" ? 3 : 0
    const idChar = c => c !== undefined && /[A-Za-z0-9_$]/.test(c)
    const push = (i, e) => { tokens.push(src.slice(i, e)); starts.push(i); return e }
    let i = 0
    while (i < n) {
        const c = src[i], s = splice(i)
        if (s) { i += s; continue }
        if (/\s/.test(c)) { i++; continue }
        if (c === "/" && src[i + 1] === "/") {
            let e = i + 2
            while (e < n && src[e] !== "\n") e += splice(e) || 1
            comments.push([i, e]); i = e; continue
        }
        if (c === "/" && src[i + 1] === "*") {
            const e = src.indexOf("*/", i + 2), end = e < 0 ? n : e + 2
            comments.push([i, end]); i = end; continue
        }
        const lit = idChar(src[i - 1]) ? null : /^(?:u8|u|U|L)?(?:R"([^()\\\s]{0,16})\(|["'])/.exec(src.slice(i, i + 24))
        if (lit) {
            let end
            if (lit[1] !== undefined) {
                const e = src.indexOf(`)${lit[1]}"`, i + lit[0].length)
                end = e < 0 ? n : e + lit[1].length + 2
            } else {
                const q = lit[0].at(-1)
                end = i + lit[0].length
                while (end < n && src[end] !== q && src[end] !== "\n") end += src[end] === "\\" ? 2 : 1
                end++
            }
            i = push(i, end); continue
        }
        if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
            let e = i + 1
            while (e < n) {
                if (/[eEpP]/.test(src[e]) && /[+-]/.test(src[e + 1] ?? "")) e += 2
                else if (/[0-9A-Za-z_.]/.test(src[e])) e++
                else if (src[e] === "'" && /[0-9A-Za-z_]/.test(src[e + 1] ?? "")) e += 2
                else break
            }
            i = push(i, e); continue
        }
        if (idChar(c)) { let e = i + 1; while (idChar(src[e])) e++; i = push(i, e); continue }
        const p = PUNCT.find(t => src.startsWith(t, i)) ?? c
        i = push(i, i + p.length)
    }
    return { tokens, starts, comments }
}

function lexScript(src, file) {
    const t = typescript()
    const kind = file.endsWith(".tsx") ? t.ScriptKind.TSX : file.endsWith(".ts") ? t.ScriptKind.TS : t.ScriptKind.JS
    const sf = t.createSourceFile(file, src, t.ScriptTarget.Latest, false, kind)
    const starts = [], comments = [], seen = new Set()
    const take = rs => rs?.forEach(r => { if (!seen.has(r.pos)) { seen.add(r.pos); comments.push([r.pos, r.end]) } })
    const walk = node => {
        if (node.kind >= t.SyntaxKind.FirstJSDocNode && node.kind <= t.SyntaxKind.LastJSDocNode) return
        take(t.getLeadingCommentRanges(src, node.pos))
        if (node.getChildCount(sf) > 0) { node.getChildren(sf).forEach(walk); return }
        take(t.getTrailingCommentRanges(src, node.end))
        if (node.kind !== t.SyntaxKind.EndOfFileToken && node.end > node.getStart(sf)) starts.push(node.getStart(sf))
    }
    walk(sf)
    comments.sort((a, b) => a[0] - b[0])
    return { starts, comments }
}

const lineStarts = src => { const out = [0]; for (let i = 0; i < src.length; i++) if (src[i] === "\n") out.push(i + 1); return out }
const lineOf = (ls, pos) => { let lo = 0, hi = ls.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ls[m] <= pos) lo = m; else hi = m - 1 } return lo }

/** One entry per physical line of every comment: `line` (1-based), `text`
 *  with the markers stripped, `whole` when the line holds no code. Shell and
 *  PowerShell: whole-line `#` comments and `<# #>` blocks only. */
export function fileComments(file, src) {
    const out = []
    if (isShell(file)) {
        let inBlock = false
        src.split("\n").forEach((raw, i) => {
            const l = raw.trim()
            if (inBlock || l.startsWith("<#")) {
                inBlock = !l.includes("#>")
                out.push({ line: i + 1, text: l.replace(/^<#/, "").replace(/#>$/, "").trim(), whole: true })
            } else if (l.startsWith("#") && !l.startsWith("#!")) out.push({ line: i + 1, text: l.slice(1).trim(), whole: true })
        })
        return out
    }
    const { starts, comments } = isCFamily(file) ? lexC(src) : lexScript(src, file)
    const ls = lineStarts(src)
    const code = new Set(starts.map(s => lineOf(ls, s)))
    for (const [s, e] of comments) {
        const first = lineOf(ls, s)
        src.slice(s, e).split("\n").forEach((seg, k) => {
            let text = seg.trim()
            if (text.startsWith("//")) text = text.replace(/^\/\/+/, "")
            else {
                if (k === 0) text = text.replace(/^\/\*+/, "")
                text = text.replace(/\*\/$/, "").replace(/^\*(?!\/)/, "")
            }
            out.push({ line: first + k + 1, text: text.trim(), whole: !code.has(first + k) })
        })
    }
    return out
}

/** Code tokens, comments and whitespace skipped: TS/JS through the parser
 *  (JSDoc and empty JSX comment containers dropped), C-family through lexC. */
export function codeTokens(src, file) {
    if (isCFamily(file)) return lexC(src).tokens
    const t = typescript()
    const kind = file.endsWith(".tsx") ? t.ScriptKind.TSX : file.endsWith(".ts") ? t.ScriptKind.TS : t.ScriptKind.JS
    const sf = t.createSourceFile(file, src, t.ScriptTarget.Latest, false, kind)
    const out = []
    const walk = n => {
        if (n.kind >= t.SyntaxKind.FirstJSDocNode && n.kind <= t.SyntaxKind.LastJSDocNode) return
        // Deleting a JSX comment also merges the newline-only text around it, which JSX discards.
        if (n.kind === t.SyntaxKind.JsxExpression && !n.expression && !n.dotDotDotToken) return
        if (n.kind === t.SyntaxKind.JsxText && /^\s*$/.test(n.text) && n.text.includes("\n")) return
        if (n.getChildCount(sf) === 0) {
            if (n.kind !== t.SyntaxKind.EndOfFileToken) out.push(`${t.SyntaxKind[n.kind]} ${n.getText(sf)}`)
        } else n.getChildren(sf).forEach(walk)
    }
    walk(sf)
    return out
}

// Comments that steer a tool (eslint, tsc, shader-twin, clang-tidy, ...). An
// eslint reason after " -- " and a @deprecated note may change.
const DIRECTIVE = /(eslint-[a-z-]+|@ts-[a-z-]+|@deprecated|shader-twin: ok|@js-twin\s+\S+|prettier-ignore|@__PURE__|\/\/\/ <reference[^>]*>|NOLINT[A-Z]*|clang-format (?:on|off)|IWYU pragma)[^\n]*/g
export function directives(src) {
    return [...src.matchAll(DIRECTIVE)].map(m => m[0].split(" -- ")[0].replace(/\s*\*\/.*$/, "").trim().replace(/^@deprecated.*/, "@deprecated"))
}

// stderr piped: an added file's `git show base:file` fails by design (ADDED),
// and the thrown error still carries git's message for a caller that doesn't catch.
const git = (...a) => execFileSync("git", a, { cwd: ROOT, maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] }).toString()

/** For each source file that differs between `base` and `tree` (a ref; null
 *  = the working tree) under `paths`: { file, verdict, detail }. verdict "ok"
 *  when the code is unchanged, else ADDED, DELETED, DIRECTIVE (a directive
 *  comment moved), LINE (a C-family added line with a non-ASCII byte, which
 *  MSVC without /utf-8 misreads, or a // ending in a backslash) or CODE. */
export function commentOnlyVerdicts(base, tree = null, paths = []) {
    const range = tree ? [base, tree] : [base]
    const read = f => tree ? git("show", `${tree}:${f}`) : readText(join(ROOT, f))
    const exists = f => tree ? git("ls-tree", "--name-only", tree, "--", f).trim() === f : existsSync(join(ROOT, f))
    const out = []
    for (const file of git("diff", "--name-only", ...range, "--", ...paths).split("\n").filter(f => isScript(f) || isCFamily(f))) {
        if (!exists(file)) { out.push({ file, verdict: "DELETED" }); continue }
        let before
        try { before = git("show", `${base}:${file}`) } catch { out.push({ file, verdict: "ADDED" }); continue }
        const now = read(file)
        const da = directives(before), db = directives(now)
        if (da.join("\n") !== db.join("\n")) {
            const j = da.findIndex((d, k) => d !== db[k])
            out.push({ file, verdict: "DIRECTIVE", detail: `${base} ${JSON.stringify(da[j === -1 ? db.length : j])} vs now ${JSON.stringify(db[j === -1 ? da.length : j])}` })
            continue
        }
        if (isCFamily(file)) {
            const added = git("diff", "-U0", ...range, "--", file).split("\n").filter(l => l.startsWith("+") && !l.startsWith("+++"))
            const nonAscii = added.find(l => /[^\x00-\x7F]/.test(l)), spliced = added.find(l => l.includes("//") && /\\\s*$/.test(l))
            if (nonAscii || spliced) {
                out.push({ file, verdict: "LINE", detail: `${nonAscii ? "non-ASCII" : "comment ends in a backslash"}: ${JSON.stringify((nonAscii ?? spliced).slice(1, 100))}` })
                continue
            }
        }
        const a = codeTokens(before, file), b = codeTokens(now, file)
        let i = 0
        while (i < a.length && i < b.length && a[i] === b[i]) i++
        out.push(i === a.length && i === b.length ? { file, verdict: "ok" } : { file, verdict: "CODE", detail: `token ${i}, ${base} ${JSON.stringify(a[i])} vs now ${JSON.stringify(b[i])}` })
    }
    return out
}
