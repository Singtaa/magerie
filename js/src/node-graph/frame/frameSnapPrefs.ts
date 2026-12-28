// A Frame's snapping choices (its params.snap over the defaults), and the
// last-used choice a new Frame takes (nodeFactory; persisted in settings).

import { useCallback, useEffect } from "react"
import type { GraphNode } from "../../graph-model"
import { useSettingsOptional } from "../../settings"
import { DEFAULT_FRAME_SNAP, type FrameSnapPrefs } from "../../frame-snap"

export function frameSnapPrefs(frame: GraphNode): FrameSnapPrefs {
    return { ...DEFAULT_FRAME_SNAP, ...(frame.params?.snap as Partial<FrameSnapPrefs> | undefined) }
}

let lastUsed: FrameSnapPrefs | undefined

export function setLastUsedFrameSnap(prefs: FrameSnapPrefs | undefined): void {
    lastUsed = prefs
}

export function getLastUsedFrameSnap(): FrameSnapPrefs | undefined {
    return lastUsed
}

/** NodeGraph: mirrors the saved last-used choice into the factory's store. */
export function useLastUsedFrameSnapSync(): void {
    const saved = useSettingsOptional()?.settings?.frameSnapLastUsed
    useEffect(() => { setLastUsedFrameSnap(saved) }, [saved])
}

/** A Frame's ⋮ toggle: its params, then the last-used choice. */
export function useSaveFrameSnap(onParamChange: ((nodeId: string, key: string, value: unknown) => void) | undefined): (nodeId: string, prefs: FrameSnapPrefs) => void {
    const ctx = useSettingsOptional()
    return useCallback((nodeId, prefs) => {
        onParamChange?.(nodeId, "snap", prefs)
        setLastUsedFrameSnap(prefs)
        ctx?.updateSettings?.({ frameSnapLastUsed: prefs })
    }, [onParamChange, ctx])
}
