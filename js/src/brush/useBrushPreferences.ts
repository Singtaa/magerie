import { useCallback, useEffect, useMemo, useRef } from "react"
import { useSettingsOptional } from "../settings"
import type { BrushOverride } from "../settings"
import { setPressureCalibration } from "./pressureCalibration"
import type { BrushPreferences } from "./types"

const MAX_RECENTS = 8

export function useBrushPreferences(): BrushPreferences {
    const settingsCtx = useSettingsOptional()
    const settings = settingsCtx?.settings
    const updateSettings = settingsCtx?.updateSettings

    const favorites = useMemo(() => settings?.brushFavorites ?? [], [settings?.brushFavorites])
    const recents = useMemo(() => settings?.brushRecents ?? [], [settings?.brushRecents])
    const overrides = useMemo(() => settings?.brushOverrides ?? {}, [settings?.brushOverrides])

    // Refs, so the callbacks are stable.
    const favoritesRef = useRef(favorites)
    favoritesRef.current = favorites
    const recentsRef = useRef(recents)
    recentsRef.current = recents
    const overridesRef = useRef(overrides)
    overridesRef.current = overrides
    const updateSettingsRef = useRef(updateSettings)
    updateSettingsRef.current = updateSettings

    // This hook is mounted app-level; the paint hot path reads the installed
    // calibration directly, without React.
    const penCalibration = settings?.penPressureCalibration
    useEffect(() => {
        setPressureCalibration(penCalibration)
    }, [penCalibration])

    const addFavorite = useCallback((presetId: string) => {
        const current = favoritesRef.current
        if (current.includes(presetId)) return
        const next = [...current, presetId]
        updateSettingsRef.current?.({ brushFavorites: next })
    }, [])

    const removeFavorite = useCallback((presetId: string) => {
        const current = favoritesRef.current
        const next = current.filter(id => id !== presetId)
        updateSettingsRef.current?.({ brushFavorites: next })
    }, [])

    const isFavorite = useCallback((presetId: string) => {
        return favoritesRef.current.includes(presetId)
    }, [])

    const recordRecent = useCallback((presetId: string) => {
        const current = recentsRef.current
        const next = [presetId, ...current.filter(id => id !== presetId)].slice(0, MAX_RECENTS)
        updateSettingsRef.current?.({ brushRecents: next })
    }, [])

    const saveOverride = useCallback((presetId: string, override: BrushOverride) => {
        const current = overridesRef.current
        const next = { ...current, [presetId]: { ...current[presetId], ...override } }
        updateSettingsRef.current?.({ brushOverrides: next })
    }, [])

    const getOverride = useCallback((presetId: string) => {
        return overridesRef.current[presetId]
    }, [])

    return useMemo(() => ({
        favorites,
        recents,
        overrides,
        addFavorite,
        removeFavorite,
        isFavorite,
        recordRecent,
        saveOverride,
        getOverride,
    }), [favorites, recents, overrides, addFavorite, removeFavorite, isFavorite, recordRecent, saveOverride, getOverride])
}
