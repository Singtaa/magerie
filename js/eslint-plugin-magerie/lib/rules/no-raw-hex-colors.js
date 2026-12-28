"use strict"

// no-raw-hex-colors — flag hardcoded hex / rgba() color literals in
// color-carrying style properties. The theme system (js/src/theme) is the
// only place raw color values belong; feature code reads tokens
// (useColors/useTheme/createThemedStyles) so a future second theme doesn't
// strand hardcoded values. See docs/ui-guidelines.md#colors and #421.
//
// Scope: property assignments whose key names a color-ish prop
// (color/backgroundColor/borderColor/fill/stroke/...) and whose value is a
// string literal starting with "#" or "rgb("/"rgba(". Everything else
// (icon path data, test assertions, identity palettes) is untouched.
// Legit-exception files are switched off via .eslintrc overrides, not here.

const COLOR_KEY = /(color|Color|background|Background|fill|Fill|stroke|Stroke|tint|Tint|shadow|Shadow|glow|Glow)$/
const COLOR_VALUE = /^(#[0-9a-fA-F]{3,8}|rgba?\()/

module.exports = {
    meta: {
        type: "suggestion",
        docs: {
            description: "disallow hardcoded hex/rgba color literals in style props; use theme tokens",
        },
        schema: [],
        messages: {
            rawColor:
                "Hardcoded color \"{{value}}\" - use a theme token (useColors()/recipe hooks/createThemedStyles). " +
                "If no token fits, extend js/src/theme/tokens.ts rather than inlining. (docs/ui-guidelines.md#colors)",
        },
    },

    create(context) {
        function check(keyName, valueNode) {
            if (!COLOR_KEY.test(keyName)) return
            if (valueNode.type !== "Literal" || typeof valueNode.value !== "string") return
            if (!COLOR_VALUE.test(valueNode.value)) return
            context.report({
                node: valueNode,
                messageId: "rawColor",
                data: { value: valueNode.value },
            })
        }

        return {
            // { backgroundColor: "#3c3c3c" }
            Property(node) {
                if (node.computed) return
                const keyName = node.key.type === "Identifier" ? node.key.name
                    : node.key.type === "Literal" ? String(node.key.value)
                        : null
                if (!keyName) return
                check(keyName, node.value)
            },
            // <Icon color="#fff" />
            JSXAttribute(node) {
                if (node.name.type !== "JSXIdentifier") return
                if (!node.value || node.value.type !== "Literal") return
                check(node.name.name, node.value)
            },
        }
    },
}
