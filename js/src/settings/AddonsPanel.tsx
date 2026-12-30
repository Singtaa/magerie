// On-device model addons, driven by `useAddons`. Update All is compat-aware
// (hidden offline, disabled while its batch runs); search appears past a
// threshold; the disk meter warns when pinned installs hold it over the LRU
// cap; offline, locally known addons stay usable. Renders at the full-screen
// type scale via the settings shells.

import React, { useMemo, useState } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { BodyText } from "../primitives"
import { Button } from "../components"
import { SettingsSection, SettingsTextField } from "../components"
import { useColors, useSizing, useSpacing, useFullScreenTypography } from "../theme"
import { AddonRow, addonUse, formatBytes, ACTIVE_INSTALL_PHASES } from "./AddonRow"
import { hostSatisfies, selectBuild } from "../addons"
import { useAddons } from "./useAddons"
import type { AddonEntry, AddonsController } from "../addons"
import type { AddonRowAction } from "./types"

export interface AddonsPanelProps {
    controller: AddonsController
    title?: string
    /** Default: what the addons are for, as far as the list has them. */
    description?: string
    testID?: string
}

/** Entry count above which the search field appears. */
const SEARCH_THRESHOLD = 6

function matchesQuery(entry: AddonEntry, query: string): boolean {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
        entry.descriptor.name.toLowerCase().includes(q) ||
        entry.descriptor.id.toLowerCase().includes(q) ||
        (entry.descriptor.op ?? "").toLowerCase().includes(q) ||
        addonUse(entry.descriptor).toLowerCase().includes(q)
    )
}

export function AddonsPanel({
    controller,
    title = "Addons",
    description,
    testID = "addons-panel",
}: AddonsPanelProps) {
    const colors = useColors()
    const sp = useSpacing()
    const sz = useSizing()
    const typo = useFullScreenTypography()
    const {
        status, entries, error, installs, notices, usage,
        refresh, install, cancel, remove, setPinned, setEnabled, enableAnyway, rollback,
    } = useAddons(controller)
    const [query, setQuery] = useState("")
    const speech = entries.some(e => e.descriptor.feature === "voice-notes")
    const about = description ?? `Download on-device models for background removal, upscale, ${speech ? "Voice Notes, " : ""}and more. Free, private, offline.`

    const onAction = (a: AddonRowAction) => {
        if (a.type === "install") install(a.id)
        else if (a.type === "cancel") cancel(a.id)
        else if (a.type === "remove") remove(a.id) // the row confirmed inline
        else if (a.type === "setEnabled") setEnabled(a.id, a.enabled)
        else if (a.type === "setPinned") setPinned(a.id, a.pinned)
        else if (a.type === "enableAnyway") enableAnyway(a.id)
        else if (a.type === "rollback") rollback(a.id)
    }

    // Never a version the host can't take or with no build here. Offline the
    // manager already drops update-available, and Update All also waits for
    // "ready": updating needs the live registry.
    const updatable = useMemo(
        () =>
            entries.filter(
                e =>
                    e.status === "update-available" &&
                    hostSatisfies(e.descriptor.engines?.magerie) &&
                    selectBuild(e.descriptor, controller.platform) != null,
            ),
        [entries, controller.platform],
    )
    // Statuses flip only as installs land, so without this the button would
    // re-fire the batch.
    const updateAllBusy = useMemo(
        () =>
            updatable.some(e => {
                const p = installs[e.descriptor.id]
                return p != null && ACTIVE_INSTALL_PHASES.has(p.phase)
            }),
        [updatable, installs],
    )
    const pinnedBytes = useMemo(
        () => entries.reduce((sum, e) => sum + (e.installed?.pinned ? e.installed.bytes : 0), 0),
        [entries],
    )
    const visible = useMemo(() => entries.filter(e => matchesQuery(e, query)), [entries, query])
    const offline = status === "error" && entries.length > 0
    const showUpdateAll = status === "ready" && updatable.length > 0
    const overCap = usage.maxBytes > 0 && usage.totalBytes > usage.maxBytes

    let body: React.ReactNode
    if (status === "idle" || status === "loading") {
        body = (
            <Text testID={`${testID}-loading`} style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>
                Loading…
            </Text>
        )
    } else if (status === "error" && entries.length === 0) {
        // Offline with nothing installed (a common first run): a soft empty state,
        // not an error.
        body = (
            <View style={{ flexDirection: "column", gap: sp.md, alignItems: "flex-start" }}>
                <BodyText testID={`${testID}-error`} style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>
                    Can't reach the model catalog. Check your connection and retry.
                </BodyText>
                {error && (
                    <BodyText style={{ color: colors.textMuted, fontSize: typo.fontSizeSm }}>
                        {error}
                    </BodyText>
                )}
                <Button label="Retry" variant="outline" size="md" onPress={refresh} testID={`${testID}-retry`} />
            </View>
        )
    } else if (entries.length === 0) {
        body = (
            <Text testID={`${testID}-empty`} style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>
                No models available.
            </Text>
        )
    } else {
        body = (
            <View style={{ flexDirection: "column", gap: sp.sm }}>
                {offline && (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: sp.sm }}>
                        <BodyText testID={`${testID}-offline`} style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm, flex: 1 }}>
                            Can't reach the model catalog. Installed addons still work.
                        </BodyText>
                        <Button label="Retry" variant="ghost" size="md" onPress={refresh} testID={`${testID}-retry`} />
                    </View>
                )}
                {(showUpdateAll || entries.length > SEARCH_THRESHOLD) && (
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: sp.sm }}>
                        {entries.length > SEARCH_THRESHOLD && (
                            <View style={{ flex: 1 }}>
                                <SettingsTextField
                                    label="Search"
                                    value={query}
                                    onChangeText={setQuery}
                                    placeholder="Name or type"
                                    testID={`${testID}-search`}
                                />
                            </View>
                        )}
                        {showUpdateAll && (
                            <Button
                                label={`Update All (${updatable.length})`}
                                variant="solid"
                                intent="primary"
                                size="md"
                                disabled={updateAllBusy}
                                onPress={() => updatable.forEach(e => install(e.descriptor.id))}
                                testID={`${testID}-update-all`}
                            />
                        )}
                    </View>
                )}
                {visible.map(entry => (
                    <AddonRow
                        key={entry.descriptor.id}
                        entry={entry}
                        platform={controller.platform}
                        progress={installs[entry.descriptor.id]}
                        notice={notices[entry.descriptor.id]}
                        onAction={onAction}
                    />
                ))}
                {visible.length === 0 && (
                    <Text testID={`${testID}-no-matches`} style={{ color: colors.textSecondary, fontSize: typo.fontSizeLg }}>
                        No addons match the search.
                    </Text>
                )}
                {usage.maxBytes > 0 && (
                    <View testID={`${testID}-disk-meter`} style={{ flexDirection: "column", gap: sp.xs, marginTop: sp.md }}>
                        <View style={{ height: 6, flexDirection: "row", backgroundColor: colors.backgroundTertiary, borderRadius: sz.radiusFull, overflow: "hidden" }}>
                            {/* Pinned, unpinned, free; flex ratios, not percent widths. */}
                            <View style={{ flex: pinnedBytes / usage.maxBytes, height: 6, backgroundColor: overCap ? colors.warning : colors.accent }} />
                            <View style={{ flex: Math.max(0, (usage.totalBytes - pinnedBytes) / usage.maxBytes), height: 6, backgroundColor: overCap ? colors.warning : colors.accentPressed }} />
                            <View style={{ flex: Math.max(0, 1 - usage.totalBytes / usage.maxBytes), height: 6 }} />
                        </View>
                        <Text
                            testID={`${testID}-disk-meter-label`}
                            style={{ color: overCap ? colors.warning : colors.textSecondary, fontSize: typo.fontSizeSm }}
                        >
                            {`${formatBytes(usage.totalBytes)} of ${formatBytes(usage.maxBytes)} used` +
                                (pinnedBytes > 0 ? ` · ${formatBytes(pinnedBytes)} pinned` : "") +
                                (overCap ? " · over the cap; unpin or remove to free space" : "")}
                        </Text>
                    </View>
                )}
            </View>
        )
    }

    return (
        <View testID={testID} style={{ flexDirection: "column", padding: sp.md }}>
            <SettingsSection title={title} description={about} testID={`${testID}-section`}>
                {body}
            </SettingsSection>
        </View>
    )
}
