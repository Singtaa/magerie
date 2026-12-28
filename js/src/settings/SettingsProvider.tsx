/**
 * Settings Provider
 *
 * React context that loads settings on mount and provides
 * read/write access with debounced auto-save.
 */

import React, { createContext, useContext, useState, useCallback, useRef, useMemo, useEffect } from "react"
import type { AppSettings, SettingsContextValue } from "./types"
import { loadSettings, saveSettings, saveSettingsKeys, getDefaultSettings } from "./storage"
import { subscribeSettingsOverride } from "./takeSettings"
import { RecentColorsProvider } from "../components"
import type { RecentColorsValue } from "../components"

const SettingsContext = createContext<SettingsContextValue | null>(null)

const SAVE_DEBOUNCE_MS = 300

export interface SettingsProviderProps {
    children: React.ReactNode
}

export function SettingsProvider({ children }: SettingsProviderProps) {
    const [settings, setSettings] = useState<AppSettings>(() => loadSettings())
    const saveTimerRef = useRef<number | null>(null)
    // Set by the unmount effect: a change that arrives after it (a colour
    // picker recording its pick as the whole board closes) is written at
    // once, since no debounce outlives the provider (#897).
    const unmountedRef = useRef(false)
    // Keys this window changed and has not written yet. A write sends only
    // these: the store is shared by every window (#748 follow-up), so
    // writing this window's whole snapshot reverted what another window
    // had changed meanwhile.
    const pendingRef = useRef<Partial<AppSettings>>({})
    // True while this window writes, so the store's change event for its
    // own write is not read back as another window's.
    const writingRef = useRef(false)

    const write = useCallback((apply: () => void) => {
        writingRef.current = true
        try {
            apply()
        } finally {
            writingRef.current = false
        }
    }, [])

    const flushPending = useCallback(() => {
        if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current)
            saveTimerRef.current = null
        }
        const pending = pendingRef.current
        pendingRef.current = {}
        if (Object.keys(pending).length > 0) write(() => saveSettingsKeys(pending))
    }, [write])

    const updateSettings = useCallback((partial: Partial<AppSettings>, options?: { immediate?: boolean }) => {
        pendingRef.current = { ...pendingRef.current, ...partial }
        setSettings(prev => ({ ...prev, ...partial }))
        if (options?.immediate || unmountedRef.current) {
            // Caller flagged this update as not-debounceable: write to
            // disk synchronously so a quick quit (or rapid teardown)
            // can't drop it. Used for milestone updates like authToken
            // — without it a user who /logout-then-quits stays
            // auto-logged-in on next launch because the cleared token
            // never reached disk.
            flushPending()
        } else {
            if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current)
            saveTimerRef.current = setTimeout(function saveSettingsSoon() { flushPending() }, SAVE_DEBOUNCE_MS) as unknown as number
        }
    }, [flushPending])

    const resetSettings = useCallback(() => {
        if (saveTimerRef.current !== null) {
            clearTimeout(saveTimerRef.current)
            saveTimerRef.current = null
        }
        pendingRef.current = {}
        const defaults = getDefaultSettings()
        setSettings(defaults)
        write(() => saveSettings(defaults))
    }, [write])

    // Another window's change: read the store back, keeping this window's
    // unwritten changes on top.
    useEffect(() => {
        if (typeof magerie === "undefined" || !magerie.settings) return
        magerie.settings.subscribe(() => {
            if (writingRef.current) return
            setSettings({ ...loadSettings(), ...pendingRef.current })
        })
        return () => { magerie.settings?.subscribe() }
    }, [])

    // A replay window's settings set or cleared (takeSettings.ts).
    useEffect(() => subscribeSettingsOverride((phase) => {
        if (phase === "before") flushPending()
        else setSettings(loadSettings())
    }), [flushPending])

    // Clear pending debounce timer on unmount to prevent stale writes
    useEffect(() => {
        unmountedRef.current = false
        return () => {
            unmountedRef.current = true
            if (saveTimerRef.current !== null) {
                clearTimeout(saveTimerRef.current)
                saveTimerRef.current = null
            }
        }
    }, [])

    const value = useMemo<SettingsContextValue>(() => ({
        settings,
        updateSettings,
        resetSettings,
    }), [settings, updateSettings, resetSettings])

    // The kit's colour picker reads its recent colours from here (#926 A9).
    const recentColors = useMemo<RecentColorsValue>(() => ({
        recentColors: settings.recentColors ?? [],
        setRecentColors: next => updateSettings({ recentColors: next }),
    }), [settings.recentColors, updateSettings])

    return (
        <SettingsContext.Provider value={value}>
            <RecentColorsProvider value={recentColors}>
                {children}
            </RecentColorsProvider>
        </SettingsContext.Provider>
    )
}

/**
 * Access settings. Throws if not within a SettingsProvider.
 */
export function useSettings(): SettingsContextValue {
    const context = useContext(SettingsContext)
    if (!context) {
        throw new Error("useSettings must be used within a SettingsProvider")
    }
    return context
}

/**
 * Access settings, returning null if not within a SettingsProvider.
 */
export function useSettingsOptional(): SettingsContextValue | null {
    return useContext(SettingsContext)
}
