"use strict"

// no-dead-switch: a Switch takes a click only with `onPressSelf`; without
// it the Switch is a bare pill and its row's onPress does the flipping
// (components/Switch.tsx). A Switch with neither is dead to the pointer:
// the image planes' Flip shipped that way (14 Nov 2026), and its tests set
// the param, so nothing clicked it.
//
// Flags a <Switch> with no `onPressSelf` and no `disabled` whose parent JSX
// element has no `onPress`. Fix: add `onPressSelf`, or put it in a row with
// `onPress` (NodeParamRow, SettingsRow).

function attr(openingElement, name) {
    return openingElement.attributes.some(a => a.type === "JSXAttribute" && a.name.type === "JSXIdentifier" && a.name.name === name)
}

/** The nearest JSX element above this one, through fragments, {..}, && and ?:. */
function parentElement(node) {
    let p = node.parent
    while (p) {
        if (p.type === "JSXElement") return p
        if (p.type === "JSXFragment" || p.type === "JSXExpressionContainer" || p.type === "LogicalExpression" || p.type === "ConditionalExpression") { p = p.parent; continue }
        return null
    }
    return null
}

module.exports = {
    meta: {
        type: "problem",
        docs: { description: "A Switch must take a click: onPressSelf, or a parent with onPress" },
        schema: [],
        messages: {
            dead: "This Switch takes no click: add onPressSelf, or put it in a row with onPress (NodeParamRow, SettingsRow).",
        },
    },
    create(context) {
        return {
            JSXElement(node) {
                const open = node.openingElement
                if (open.name.type !== "JSXIdentifier" || open.name.name !== "Switch") return
                if (attr(open, "onPressSelf") || attr(open, "disabled")) return
                const parent = parentElement(node)
                if (parent && attr(parent.openingElement, "onPress")) return
                context.report({ node: open, messageId: "dead" })
            },
        }
    },
}
