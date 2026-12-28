// NotificationArea — the anchored stack. Hangs directly under the top-right
// tool pill (mirroring the left rail's `titlebarHeight + 8` offset), so it
// covers neither the pill nor the titlebar, and cards never cover each other.
//
// Mount this BEFORE <TitleBar> in the tree: the tool-group flyout drops out of
// the titlebar into this same band, and a user-opened flyout must win over a
// passive notification.

import React, { useMemo } from "react"

import { View } from "../components"
import { useSizing, useSpacing } from "../theme"
import { isWindowsPlatform } from "../utils"

import { NotificationCard } from "./NotificationCard"
import { useNotificationEntries, useNotifications } from "./NotificationProvider"
import type { NotificationEntry } from "./types"

/**
 * Hard cap on simultaneously rendered cards. Well above the two publishers
 * that exist today; it exists so a runaway producer can't paper over the
 * board. Highest priority / oldest survive.
 */
const MAX_VISIBLE_NOTIFICATIONS = 4

/**
 * Right inset.
 *
 * macOS: matches the tool pill's own edge gap (TitleBar's right spacer), so
 * the stack's right edge lines up with the pill above it.
 *
 * Windows: the pills SWAP - the caption buttons own the top-right corner, so
 * the tool pill moves left and no pill sits directly above the stack. Rather
 * than hang the stack under the meta pill (122 in from the edge, which reads
 * as floating mid-titlebar), it hugs the window edge as a corner toast. It
 * clears the min/max/close column vertically - the stack starts a full
 * titlebar below it - so hugging the edge costs no reachability (#529).
 */
const EDGE_INSET_MAC = 12
const EDGE_INSET_WIN = 16

export function NotificationArea() {
    const entries = useNotificationEntries()
    const { dismiss } = useNotifications()
    const sp = useSpacing()
    const sz = useSizing()

    const visible = useMemo(() => sortForDisplay(entries).slice(0, MAX_VISIBLE_NOTIFICATIONS), [entries])

    if (visible.length === 0) return null

    return (
        <View
            testID="notification-area"
            style={{
                position: "absolute",
                top: sz.titlebarHeight + sp.sm,
                right: isWindowsPlatform() ? EDGE_INSET_WIN : EDGE_INSET_MAC,
                alignItems: "flex-end",
                gap: sp.sm,
                // Pointer-transparent container; each card re-enables events
                // for its own surface, so the board stays usable in the gaps.
                pointerEvents: "box-none",
            }}
        >
            {visible.map(entry => (
                <NotificationCard key={entry.id} entry={entry} onDismiss={dismiss} />
            ))}
        </View>
    )
}

/**
 * Priority desc, then insertion order asc. Insertion order (rather than
 * newest-first) keeps standing cards from shuffling every time a new one
 * arrives — this area holds persistent state, not a transient feed.
 */
function sortForDisplay(entries: readonly NotificationEntry[]): NotificationEntry[] {
    return entries.slice().sort((a, b) => {
        const byPriority = (b.priority ?? 0) - (a.priority ?? 0)
        return byPriority !== 0 ? byPriority : a.seq - b.seq
    })
}
