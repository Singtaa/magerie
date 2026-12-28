// Standard test provider stack — ThemeProvider → CommandProvider → KeybindingsProvider.
//
// Tests that mount components depending on theme tokens, keyboard shortcuts, or
// app commands repeat this stack inline. This module factors it out:
//
//     mountTestHarness(withAppProviders(<MyButton />))
//     // or
//     mountWithProviders(<MyButton />)
//
// For NodeGraph-specific tests that need imperative bridge wiring (deleteSelected,
// copy/paste, omni menu, etc.), keep using NodeGraphTestWrapper.

import React, { useCallback, useMemo, useRef } from "react"
import { ThemeProvider, getTheme } from "../../src/theme"
import type { Theme, ThemeId } from "../../src/theme"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../../src/commands"
import type { AppCommandContext } from "../../src/commands"
import { KeybindingsProvider } from "../../src/keybindings"
import { mountTestHarness } from "./utils"

export interface AppProvidersOptions {
    /**
     * Supply the AppCommandContext fields used by your test. Called inside
     * getContext on every command dispatch, so refs/state are always current.
     * Returns a partial — `timestamp` is filled in automatically.
     */
    getContext?: () => Partial<AppCommandContext>
    /** Theme override — pass a Theme object or a registered theme id (e.g. "carbon"). */
    theme?: Theme | ThemeId
    /**
     * If false, skip registerAppCommands. Use when the test needs an empty
     * registry or a custom command set. Default true.
     */
    registerCommands?: boolean
}

/**
 * Wrap children in the standard test provider stack.
 *
 * @example
 * mountTestHarness(withAppProviders(<MyComponent />, {
 *     getContext: () => ({ graphUndo: handleUndo, graphRedo: handleRedo }),
 * }))
 */
export function withAppProviders(
    children: React.ReactNode,
    opts: AppProvidersOptions = {}
): React.ReactElement {
    return <ProvidersHost opts={opts}>{children}</ProvidersHost>
}

function ProvidersHost({ children, opts }: { children: React.ReactNode; opts: AppProvidersOptions }) {
    const registerCommands = opts.registerCommands !== false

    const registry = useMemo(() => {
        const r = new CommandRegistry<AppCommandContext>()
        if (registerCommands) {
            registerAppCommands(r)
        }
        return r
    }, [registerCommands])

    const getContextRef = useRef(opts.getContext)
    getContextRef.current = opts.getContext

    const getContext = useCallback((): AppCommandContext => {
        const extras = getContextRef.current?.() ?? {}
        return { timestamp: Date.now(), ...extras }
    }, [])

    const theme = typeof opts.theme === "string" ? getTheme(opts.theme) : opts.theme

    return (
        <ThemeProvider theme={theme}>
            <CommandProvider getContext={getContext} registry={registry}>
                <KeybindingsProvider>
                    {children}
                </KeybindingsProvider>
            </CommandProvider>
        </ThemeProvider>
    )
}

/**
 * Mount a component already wrapped in the standard provider stack.
 * Equivalent to `mountTestHarness(withAppProviders(node, opts))`.
 */
export function mountWithProviders(node: React.ReactNode, opts?: AppProvidersOptions): void {
    mountTestHarness(withAppProviders(node, opts))
}
