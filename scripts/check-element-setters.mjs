#!/usr/bin/env node
// check-element-setters.mjs — element setters mark the frame (#760 phase 2).
//
// A frame is redrawn when something marks it dirty. Before #760 phase 2 most
// native element setters marked nothing and relied on whatever woke the frame
// (a timer, input, a reconciler commit) to raise a blanket flag, so a setter
// called from anywhere else (gesture code mutating native elements, the Frame
// playback lane, native code) left a stale frame, and no test can see that:
// tests force a render before they read pixels. Phase 4 drops the blanket
// flags, which is only safe while every setter reports its own change.
//
// Checks every `Set*` / `Clear*` member function defined in
// src/core/elements/*.{h,cpp} (inline in the class or out of line), and the
// selection mutators JS bindings call besides them (`SelectAll`, the
// `Handle*Click` / `Handle*Drag*` family, #1116). Its body
// must do one of:
//   - mark the frame: SetPainted( (Element.h: assign + mark only on change)
//     or MarkRenderDirty(;
//   - dirty Yoga, which App::Update lays out and redraws: a YGNode* call or
//     the text elements' MarkDirty(;
//   - InvalidateTessellation( (Path / Icon: it marks the frame);
//   - delegate to another Set* / Clear* (the delegate is checked itself).
// Or the setter is listed in NOT_PAINTED below with the reason nothing it
// changes is drawn. Static setters (engine and hook installers) are skipped.

// Modes:
//   node scripts/check-element-setters.mjs            report (always exit 0)
//   node scripts/check-element-setters.mjs --check    gate: exit 1 on any hit

import { readdirSync, readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { readText } from "./read-text.mjs"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const DIR = join(ROOT, "src", "core", "elements")
const CHECK = process.argv.includes("--check")

// Setters whose state is never drawn. Key: "Class::Name" (or "*::Name" for a
// name that means the same on every class).
const NOT_PAINTED = {
    "Element::SetPosition": "layout: absolute <-> fixed moves the rects, which mark themselves",
    "MeshViewElement::SetSnap": "the magnet: read by the next gizmo drag, which repaints as it moves",
    "MeshViewElement::SetFrameInsets": "read by the next F or A, which repaints as it frames",
    "MeshViewElement::ClearTyped": "the typed digits: JS draws them (MeshReadout) from the typed action it sends",
    "Element::HandleClick": "event dispatch to the onClick handler",
    "TextElement::HandleSelectDragStart": "the drag flag and its anchor: the move draws",
    "TextElement::HandleSelectDragEnd": "the drag flag",
    "TextInputElement::HandleDragStart": "the drag flag",
    "TextInputElement::HandleDragEnd": "the drag flag",
    "*::SetOnClick": "event handler",
    "*::SetOnMouseEnter": "event handler",
    "*::SetOnMouseLeave": "event handler",
    "*::SetOnPointerDown": "event handler",
    "*::SetOnPointerMove": "event handler",
    "*::SetOnPointerMoveCapture": "event handler",
    "*::SetOnPointerDownCapture": "event handler",
    "*::SetOnPointerUp": "event handler",
    "*::SetOnPointerCancel": "event handler",
    "*::SetOnPointerEnter": "event handler",
    "*::SetOnPointerLeave": "event handler",
    "*::SetOnLostPointerCapture": "event handler",
    "*::SetOnKeyDown": "event handler",
    "*::SetOnKeyUp": "event handler",
    "*::SetOnScroll": "event handler",
    "*::SetOnMagnify": "event handler",
    "*::SetOnLayout": "event handler",
    "*::SetOnChange": "event handler",
    "*::SetOnAction": "event handler",
    "*::SetOnFocus": "event handler",
    "*::SetOnBlur": "event handler",
    "*::SetHitSlop": "hit-testing only",
    "Element::SetSharedValueRegistry": "lookup table set once at creation",
    "Element::SetEnabled": "input routing only (App::OnPointer)",
    "Element::SetInactive": "read only by snapshotElementTree for the contrast audit (#922 H8)",
    "Element::SetHovered": "hit-testing state; hover visuals mark themselves (MarkHoverDirty)",
    "Element::SetPressed": "hit-testing state, not drawn",
    "Element::SetCursorStyle": "OS cursor, not the scene",
    "Element::SetFocusable": "focus routing only",
    "Element::SetTestId": "test lookup only",
    "Element::SetScrollEnabled": "gates user scroll input; the offset itself is SetScrollOffset",
    "Element::SetWindowDraggable": "window drag region, not drawn",
    "Element::SetPointerEventsNone": "hit-testing only",
    "Element::SetPointerEventsMode": "hit-testing only",
    "IconElement::SetAccessibilityLabel": "not drawn",
    "TextInputElement::SetupMeasureFunc": "Yoga wiring at creation",
    "TextElement::SetupMeasureFunc": "Yoga wiring at creation",
}

/** Strip comments and string literals so braces and calls in them don't count. */
function strip(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "))
        .replace(/\/\/[^\n]*/g, m => " ".repeat(m.length))
        .replace(/"(?:\\.|[^"\\\n])*"/g, m => `"${" ".repeat(Math.max(0, m.length - 2))}"`)
}

/** Body text from the `{` at `open` to its matching `}`. */
function bodyAt(src, open) {
    let depth = 0
    for (let i = open; i < src.length; i++) {
        if (src[i] === "{") depth++
        else if (src[i] === "}" && --depth === 0) return src.slice(open, i + 1)
    }
    return null
}

/** The class a header position sits in (nearest preceding `class X ...{`). */
function classAt(src, pos) {
    const re = /(?<!enum\s+)\bclass\s+(\w+)\s*(?:final\s*)?(?::[^{;]*)?\{/g
    let name = null, m
    while ((m = re.exec(src)) && m.index < pos) name = m[1]
    return name
}

function lineOf(src, pos) {
    return src.slice(0, pos).split("\n").length
}

const MARKS = [/\bSetPainted\s*\(/, /\bMarkRenderDirty\s*\(/, /\bYGNode\w*\s*\(/, /\bMarkDirty\s*\(/, /\bInvalidateTessellation\s*\(/]
const DELEGATES = /\b(?:Set|Clear)[A-Z]\w*\s*\(/

// Dirtying Yoga marks a value Yoga lays out; a member the body assigns beside
// it is drawn as it stands, and a kept picture (#1116) redraws only on a mark
// or a moved rect, which the same layout may not give.
const YOGA = /\bYGNode\w*\s*\(/
const ASSIGNS_MEMBER = /\b_\w+\s*=(?!=)/

function verdict(cls, name, body) {
    const inner = body.slice(1, -1)
    const marks = MARKS.filter(re => re.test(inner))
    if (marks.length === 1 && marks[0] === MARKS[2] && YOGA.test(inner) && ASSIGNS_MEMBER.test(inner)
        && !NOT_PAINTED[`${cls}::${name}`] && !NOT_PAINTED[`*::${name}`]) {
        return "assigns a member beside dirtying Yoga, without marking the frame"
    }
    if (marks.length > 0) return null
    if (DELEGATES.test(inner)) return null
    if (NOT_PAINTED[`${cls}::${name}`] || NOT_PAINTED[`*::${name}`]) return null
    return "changes state without marking the frame"
}

const hits = []
let checked = 0
for (const file of readdirSync(DIR).filter(f => /\.(h|cpp)$/.test(f)).sort()) {
    const raw = readText(join(DIR, file))
    const src = strip(raw)
    if (file.endsWith(".h")) {
        // Inline definitions inside a class: `void SetX(...) ... {`
        const re = /^[ \t]+(static\s+)?(?:virtual\s+)?(?:inline\s+)?(?:void|bool)\s+((?:Set|Clear)[A-Z]\w*|SelectAll|Handle(?:Select)?(?:Click|Drag(?:Start|Move|End)))\s*\(([^;{]*?)\)\s*(?:const\s*)?(?:override\s*)?\{/gm
        let m
        while ((m = re.exec(src))) {
            if (m[1]) continue // static installer
            const cls = classAt(src, m.index)
            if (!cls) continue
            const body = bodyAt(src, m.index + m[0].length - 1)
            if (!body) continue
            checked++
            const why = verdict(cls, m[2], body)
            if (why) hits.push(`src/core/elements/${file}:${lineOf(src, m.index)}: ${cls}::${m[2]} ${why}`)
        }
    } else {
        const re = /^(?:void|bool)\s+(\w+)::((?:Set|Clear)[A-Z]\w*|SelectAll|Handle(?:Select)?(?:Click|Drag(?:Start|Move|End)))\s*\([^)]*\)\s*(?:const\s*)?\{/gm
        let m
        while ((m = re.exec(src))) {
            const body = bodyAt(src, m.index + m[0].length - 1)
            if (!body) continue
            // Static installers defined out of line are declared `static` in the header.
            const header = strip(readFileSyncSafe(join(DIR, file.replace(/\.cpp$/, ".h"))))
            if (new RegExp(`static\\s+\\w+\\s+${m[2]}\\s*\\(`).test(header)) continue
            checked++
            const why = verdict(m[1], m[2], body)
            if (why) hits.push(`src/core/elements/${file}:${lineOf(src, m.index)}: ${m[1]}::${m[2]} ${why}`)
        }
    }
}

function readFileSyncSafe(p) {
    try { return readText(p) } catch { return "" }
}

if (hits.length === 0) {
    console.log(`check-element-setters: OK, ${checked} setters mark the frame or say why not.`)
    process.exit(0)
}
console.log(`check-element-setters: ${hits.length} setter(s) change element state without marking the frame:`)
for (const h of hits) console.log(`  ${h}`)
console.log(`
Fix: a value that is DRAWN goes through SetPainted(_field, value) (Element.h:
assigns, and marks the frame only when the value changed), or calls
MarkRenderDirty() after the change. A LAYOUT value dirties Yoga instead. If
nothing the setter changes is ever drawn, add it to NOT_PAINTED in
scripts/check-element-setters.mjs with the reason. (#760 phase 2)`)
process.exit(CHECK ? 1 : 0)
