// Wrappers that read settings or theme context and hand the result on. Not in
// App.tsx, whose size is capped by a ratchet. SignInNudgeBridge imports
// license/, which components/ must stay below.

import React, { useCallback, useEffect, useMemo } from "react"
import { View } from "../primitives"

import { ThemeProvider, useColors, getTheme, scaleTypography } from "../theme"
import { useSettings, loadSettings } from "../settings"
import { updatesItself } from "../distribution"
import { SignInNudge } from "../license"
import { KeybindingsProvider, useShortcutResolver, parseShortcutString } from "../keybindings"
import { CMD } from "../commands"
import { recentListed } from "../record"
import { runAsOneStep } from "../actions"
import type { UserKeybinding } from "../keybindings"
import { TitleBar } from "../panels"
import type { TitleBarProps } from "../panels"
import type { RecentDocument } from "../settings"
import type { AuthState } from "../auth"

// Replaced at build time by esbuild define.
declare const process: { env: { NODE_ENV: string } }

export function ThemeResolver({ children }: { children: React.ReactNode }) {
    const { settings } = useSettings()
    const theme = useMemo(() => {
        const base = getTheme(settings.theme)
        return { ...base, typography: scaleTypography(base.typography, settings.fontSize) }
    }, [settings.theme, settings.fontSize])
    return <ThemeProvider theme={theme}>{children}</ThemeProvider>
}

export function ThemedRoot({ children }: { children: React.ReactNode }) {
    const colors = useColors()
    return <View testID="app-root" style={{ flex: 1, backgroundColor: colors.background }}>{children}</View>
}

/**
 * Once per INSTALLATION: the card's own `dismissed` is session-only, so the
 * flag lives in AppSettings and survives updates. An explicit sign-out
 * re-arms it once (see `useAuth`'s handleSignOut for why expiry does not).
 */
export function SignInNudgeBridge({ authState, onOpenSettings }: { authState: AuthState; onOpenSettings: () => void }) {
    const { settings, updateSettings } = useSettings()
    const handleShown = useCallback(() => {
        updateSettings({ signInNudgeShown: true })
    }, [updateSettings])
    return (
        <SignInNudge
            authState={authState}
            onOpenSettings={onOpenSettings}
            enabled={updatesItself() && process.env.NODE_ENV !== "development"}
            alreadyShown={settings.signInNudgeShown === true}
            onShown={handleShown}
        />
    )
}

/**
 * `userKeybindings` is one list every window shares: another window's change
 * shows here, and a change here rewrites only its own command in the store's
 * current list. Written at once, not debounced: another window's next change
 * reads the store.
 */
export function SettingsKeybindingsProvider({ children }: { children: React.ReactNode }) {
    const { settings, updateSettings } = useSettings()
    const handleOverrideChange = useCallback((commandType: string, override: UserKeybinding | null) => {
        const others = loadSettings().userKeybindings.filter((o) => o.commandType !== commandType)
        updateSettings({ userKeybindings: override ? [...others, override] : others }, { immediate: true })
    }, [updateSettings])
    return (
        <KeybindingsProvider userOverrides={settings.userKeybindings} onUserOverrideChange={handleOverrideChange} oneStep={runAsOneStep}>
            {children}
        </KeybindingsProvider>
    )
}

// One list every window shares: read where it shows, never copied into App's
// state, so a settings change re-renders these, not App.
const NO_RECENTS: RecentDocument[] = []

/** The recents Open Recent lists: a hidden Record Mode's takes left out,
 *  those an earlier build stored included (record/hidden.ts). */
function useListedRecents(): RecentDocument[] {
    const { settings } = useSettings()
    const recents = settings.recentDocuments ?? NO_RECENTS
    return useMemo(() => (recents.every(d => recentListed(d.path)) ? recents : recents.filter(d => recentListed(d.path))), [recents])
}

export function RecentsTitleBar(props: Omit<TitleBarProps, "recentDocuments">) {
    return <TitleBar {...props} recentDocuments={useListedRecents()} />
}

/** The native File > Open Recent menu rebuilds from these. */
/** The OS menu items that show their command's live chord (a remap included). */
const MENU_SHORTCUT_COMMANDS = [CMD.GRAPH_UNDO, CMD.GRAPH_REDO]

/** Pushes Undo and Redo's live chords to the OS menu, which labels its items
 *  with them; the keys themselves stay the keybindings'. Inside the
 *  keybindings provider. */
export function MenuShortcutsSync(): null {
    const resolve = useShortcutResolver()
    useEffect(() => {
        if (typeof magerie === "undefined" || !magerie.setMenuCommandShortcut || !resolve) return
        for (const type of MENU_SHORTCUT_COMMANDS) {
            const chord = resolve(type)
            const p = chord ? parseShortcutString(chord) : null
            magerie.setMenuCommandShortcut(type, p && {
                key: p.key, command: p.modifiers.cmd, shift: p.modifiers.shift, option: p.modifiers.alt, control: p.modifiers.ctrl,
            })
        }
    }, [resolve])
    return null
}

export function RecentDocumentsMenuSync(): null {
    const recents = useListedRecents()
    useEffect(() => {
        if (typeof magerie !== "undefined") magerie.setRecentDocuments?.(recents.map(d => d.path))
    }, [recents])
    return null
}
