// UI Belief Audit - runnable entry
//
// A specimen sheet of standard UI, each specimen captioned with the tokens
// Claude believes are correct (RULE = from docs, GUESS = instinct). Review it,
// then correct the beliefs; corrections get pinned into the content file, the
// paired test, and docs/ui-guidelines.md.
//
// Run: ./run.sh ui-audit-gallery
// Content: ui-audit-gallery-content.tsx (shared with the paired test)
// Paired test: js/tests/ui-audit-gallery.test.tsx

import React, { useCallback, useMemo } from "react"
import { createApp } from "magerie-react"
import { AppOverlayProvider } from "../../components"
import { ThemeProvider, carbonTheme } from "../../theme"
import { CommandProvider, CommandRegistry, registerAppCommands } from "../../commands"
import type { AppCommandContext } from "../../commands"
import { KeybindingsProvider } from "../../keybindings"
import { UiAuditGallery } from "./ui-audit-gallery-content"

// ShortcutHint (specimen I4) resolves labels through the keybindings context,
// which in turn needs the command registry - same stack the app mounts.
function App() {
    const registry = useMemo(() => {
        const r = new CommandRegistry<AppCommandContext>()
        registerAppCommands(r)
        return r
    }, [])
    const getContext = useCallback((): AppCommandContext => ({ timestamp: Date.now() }), [])
    return (
        <ThemeProvider theme={carbonTheme}>
            <CommandProvider getContext={getContext} registry={registry}>
                <KeybindingsProvider>
                    <AppOverlayProvider>
                        <UiAuditGallery />
                    </AppOverlayProvider>
                </KeybindingsProvider>
            </CommandProvider>
        </ThemeProvider>
    )
}

createApp(<App />, { nativeTitlebar: true })
