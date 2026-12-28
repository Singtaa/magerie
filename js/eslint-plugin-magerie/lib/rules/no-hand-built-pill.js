"use strict"

// no-hand-built-pill — a key / count pill renders through Keycap (keycap/),
// never a hand-built View + background + radius + padding around a short
// label. Six hand-built pills drifted apart for months, each spaced by eye
// (and several tuned around a text-engine bug that dropped "⌘" labels 2 pt;
// fixed 2026-09-23). Keycap owns the geometry: a fixed height per size with
// the label centered. See js/src/keycap/README.md.
//
// Flags two shapes:
//   <View style={{ backgroundColor, borderRadius, padding* | height }}>
//       <Text>{short}</Text>
//   </View>
//   <Text style={{ backgroundColor, backgroundRadius }}>{short}</Text>
// where the View's only child is one Text, and "short" is a single
// expression or at most SHORT_TEXT characters of literal text.
//
// Not pills, so not flagged: a View with an on* handler (a button), a fixed
// width (a sized container), a literal height over MAX_PILL_HEIGHT, or a
// literal vertical padding of BLOCK_PADDING or more (a block, a bar). A
// floating readout or toast that is deliberately not a Keycap says so with
// an eslint-disable-next-line and its reason. Only INLINE style objects are
// read: a style built elsewhere is out of reach of a syntax rule. Long text
// with a segment background is the sanctioned inline-highlight pattern
// (docs/ui-guidelines.md), not a pill.

const SHORT_TEXT = 12
const MAX_PILL_HEIGHT = 24
const BLOCK_PADDING = 8
const PADDING_KEY = /^(padding|paddingHorizontal|paddingVertical|paddingTop|paddingBottom|paddingLeft|paddingRight|height)$/

/** Property name -> value node, over the inline style object(s) of a JSX element. */
function inlineStyle(openingElement) {
    const keys = new Map()
    for (const attr of openingElement.attributes) {
        if (attr.type !== "JSXAttribute" || attr.name.name !== "style") continue
        if (!attr.value || attr.value.type !== "JSXExpressionContainer") continue
        const expr = attr.value.expression
        const objects = expr.type === "ObjectExpression" ? [expr]
            : expr.type === "ArrayExpression" ? expr.elements.filter(e => e && e.type === "ObjectExpression")
                : []
        for (const obj of objects) {
            for (const p of obj.properties) {
                if (p.type !== "Property" || p.computed) continue
                const name = p.key.type === "Identifier" ? p.key.name
                    : p.key.type === "Literal" ? String(p.key.value) : null
                if (name) keys.set(name, p.value)
            }
        }
    }
    return keys
}

/** A numeric-literal style value, or null when it is computed. */
function num(style, name) {
    const v = style.get(name)
    return v && v.type === "Literal" && typeof v.value === "number" ? v.value : null
}

/** True when the element carries an event handler (onPress, onPointerDown...). */
function hasHandler(openingElement) {
    return openingElement.attributes.some(a =>
        a.type === "JSXAttribute" && a.name.type === "JSXIdentifier" && /^on[A-Z]/.test(a.name.name))
}

function nameOf(el) {
    const n = el.openingElement.name
    return n.type === "JSXIdentifier" ? n.name : null
}

/** Non-whitespace children of a JSX element. */
function realChildren(el) {
    return el.children.filter(c => !(c.type === "JSXText" && c.value.trim() === ""))
}

/** True when a Text's content is a short label: one expression, or short literal text. */
function isShortLabel(textEl) {
    const kids = realChildren(textEl)
    if (kids.length === 0) return false
    if (kids.every(k => k.type === "JSXText")) {
        return kids.map(k => k.value).join("").trim().length <= SHORT_TEXT
    }
    return kids.length === 1 && kids[0].type === "JSXExpressionContainer"
}

/** A View that is a sized container, a button or a block, not a pill. */
function isNotAPill(node, style) {
    if (hasHandler(node.openingElement) || style.has("width")) return true
    const h = num(style, "height")
    if (h !== null && h > MAX_PILL_HEIGHT) return true
    for (const k of ["padding", "paddingVertical", "paddingTop", "paddingBottom"]) {
        const v = num(style, k)
        if (v !== null && v >= BLOCK_PADDING) return true
    }
    return false
}

module.exports = {
    meta: {
        type: "suggestion",
        docs: {
            description: "disallow hand-built key / count pills; render them through Keycap",
        },
        schema: [],
        messages: {
            handBuiltPill:
                "Hand-built pill (background + radius + padding around a short label). Use Keycap " +
                "(components/ or keycap/): it owns the height and centering. (js/src/keycap/README.md)",
        },
    },

    create(context) {
        return {
            JSXElement(node) {
                const name = nameOf(node)
                if (name === "View") {
                    const style = inlineStyle(node.openingElement)
                    if (!style.has("backgroundColor") || !style.has("borderRadius")) return
                    if (![...style.keys()].some(k => PADDING_KEY.test(k))) return
                    if (isNotAPill(node, style)) return
                    const kids = realChildren(node)
                    if (kids.length !== 1 || kids[0].type !== "JSXElement") return
                    const childName = nameOf(kids[0])
                    if (childName !== "Text" && childName !== "BodyText") return
                    if (!isShortLabel(kids[0])) return
                    context.report({ node: node.openingElement, messageId: "handBuiltPill" })
                    return
                }
                if (name === "Text" || name === "BodyText") {
                    const style = inlineStyle(node.openingElement)
                    if (!style.has("backgroundColor") || !style.has("backgroundRadius")) return
                    if (!isShortLabel(node)) return
                    context.report({ node: node.openingElement, messageId: "handBuiltPill" })
                }
            },
        }
    },
}
