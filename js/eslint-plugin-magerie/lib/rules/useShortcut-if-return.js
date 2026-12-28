"use strict"

// Flag `useShortcut(key, () => { if (cond) return; ... })` patterns where
// the callback opens with an early-return guard. The keybindings runtime
// always consumes the event when the callback runs at all, so this idiom
// silently swallows the shortcut whenever `cond` is true — confusing for
// downstream handlers. The right shape is to pass `enabled: cond` (or its
// negation) so the runtime never dispatches in the first place.
//
// See:
// - js/src/keybindings/README.md § "Footgun: callbacks always consume the event"
// - Audit finding R2 / issue #133
//
// Reports a non-fixable warning (the right replacement depends on the
// surrounding callsite — what option name to use, whether to negate
// `cond`, etc.).

const SHORTCUT_HOOK = "useShortcut"

module.exports = {
    meta: {
        type: "problem",
        docs: {
            description:
                "Disallow if/return early-exit guards as the first statement of a useShortcut callback. " +
                "useShortcut callbacks always consume the event; use the `enabled` option instead.",
            recommended: false,
        },
        schema: [],
        messages: {
            ifReturn:
                "useShortcut callbacks always consume the event. " +
                "An `if (...) return` guard at the top of the body silently swallows the shortcut " +
                "whenever the condition matches. Pass `enabled: <cond>` in the options object instead.",
        },
    },
    create(context) {
        function isPlainReturn(stmt) {
            return stmt && stmt.type === "ReturnStatement" && stmt.argument == null
        }

        function isGuardIf(stmt) {
            if (!stmt || stmt.type !== "IfStatement") return false
            // No `else` branch — pure early-exit.
            if (stmt.alternate != null) return false
            const consequent = stmt.consequent
            if (!consequent) return false
            if (consequent.type === "BlockStatement") {
                if (consequent.body.length !== 1) return false
                return isPlainReturn(consequent.body[0])
            }
            return isPlainReturn(consequent)
        }

        function checkCallback(callbackNode) {
            if (!callbackNode) return
            if (callbackNode.type !== "ArrowFunctionExpression" &&
                callbackNode.type !== "FunctionExpression") {
                return
            }
            const body = callbackNode.body
            if (!body || body.type !== "BlockStatement") return
            // Skip leading variable declarations (`const x = ...`) — the
            // canonical bad shape derives a value first, then guards. Stop at
            // the first non-declaration statement and check it.
            for (const stmt of body.body) {
                if (stmt.type === "VariableDeclaration") continue
                if (isGuardIf(stmt)) {
                    context.report({ node: stmt, messageId: "ifReturn" })
                }
                return
            }
        }

        // The callback is usually a direct arrow but the codebase also
        // wraps it in `useCallback(arrow, deps)` to keep the reference
        // stable. Unwrap one layer so the common stable-callback shape is
        // still inspected.
        function unwrapCallback(arg) {
            if (!arg) return arg
            if (arg.type === "CallExpression" &&
                arg.callee && arg.callee.type === "Identifier" &&
                arg.callee.name === "useCallback" &&
                arg.arguments.length >= 1) {
                return arg.arguments[0]
            }
            return arg
        }

        return {
            CallExpression(node) {
                const callee = node.callee
                if (callee.type !== "Identifier" || callee.name !== SHORTCUT_HOOK) return
                // Signature: useShortcut(key, callback, options?)
                if (node.arguments.length < 2) return
                checkCallback(unwrapCallback(node.arguments[1]))
            },
        }
    },
}
