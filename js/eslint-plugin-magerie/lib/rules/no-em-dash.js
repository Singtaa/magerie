"use strict"

// no-em-dash - flag an em dash (U+2014) in a string literal, template text
// or JSX text. These are the strings a user can read (tooltips, dialogs,
// MCP tool descriptions an agent reads), and the owner's rule is no em
// dashes anywhere. Comments are not
// checked here.
//
// The fix writes " - " for a spaced dash and "-" otherwise; prefer
// rewording with a colon, a comma or a period where that reads better.

const EM_DASH = "—"

function replaceDashes(text) {
    return text.replace(/ — /g, " - ").replace(/—/g, "-")
}

module.exports = {
    meta: {
        type: "suggestion",
        fixable: "code",
        docs: {
            description: "disallow em dashes in string literals, template text and JSX text",
        },
        schema: [],
        messages: {
            emDash: "Em dash in a string a user can read: use a colon, a comma, a period or a plain hyphen.",
        },
    },

    create(context) {
        const source = context.getSourceCode()

        function report(node) {
            context.report({
                node,
                messageId: "emDash",
                fix: (fixer) => fixer.replaceText(node, replaceDashes(source.getText(node))),
            })
        }

        return {
            Literal(node) {
                if (typeof node.value === "string" && node.value.includes(EM_DASH)) report(node)
            },
            TemplateElement(node) {
                if (node.value.raw.includes(EM_DASH)) report(node)
            },
            JSXText(node) {
                if (node.value.includes(EM_DASH)) report(node)
            },
        }
    },
}
