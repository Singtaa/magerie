// The enable switch is the primary affordance: ticking a missing addon
// downloads then enables; unticking keeps the files for instant re-enable.
// Two tiers to fit the ~217px control column: the primary control on the
// right, secondary actions (Pin, Roll back, Remove, Enable anyway) on a strip
// below. Remove, the only action that deletes files, confirms inline. All
// real actions go through onAction.

import React, { useEffect, useState } from "react"
import { View } from "../primitives"
import { Text } from "../primitives"
import { BodyText, Button } from "../components"
import { Switch } from "../components"
import { ToolbarButton } from "../components"
import { Tooltip } from "../tooltip"
import { SettingsRow } from "../components"
import { useColors, useSizing, useSpacing, useFullScreenTypography } from "../theme"
import { selectBuild, hostSatisfies, abiSatisfies, isAddonOn } from "../addons"
import type { AddonDescriptor, AddonEntry, AddonFeature, AddonOp, AddonPlatform, InstallProgress } from "../addons"
import { useSettingsOptional } from "./SettingsProvider"
import type { AddonRowAction } from "./types"

export interface AddonRowProps {
    entry: AddonEntry
    platform: AddonPlatform
    progress?: InstallProgress
    /** Why the last action did nothing, in plain words. */
    notice?: string
    onAction: (action: AddonRowAction) => void
    testIDPrefix?: string
}

const OP_LABEL: Record<AddonOp, string> = {
    "background-removal": "Background removal",
    upscale: "Upscale",
    selection: "Selection",
    inpaint: "Inpaint",
}
const FEATURE_LABEL: Record<AddonFeature, string> = {
    "voice-notes": "Speech for Voice Notes",
}

/** Once it is on: where in the app the person finds what it turned on. */
const FEATURE_NEXT: Record<AddonFeature, string> = {
    "voice-notes": "Voice Notes is ready. Close Settings and move the pointer to the bottom left of the board: its mic button shows up there.",
}

/** What the addon is for: its op's name, or its feature's. */
export function addonUse(d: AddonDescriptor): string {
    if (d.feature) return FEATURE_LABEL[d.feature] ?? d.feature
    return d.op ? OP_LABEL[d.op] ?? d.op : ""
}

// Binary units, as app-wide: the 8 GiB cache cap reads "8.0 GB".
export function formatBytes(n: number): string {
    const KB = 1024
    const MB = KB * 1024
    const GB = MB * 1024
    if (n >= GB) return `${(n / GB).toFixed(1)} GB`
    if (n >= MB) return `${Math.round(n / MB)} MB`
    if (n >= KB) return `${Math.round(n / KB)} KB`
    return `${n} B`
}

/** Phases that show a progress bar and Cancel. */
export const ACTIVE_INSTALL_PHASES = new Set(["queued", "downloading", "verifying", "installing"])

export function AddonRow({ entry, platform, progress, notice, onAction, testIDPrefix }: AddonRowProps) {
    const colors = useColors()
    const sp = useSpacing()
    const sz = useSizing()
    const typo = useFullScreenTypography()
    const settings = useSettingsOptional()?.settings
    const [confirmingRemove, setConfirmingRemove] = useState(false)

    const { descriptor, status, installed } = entry
    const id = descriptor.id
    const prefix = testIDPrefix ?? `addon-${id}`

    const installedVersion = installed?.version
    useEffect(() => {
        setConfirmingRemove(false)
    }, [status, installedVersion])

    const build = selectBuild(descriptor, platform)
    // No build for this platform, or it needs a newer host.
    const installBlocked = !installed && (!build || !hostSatisfies(descriptor.engines?.magerie))
    // Never past the host; Update All filters the same way.
    const updateEligible = status === "update-available" && build != null && hostSatisfies(descriptor.engines?.magerie)
    // "Enable anyway" over a lapsed range: stays on, badged.
    const overrideActive = installed?.abiOverride === true && !abiSatisfies(installed.engines?.magerie)

    const enabled = installed != null && installed.enabled !== false
    const pinned = installed?.pinned === true

    const provenance = installed?.channel === "user" ? "Community" : "Official"
    const meta: string[] = [provenance, addonUse(descriptor), descriptor.license]
    if (installed && status === "update-available") meta.push(`v${installed.version} -> v${descriptor.version}`)
    else if (installed) meta.push(`v${installed.version}`)
    else meta.push(`v${descriptor.version}`)
    if (installed) {
        meta.push(`${formatBytes(installed.bytes)} on disk`)
        if (status === "update-available" && build) meta.push(`update ${formatBytes(build.totalBytes)}`)
    } else if (build) {
        meta.push(`${formatBytes(build.totalBytes)} download`)
    }
    if (status === "update-available" && typeof descriptor.changelog === "string" && descriptor.changelog) {
        meta.push(`New: ${descriptor.changelog}`)
    }
    if (status === "update-available" && !updateEligible) {
        meta.push(build ? "Update needs a newer Magerie" : "Update not available on this platform")
    }
    if (overrideActive) meta.push("Compatibility override on")
    if (pinned) meta.push("Pinned")

    const active = progress && ACTIVE_INSTALL_PHASES.has(progress.phase)
    // Voice Notes has a switch of its own, under Integrations.
    const next = descriptor.feature && isAddonOn(installed) && !active && settings?.voiceNotes !== false ? FEATURE_NEXT[descriptor.feature] ?? "" : ""
    const errored = progress?.phase === "error"

    const badge = (text: string, color: string) => (
        <Text testID={`${prefix}-badge`} style={{ color, fontSize: typo.fontSizeSm, fontWeight: typo.fontWeightMedium }}>
            {text}
        </Text>
    )

    const enableSwitch = (
        <Switch
            value={enabled}
            onPressSelf
            testID={`${prefix}-enable`}
            onChange={next => {
                if (!installed) onAction({ type: "install", id })
                else onAction({ type: "setEnabled", id, enabled: next })
            }}
        />
    )

    let control: React.ReactNode
    if (active && progress) {
        const pct = Math.round(progress.progress * 100)
        control = (
            <View style={{ flexDirection: "row", alignItems: "center", gap: sp.sm, flex: 1 }}>
                <View
                    testID={`${prefix}-progress`}
                    style={{ flex: 1, height: 6, flexDirection: "row", backgroundColor: colors.backgroundTertiary, borderRadius: sz.radiusFull, overflow: "hidden" }}
                >
                    {/* Split by flex ratio, not percent widths. */}
                    <View style={{ flex: progress.progress, height: 6, backgroundColor: colors.accentFill }} />
                    <View style={{ flex: Math.max(0, 1 - progress.progress), height: 6 }} />
                </View>
                <Text style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm }}>{`${pct}%`}</Text>
                <Button label="Cancel" variant="ghost" size="md" onPress={() => onAction({ type: "cancel", id })} testID={`${prefix}-cancel`} />
            </View>
        )
    } else if (errored && progress) {
        control = (
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: sp.sm, justifyContent: "flex-end" }}>
                <Text testID={`${prefix}-error`} style={{ color: colors.errorText, fontSize: typo.fontSizeSm }}>
                    Failed
                </Text>
                <Button label="Retry" variant="solid" intent="primary" size="md" onPress={() => onAction({ type: "install", id })} testID={`${prefix}-install`} />
            </View>
        )
    } else if (status === "incompatible") {
        control = (
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
                {badge("Needs a newer Magerie", colors.warning)}
            </View>
        )
    } else if (installBlocked) {
        control = (
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
                {badge(build ? "Needs a newer Magerie" : "Not available on this platform", build ? colors.warning : colors.textSecondary)}
            </View>
        )
    } else if (status === "yanked") {
        control = (
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: sp.sm, justifyContent: "flex-end" }}>
                {badge("Version withdrawn", colors.warning)}
                {enableSwitch}
            </View>
        )
    } else if (installed) {
        control = (
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: sp.sm, justifyContent: "flex-end" }}>
                {updateEligible && (
                    <Button label="Update" variant="solid" intent="primary" size="md" onPress={() => onAction({ type: "install", id })} testID={`${prefix}-update`} />
                )}
                {enableSwitch}
            </View>
        )
    } else {
        // Not installed: the switch is the install.
        control = (
            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
                {enableSwitch}
            </View>
        )
    }

    let strip: React.ReactNode = null
    if (installed && !active) {
        if (confirmingRemove) {
            strip = (
                <>
                <View style={{ height: 1, backgroundColor: colors.border, marginBottom: sp.xs }} />
                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs, justifyContent: "flex-end", flexWrap: "wrap", paddingBottom: sp.sm }}>
                    <Text style={{ color: colors.textSecondary, fontSize: typo.fontSizeSm }}>
                        {`Frees ${formatBytes(installed.bytes)}. You can download it again later.`}
                    </Text>
                    <Button
                        label="Remove"
                        variant="solid"
                        intent="destructive"
                        size="md"
                        onPress={() => {
                            setConfirmingRemove(false)
                            onAction({ type: "remove", id })
                        }}
                        testID={`${prefix}-remove-confirm`}
                    />
                    <Button label="Keep" variant="ghost" size="sm" onPress={() => setConfirmingRemove(false)} testID={`${prefix}-remove-keep`} />
                </View>
                </>
            )
        } else {
            strip = (
                <>
                <View style={{ height: 1, backgroundColor: colors.border, marginBottom: sp.xs }} />
                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.xs, justifyContent: "flex-end", flexWrap: "wrap", paddingBottom: sp.sm }}>
                    {status === "incompatible" && (
                        <Button label="Enable anyway" variant="outline" size="sm" onPress={() => onAction({ type: "enableAnyway", id })} testID={`${prefix}-enable-anyway`} />
                    )}
                    {/* Icons, not word buttons, so they don't compete with the
                        primary action. Pin is a lock whose `active` fill shows
                        the pinned state. */}
                    {/* Tooltips carry the names. */}
                    {status !== "incompatible" && (
                        <Tooltip id={pinned ? "addons.unpin" : "addons.pin"}>
                            <ToolbarButton
                                icon={pinned ? "ui-lock" : "ui-unlock"}
                                size="sm"
                                active={pinned}
                                onPress={() => onAction({ type: "setPinned", id, pinned: !pinned })}
                                testID={`${prefix}-pin`}
                            />
                        </Tooltip>
                    )}
                    {installed.previous && (
                        <Tooltip id="addons.rollback">
                            <ToolbarButton
                                icon="ui-skip-back"
                                size="sm"
                                onPress={() => onAction({ type: "rollback", id })}
                                testID={`${prefix}-rollback`}
                            />
                        </Tooltip>
                    )}
                    <Tooltip id="addons.remove">
                        <ToolbarButton
                            icon="ui-trash"
                            size="sm"
                            onPress={() => setConfirmingRemove(true)}
                            testID={`${prefix}-remove`}
                        />
                    </Tooltip>
                </View>
                </>
            )
        }
    }

    return (
        <View
            testID={`${prefix}-frame`}
            style={{
                flexDirection: "column",
                paddingHorizontal: sp.md,
                paddingVertical: sp.sm,
                borderRadius: sz.radiusMd,
                // A card surface, so name, metadata and actions read as one row.
                backgroundColor: pinned ? colors.backgroundSecondary : colors.surface,
                borderWidth: 1,
                borderColor: pinned ? colors.accent : colors.borderSubtle,
            }}
        >
            <SettingsRow label={descriptor.name} description={meta.join(" · ")} testID={prefix}>
                {control}
                {/* off-screen debug state for tests */}
                <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                    <Text testID={`${prefix}-debug-status`}>{status}</Text>
                    <Text testID={`${prefix}-debug-progress`}>{progress ? `${progress.phase}:${progress.progress.toFixed(2)}` : "none"}</Text>
                    <Text testID={`${prefix}-debug-flags`}>{`pinned:${pinned} enabled:${installed ? enabled : "none"} override:${overrideActive}`}</Text>
                    <Text testID={`${prefix}-debug-meta`}>{meta.join(" · ")}</Text>
                </View>
            </SettingsRow>
            {next !== "" && (
                <BodyText testID={`${prefix}-next`} style={{ color: colors.text, fontSize: typo.fontSizeSm, paddingBottom: sp.sm }}>
                    {next}
                </BodyText>
            )}
            {notice && (
                <BodyText testID={`${prefix}-notice`} style={{ color: colors.errorText, fontSize: typo.fontSizeSm, paddingBottom: sp.sm }}>
                    {notice}
                </BodyText>
            )}
            {strip}
        </View>
    )
}
