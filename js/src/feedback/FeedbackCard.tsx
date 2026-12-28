// The confirm card (docs/design/feedback-tool.md, "The confirm card"). Clean
// and simple, the detail hidden until asked for. So the card is
// the words and two buttons; what we receive folds behind one row, and the
// log lines behind its View.
//
// Only the person sends. An agent's ui_click on Send is an agent dispatch
// (reconciler inputDispatchOrigin) and does nothing but say so.

import React, { useCallback, useMemo, useState } from "react"
import { View, Text, BodyText } from "../primitives"
import { Pressable, Switch, TextInput, Icon, useOverlayFocus } from "../components"
import { useModalKeys } from "../keybindings"
import { inputDispatchOrigin } from "../reconciler"
import { isWindowsPlatform } from "../utils"
import { buildChannel } from "../distribution"
import { useButtonColors, useColors, useEffects, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import type { KeyboardEvent } from "../styles"
import { osLabel, LOG_LINES } from "./report"
import type { FeedbackDraft, FeedbackKind } from "./types"

const KINDS: Array<{ kind: FeedbackKind; label: string }> = [
    { kind: "bug", label: "Bug" },
    { kind: "feature", label: "Feature" },
    { kind: "suggestion", label: "Suggestion" },
]

const KIND_WORDS: Record<FeedbackKind, string> = { bug: "bug report", feature: "feature request", suggestion: "suggestion" }

export interface FeedbackCardProps {
    draft: FeedbackDraft
    /** The redacted lines Send would include. */
    logs: readonly string[]
    /** While the POST is out. */
    sending: boolean
    /** The last send's failure, shown above the buttons. */
    error: string | null
    onSend(draft: FeedbackDraft): void
    onCancel(): void
}

export function FeedbackCard({ draft, logs, sending, error, onSend, onCancel }: FeedbackCardProps): React.ReactElement {
    const colors = useColors()
    const buttons = useButtonColors()
    const overlay = useOverlay()
    const sz = useSizing()
    const sp = useSpacing()
    const typo = useTypography()
    const fx = useEffects()
    const [kind, setKind] = useState(draft.kind)
    const [title, setTitle] = useState(draft.title)
    const [body, setBody] = useState(draft.body)
    const [withLogs, setWithLogs] = useState(draft.includeLogs && logs.length > 0)
    const [open, setOpen] = useState(false)
    const [viewLog, setViewLog] = useState(false)
    const [refused, setRefused] = useState(false)
    const fromAgent = draft.client !== ""
    const ready = title.trim().length > 0 && body.trim().length > 0 && !sending

    useOverlayFocus("feedback-card", { refreshHover: true })
    useModalKeys()

    const send = useCallback(() => {
        if (inputDispatchOrigin() === "agent") { setRefused(true); return }
        if (!ready) return
        onSend({ ...draft, kind, title, body, includeLogs: withLogs })
    }, [draft, kind, title, body, withLogs, ready, onSend])

    // Escape is Don't Send. Enter sends nothing: Send is pressed on purpose.
    const onKeyDown = useCallback((e: KeyboardEvent) => {
        if (e.key !== "Escape") return
        e.preventDefault()
        e.stopPropagation()
        onCancel()
    }, [onCancel])

    const field = useMemo(() => ({
        backgroundColor: colors.glassFill,
        borderRadius: sz.radiusSm,
        paddingHorizontal: sp.sm,
        color: colors.text,
        fontSize: typo.fontSizeMd,
        focusedBorderColor: colors.accent,
    }), [colors, sz, sp, typo])
    const meta = { fontSize: typo.fontSizeBase, color: colors.textSecondary, textBoxTrim: "none" as const }

    const button = (id: string, label: string, primary: boolean, onPress: () => void, disabled = false) => (
        <Pressable
            testID={id}
            onPress={disabled ? undefined : onPress}
            style={({ hovered, pressed }) => ({
                paddingVertical: sp.sm,
                paddingHorizontal: sp.xl,
                borderRadius: sz.radiusMd,
                opacity: disabled ? 0.5 : 1,
                ...(primary
                    ? { backgroundColor: pressed && !disabled ? colors.accentFillPressed : hovered && !disabled ? colors.accentFillHover : colors.accentFill }
                    : { backgroundColor: pressed ? buttons.backgroundPressed : hovered ? buttons.backgroundHover : buttons.background, borderWidth: 1, borderColor: colors.border }),
            })}
        >
            <Text testID={`${id}-label`} style={{ fontSize: typo.fontSizeBase, fontWeight: "medium", color: primary ? buttons.destructiveText : buttons.text, ...(primary ? fx.onAccentTextShadow : null) }}>{label}</Text>
        </Pressable>
    )

    return (
        <View
            testID="feedback-card-backdrop"
            style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, backgroundColor: overlay.backdropColor, justifyContent: "center", alignItems: "center" }}
            onPointerDown={(e) => { e.stopPropagation(); onCancel() }}
        >
            <View
                testID="feedback-card"
                focusable={true}
                onKeyDown={onKeyDown}
                onPointerDown={(e) => e.stopPropagation()}
                style={{ width: 440, backgroundColor: colors.surface, borderRadius: sz.radiusLg, borderWidth: 1, borderColor: colors.border, padding: sp.xl, gap: sp.md }}
            >
                <View style={{ gap: sp.sm }}>
                    <Text testID="feedback-card-title" style={{ fontSize: typo.fontSizeXl, fontWeight: "semibold", color: colors.text }}>
                        {fromAgent ? "Send feedback to Magerie?" : "Send feedback to Magerie"}
                    </Text>
                    {fromAgent && (
                        <BodyText testID="feedback-card-from" style={meta}>
                            {`Your agent wrote this ${KIND_WORDS[kind]}. Nothing is sent until you press Send.`}
                        </BodyText>
                    )}
                </View>

                <View style={{ flexDirection: "row", gap: sp.xs }}>
                    {KINDS.map(k => (
                        <Pressable
                            key={k.kind}
                            testID={`feedback-kind-${k.kind}`}
                            onPress={() => setKind(k.kind)}
                            style={({ hovered }) => ({
                                paddingVertical: sp.xs,
                                paddingHorizontal: sp.sm,
                                borderRadius: sz.radiusSm,
                                backgroundColor: kind === k.kind ? colors.accentFill : hovered ? buttons.backgroundHover : "transparent",
                            })}
                        >
                            <Text style={{ fontSize: typo.fontSizeBase, fontWeight: "medium", color: kind === k.kind ? buttons.destructiveText : colors.textSecondary, ...(kind === k.kind ? fx.onAccentTextShadow : null) }}>{k.label}</Text>
                        </Pressable>
                    ))}
                </View>

                <TextInput testID="feedback-title" value={title} placeholder="Title" onChangeText={setTitle} style={{ ...field, height: sz.controlHeightLg }} />
                <TextInput testID="feedback-body" value={body} placeholder="What happened, or what you'd like" multiline onChangeText={setBody} style={{ ...field, height: 120, paddingVertical: sp.sm }} />

                <View>
                    <Pressable testID="feedback-receive" onPress={() => setOpen(o => !o)} style={{ flexDirection: "row", alignItems: "center", gap: sp.xs, paddingVertical: sp.xs }}>
                        <Icon name={open ? "ui-chevron-down" : "ui-chevron-right"} size={sz.iconSizeSm} color={colors.textSecondary} />
                        <Text testID="feedback-receive-label" style={{ fontSize: typo.fontSizeBase, fontWeight: "medium", color: colors.textSecondary }}>What we receive</Text>
                    </Pressable>
                    {open && (
                        <View testID="feedback-receive-detail" style={{ gap: sp.sm, paddingLeft: sp.lg, paddingTop: sp.xs }}>
                            <BodyText style={meta}>The title and text above</BodyText>
                            <BodyText testID="feedback-receive-app" style={meta}>{`Magerie ${magerie.version} (${buildChannel() === "steam" ? "Steam" : "Direct"}), ${osLabel()}`}</BodyText>
                            {fromAgent && <BodyText testID="feedback-receive-agent" style={meta}>{`Agent: ${draft.client}`}</BodyText>}
                            {logs.length > 0 && (
                                <View style={{ flexDirection: "row", alignItems: "center", gap: sp.sm }}>
                                    <Pressable testID="feedback-logs" onPress={() => setWithLogs(v => !v)} style={{ flexDirection: "row", alignItems: "center", gap: sp.sm }}>
                                        <Switch value={withLogs} onChange={setWithLogs} />
                                        <Text testID="feedback-logs-label" style={{ ...meta, textBoxTrim: "cap" }}>{`The last ${Math.min(LOG_LINES, logs.length)} lines of Magerie's log`}</Text>
                                    </Pressable>
                                    <Pressable testID="feedback-logs-view" onPress={() => setViewLog(v => !v)}>
                                        <Text style={{ fontSize: typo.fontSizeBase, fontWeight: "medium", color: colors.accent }}>{viewLog ? "Hide" : "View"}</Text>
                                    </Pressable>
                                </View>
                            )}
                            {viewLog && (
                                <View testID="feedback-logs-lines" style={{ height: 140, overflow: "hidden", borderRadius: sz.radiusSm, backgroundColor: colors.glassFill }}>
                                    <TextInput value={logs.join("\n")} multiline editable={false} style={{ flex: 1, fontSize: typo.fontSizeXs, fontFamily: typo.fontFamilyMono, color: colors.textSecondary, backgroundColor: "transparent", paddingHorizontal: sp.sm, paddingVertical: sp.xs }} />
                                </View>
                            )}
                            <BodyText testID="feedback-receive-never" style={meta}>Never your documents, pictures or account. Log lines keep file names, not folders.</BodyText>
                        </View>
                    )}
                </View>

                {(error || refused) && (
                    <BodyText testID="feedback-card-error" style={{ ...meta, color: colors.error }}>
                        {refused ? "Only you can press Send." : error}
                    </BodyText>
                )}

                <View style={{ flexDirection: isWindowsPlatform() ? "row-reverse" : "row", justifyContent: "flex-end", gap: sp.md }}>
                    {button("feedback-cancel", "Don't Send", false, onCancel)}
                    {button("feedback-send", sending ? "Sending…" : "Send", true, send, !ready)}
                </View>
            </View>
        </View>
    )
}
