// Bottom-right stack of in-flight progress toasts. Mount once at the app
// root; it subscribes to magerie.progress and renders one ProgressToast
// per live entry.
//
// Behavior contracts:
// - 500 ms grace before a toast becomes visible — drops shorter than
//   that never flash.
// - Terminal entries (done / failed / cancelled) hold briefly, fade out,
//   then call magerie.progress.clear() so the registry frees them.
// - The container is pointer-transparent so it doesn't block clicks; each
//   individual toast re-enables pointer events for its own surface.

import React, { useEffect, useState } from "react"

import { View, Text } from "../components"
import { useTheme } from "../theme"

import { useProgressEntries } from "./useProgressEntries"
import type { ProgressEntry } from "./types"

const GRACE_MS = 500
const HOLD_AFTER_DONE_MS = 1500
const HOLD_AFTER_FAIL_MS = 4000
const HOLD_AFTER_CANCEL_MS = 1000
const FADE_MS = 250

export function ProgressToasts(): React.ReactElement | null {
    const entries = useProgressEntries()
    const theme = useTheme()

    if (entries.length === 0) return null

    return (
        <View
            style={{
                position: "fixed",
                right: theme.spacing.lg,
                bottom: theme.spacing.lg,
                pointerEvents: "box-none",
            }}
        >
            {entries.map((entry, i) => (
                <View
                    key={entry.id}
                    style={{
                        marginTop: i === 0 ? 0 : theme.spacing.sm,
                    }}
                >
                    <ProgressToast entry={entry} />
                </View>
            ))}
        </View>
    )
}

function ProgressToast({ entry }: { entry: ProgressEntry }): React.ReactElement | null {
    const theme = useTheme()
    const [visible, setVisible] = useState<boolean>(() => Date.now() - entry.startedAtMs >= GRACE_MS)
    const [fadingOut, setFadingOut] = useState<boolean>(false)

    // Grace period: toasts for very short ops never flash. After the grace
    // elapses we flip visible — opacity transitions from 0 → 1.
    useEffect(() => {
        if (visible) return
        const remaining = GRACE_MS - (Date.now() - entry.startedAtMs)
        const t = setTimeout(() => setVisible(true), Math.max(0, remaining))
        return () => clearTimeout(t)
    }, [entry.startedAtMs, visible])

    // Auto-clear terminal entries after a hold window, with a fade-out
    // first. The clear runs via magerie.progress.clear so the registry
    // stops emitting the entry; subsequent snapshots omit it and this
    // component unmounts cleanly.
    useEffect(() => {
        if (entry.status === "active") return
        const hold = entry.status === "failed"
            ? HOLD_AFTER_FAIL_MS
            : entry.status === "cancelled"
                ? HOLD_AFTER_CANCEL_MS
                : HOLD_AFTER_DONE_MS
        const fadeTimer = setTimeout(() => setFadingOut(true), hold)
        const clearTimer = setTimeout(() => magerie.progress.clear(entry.id), hold + FADE_MS)
        return () => {
            clearTimeout(fadeTimer)
            clearTimeout(clearTimer)
        }
    }, [entry.status, entry.id])

    if (!visible) return null

    const isError = entry.status === "failed"
    const isDone = entry.status === "done"
    const isCancelled = entry.status === "cancelled"
    const isIndeterminate = entry.total === 0 && entry.status === "active"

    // Progress fraction in [0, 1]. Done snaps to 1 (registry already
    // snapped current to total, but be defensive in case of races).
    const fraction = isDone
        ? 1
        : entry.total > 0
            ? Math.max(0, Math.min(1, entry.current / entry.total))
            : 0

    const fillColor = isError
        ? theme.colors.error
        : isDone
            ? theme.colors.success
            : isCancelled
                ? theme.colors.textMuted
                : theme.colors.accent

    return (
        <View
            testID={`progress-toast-${entry.id}`}
            style={{
                width: 320,
                padding: theme.spacing.md,
                backgroundColor: theme.colors.surface,
                borderColor: isError ? theme.colors.error : theme.colors.border,
                borderWidth: 1,
                borderRadius: theme.sizing.radiusMd,
                boxShadow: theme.shadows.lg,
                opacity: fadingOut ? 0 : 1,
                transition: "opacity 250ms ease-out",
                pointerEvents: "auto",
            }}
        >
            <View
                style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginBottom: theme.spacing.sm,
                }}
            >
                <Text
                    testID={`progress-toast-${entry.id}-label`}
                    style={{
                        color: theme.colors.text,
                        fontSize: theme.typography.fontSizeMd,
                        flexGrow: 1,
                    }}
                    numberOfLines={1}
                >
                    {entry.label}
                </Text>
                {entry.total > 0 && !isIndeterminate ? (
                    <Text
                        style={{
                            color: theme.colors.textSecondary,
                            fontSize: theme.typography.fontSizeSm,
                            marginLeft: theme.spacing.sm,
                        }}
                    >
                        {`${entry.current}/${entry.total}`}
                    </Text>
                ) : null}
            </View>

            <View
                style={{
                    width: "100%",
                    height: 3,
                    // backgroundSecondary darker than surface so the empty
                    // track is visible. borderSubtle is too close to surface
                    // on the Carbon theme.
                    backgroundColor: theme.colors.backgroundSecondary,
                    borderRadius: 2,
                    overflow: "hidden",
                }}
            >
                <View
                    testID={`progress-toast-${entry.id}-fill`}
                    style={{
                        width: "100%",
                        height: 3,
                        backgroundColor: fillColor,
                        transformOrigin: "left",
                        transform: [{ scaleX: isIndeterminate ? 0.4 : fraction }],
                        transition: "transform 200ms ease-out",
                    }}
                />
            </View>

            {isError && entry.error ? (
                <Text
                    style={{
                        color: theme.colors.textSecondary,
                        fontSize: theme.typography.fontSizeSm,
                        marginTop: theme.spacing.xs,
                    }}
                    numberOfLines={2}
                >
                    {entry.error}
                </Text>
            ) : null}
        </View>
    )
}
