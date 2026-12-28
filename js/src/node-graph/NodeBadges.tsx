// Every badge wraps its Pressable in a registry Tooltip (`nodePill.*`) so the
// bottom-right HUD explains the icon.

import React, { memo } from "react"
import { View, Pressable, Text, Icon, Keycap, stopUnlessContextClick } from "../components"
import { useColors, useTypography, useButtonColors, MONOSPACE_FONT_FAMILY } from "../theme"
import { Tooltip } from "../tooltip"
import type { PointerEvent } from "../styles"
import { PILL_ICON_SIZE, PILL_LINK_ICON_SIZE } from "./types"
import { isExportablePrimitive } from "../nodes"
import { crossDocLibraryKind } from "../graph-model"
import { useInstanceSourceMissing } from "./hooks"
import { useNodeStatus } from "./nodeStatus"

const STALE_DOT_SIZE = 7
const STALE_DOT_SLOP = 4
const STALE_DOT_INSET = 6

interface StaleDotProps {
    /** The hover target is `${testID}-tip`. */
    testID: string
    /** What the node baked is out of date, and what clears it. Omitted on a
     *  node that bakes nothing: only a failing node before it makes it stale. */
    clearedBy?: "render" | "bake"
    /** No hover target, so a stroke started on the dot reaches the board's
     *  paint handler. Defaults to whether a paint tool is active. */
    disabled?: boolean
}

/** Shown when what a node shows is out of date: what it baked is
 *  (`clearedBy`), or a node before it failed to run (#881). The failing node
 *  wins the tip, since baking again can't help until it runs. Place it as the
 *  last child of the node body; it renders nothing when neither holds.
 *
 *  The hover target has no press handler, so clicks and drags on it bubble
 *  to the node body. */
export const StaleDot = memo(function StaleDot({ testID, clearedBy, disabled }: StaleDotProps) {
    const colors = useColors()
    const status = useNodeStatus()
    if (!status.upstreamError && !clearedBy) return null
    const off = disabled ?? status.paintActive
    const target = STALE_DOT_SIZE + STALE_DOT_SLOP * 2
    return (
        <Tooltip
            id={status.upstreamError ? "nodeStale.upstreamError" : clearedBy === "bake" ? "nodeStale.bake" : "nodeStale.render"}
            testID={`${testID}-tip`}
            disabled={off}
            style={{
                position: "absolute", top: STALE_DOT_INSET - STALE_DOT_SLOP, right: STALE_DOT_INSET - STALE_DOT_SLOP,
                width: target, height: target, alignItems: "center", justifyContent: "center",
                pointerEvents: off ? "none" : "auto",
            }}
        >
            <View
                testID={testID}
                style={{ width: STALE_DOT_SIZE, height: STALE_DOT_SIZE, borderRadius: STALE_DOT_SIZE / 2, backgroundColor: colors.accent, pointerEvents: "none" }}
            />
        </Tooltip>
    )
})

// The code nodes' error tint, shared so every node's error reads the same (an
// errorSoft token candidate, #421). Its text is the errorText token.
// eslint-disable-next-line magerie/no-raw-hex-colors -- see above
export const ERROR_TINT = "rgba(255, 80, 80, 0.18)"

/** A node whose last run failed: "Error" in its title pill, the message on
 *  hover (#881). The Shader node's chip, without its jump to the line. No
 *  press of its own, so a click or drag on it is the pill's. */
export const NodeErrorChip = memo(function NodeErrorChip({ nodeId, message }: { nodeId: string; message: string }) {
    const colors = useColors()
    return (
        <Tooltip title="Error" description={message} testID={`node-error-tip-${nodeId}`}>
            <Keycap
                testID={`node-error-${nodeId}`}
                textTestID={`node-error-label-${nodeId}`}
                label="Error"
                backgroundColor={ERROR_TINT}
                color={colors.errorText}
                fontFamily={MONOSPACE_FONT_FAMILY}
            />
        </Tooltip>
    )
})

interface InstanceLinkBadgeProps {
    nodeId: string
    /** A local source id, a library ref, or none (a source). */
    instanceOf: string | undefined
    /** 0 shows none. */
    count: number
    /** Absent: not a button. */
    onNavigateToSource?: (sourceId: string) => void
    libraryLinkColors: Readonly<Record<string, string>>
}

/** A source shows the icon and its instance count; a local instance is a
 *  button selecting its source; a library instance shows its library's
 *  colour, or the missing-source badge when the library lost its source. */
export const InstanceLinkBadge = memo(function InstanceLinkBadge({
    nodeId, instanceOf, count, onNavigateToSource, libraryLinkColors,
}: InstanceLinkBadgeProps) {
    const colors = useColors()
    const typo = useTypography()
    const sourceMissing = useInstanceSourceMissing(instanceOf)
    if (sourceMissing) return <MissingSourceBadge nodeId={nodeId} />
    const libKind = crossDocLibraryKind(instanceOf)
    const iconColor = libKind ? libraryLinkColors[libKind] : instanceOf ? colors.textSecondary : colors.accent
    if (instanceOf && !libKind && onNavigateToSource) {
        return (
            <Tooltip id="nodePill.goToSource" testID={`node-instance-badge-tip-${nodeId}`}>
            <Pressable
                testID={`node-instance-badge-${nodeId}`}
                onPress={() => onNavigateToSource(instanceOf)}
                onPointerDown={stopUnlessContextClick}
                style={({ hovered, pressed }) => ({
                    width: 22,
                    height: 22,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 4,
                    backgroundColor: pressed ? colors.surfacePressed : hovered ? colors.surfaceHover : "transparent",
                })}
            >
                <Icon name="ui-link" size={PILL_LINK_ICON_SIZE} color={iconColor} />
            </Pressable>
            </Tooltip>
        )
    }
    return (
        <View
            testID={`node-instance-badge-${nodeId}`}
            style={{ flexDirection: "row", alignItems: "center", gap: 3, pointerEvents: "none" }}
        >
            <Icon name="ui-link" size={PILL_LINK_ICON_SIZE} color={iconColor} />
            {count > 0 ? (
                <Text style={{ color: colors.accent, fontSize: typo.fontSizeSm, fontWeight: "semibold" }}>
                    {count}
                </Text>
            ) : null}
        </View>
    )
})

/** Same testID and place as the plain badge. No press: there's no source,
 *  so a press or drag falls through to the node. */
const MissingSourceBadge = memo(function MissingSourceBadge({ nodeId }: { nodeId: string }) {
    const colors = useColors()
    return (
        <Tooltip id="nodePill.sourceMissing" testID={`node-instance-badge-tip-${nodeId}`}>
            <View
                testID={`node-instance-badge-${nodeId}`}
                style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center" }}
            >
                <Icon name="ui-link" size={PILL_LINK_ICON_SIZE} color={colors.error} />
                <View
                    testID={`node-instance-missing-${nodeId}`}
                    style={{
                        position: "absolute",
                        width: PILL_LINK_ICON_SIZE + 4,
                        height: 2,
                        backgroundColor: colors.error,
                        transform: [{ rotate: "-45deg" }],
                        pointerEvents: "none",
                    }}
                />
            </View>
        </Tooltip>
    )
})

interface LayersBadgeProps {
    nodeId: string
    open: boolean
    onToggle: (nodeId: string) => void
}

export const LayersBadge = memo(function LayersBadge({ nodeId, open, onToggle }: LayersBadgeProps) {
    const colors = useColors()

    return (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Tooltip id="nodePill.layers" testID={`node-layers-badge-tip-${nodeId}`}>
            <Pressable
                testID={`node-layers-badge-${nodeId}`}
                onPress={() => onToggle(nodeId)}
                onPointerDown={stopUnlessContextClick}
                style={{
                    width: 22,
                    height: 22,
                    borderRadius: 4,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: open ? colors.surfaceHover : "transparent",
                }}
            >
                <Icon
                    name="ui-layers"
                    size={PILL_ICON_SIZE}
                    color={open ? colors.text : colors.textSecondary}
                />
            </Pressable>
            </Tooltip>
        </View>
    )
})

interface TimelapseBadgeProps {
    nodeId: string
    open: boolean
    onToggle: (nodeId: string) => void
}

// A gear: it opens the node's general settings (history scrubber, Make
// timelapse, Record Timelapse). Names keep the old "timelapse" spelling.
export const TimelapseBadge = memo(function TimelapseBadge({ nodeId, open, onToggle }: TimelapseBadgeProps) {
    const colors = useColors()
    return (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Tooltip id="nodePill.settings" testID={`node-timelapse-badge-tip-${nodeId}`}>
            <Pressable
                testID={`node-timelapse-badge-${nodeId}`}
                onPress={() => onToggle(nodeId)}
                onPointerDown={stopUnlessContextClick}
                style={{
                    width: 22,
                    height: 22,
                    borderRadius: 4,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: open ? colors.surfaceHover : "transparent",
                }}
            >
                <Icon
                    name="ui-gear"
                    size={PILL_ICON_SIZE}
                    color={open ? colors.text : colors.textSecondary}
                />
            </Pressable>
            </Tooltip>
        </View>
    )
})

/** CAPABILITY-DRIVEN: a node is exportable as a subgraph port exactly when its
 *  definition declares `getExportablePortInfo`, the predicate the classifier,
 *  manifest builder and subgraph executor use. A hardcoded list left new
 *  primitives (`clipMedia`, `signal`) with no toggle.
 *
 *  Departures:
 *  - `subgraph` is included in the OTHER sense of exported: surface the
 *    wrapper as a reusable board asset (board/scanner.ts).
 *  - Text and Image never reach this: <TextNode> / <ImageNode> pass
 *    `onToggleExport` from their own title pill.
 */
export function rendersExportBadge(nodeType: string): boolean {
    return isExportablePrimitive(nodeType) || nodeType === "subgraph"
}

interface ExportBadgeProps {
    nodeId: string
    exported: boolean
    onToggleExport: (nodeId: string) => void
    /** Rendered only when exported. */
    classification?: "input" | "output" | "ignored"
}

export const ExportBadge = memo(function ExportBadge({ nodeId, exported, onToggleExport, classification }: ExportBadgeProps) {
    const colors = useColors()
    const typo = useTypography()

    // "in" / "out" surfaces which role the connected port gives the node.
    let label: string | null = null
    let labelColor: string = colors.textSecondary
    if (exported) {
        if (classification === "input") { label = "in"; labelColor = colors.accent }
        else if (classification === "output") { label = "out"; labelColor = colors.accent }
    }

    return (
        <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Tooltip id="nodePill.export" testID={`node-export-badge-tip-${nodeId}`}>
            <Pressable
                testID={`node-export-badge-${nodeId}`}
                onPress={() => onToggleExport(nodeId)}
                onPointerDown={stopUnlessContextClick}
                style={{
                    width: 22,
                    height: 22,
                    borderRadius: 4,
                    alignItems: "center",
                    justifyContent: "center",
                }}
            >
                <Icon
                    name="ui-share"
                    size={PILL_ICON_SIZE}
                    color={exported ? colors.accent : colors.textSecondary}
                />
            </Pressable>
            </Tooltip>
            {label && (
                <Text
                    testID={`node-export-role-${nodeId}`}
                    style={{
                        color: labelColor,
                        fontSize: typo.fontSizeSm,
                        fontWeight: "semibold",
                        marginLeft: 4,
                    }}
                >
                    {label}
                </Text>
            )}
        </View>
    )
})

interface RunButtonProps {
    nodeId: string
    onRun: (nodeId: string) => void
    /** onFrame ticking under playback. */
    animating?: boolean
}

/** Runs the setup body on demand: nothing executes until Run or global
 *  Play. */
export const RunButton = memo(function RunButton({ nodeId, onRun, animating }: RunButtonProps) {
    const colors = useColors()
    const button = useButtonColors()
    const typo = useTypography()
    return (
        <Tooltip id="nodePill.run" testID={`node-run-button-tip-${nodeId}`}>
        <Pressable
            testID={`node-run-button-${nodeId}`}
            onPress={() => onRun(nodeId)}
            onPointerDown={stopUnlessContextClick}
            style={({ hovered, pressed }) => ({
                height: 22,
                paddingHorizontal: 10,
                borderRadius: 4,
                backgroundColor: pressed
                    ? button.backgroundPressed
                    : hovered ? button.backgroundHover : button.background,
                borderWidth: 1,
                borderColor: animating ? colors.accent : colors.border,
                alignItems: "center",
                justifyContent: "center",
            })}
        >
            <Text
                style={{
                    color: animating ? colors.accent : colors.text,
                    fontSize: typo.fontSizeSm,
                    fontWeight: "semibold",
                }}
            >
                Run
            </Text>
        </Pressable>
        </Tooltip>
    )
})
