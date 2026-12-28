// The panel's parts for a talk (docs/design/voice-notes.md section 10.2n): the
// line that is held to talk, whom it goes to, and the small line the panel
// minimizes to, which stays on the board while it is recorded. While the talk key is
// held all of it is in the accent, so a viewer sees whom the words are for.

import React, { useCallback } from "react"
import { View, Text, BodyText, Pressable, GlassPill, Icon, Keycap, Select } from "../components"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import { MicFade } from "./MicFade"
import { micInUse, micWarning } from "./mics"
import { foldVoicePanel, pickVoiceAgent, pickVoiceMic } from "./session"
import { holdWithPointer, talkKeyLabel } from "./talkKey"
import type { PointerEvent } from "../styles"
import type { VoiceState } from "./types"

/** The bar's line, at its widest, points: what is wrong goes on below, whole. */
const BAR_LINE = 320

function notes(n: number): string {
    return n === 1 ? "1 note waits" : `${n} notes wait`
}

/** Whom a hold talks to, as the panel says it: "Claude Code", of "Claude Code: pairs". With nobody
 *  listening, the first agent this computer has. */
export function talksTo(state: VoiceState): string {
    const name = state.agents.find((a) => a.id === state.agent)?.name ?? state.picked?.name ?? ""
    return name.split(":")[0].trim() || (state.skill.agents[0]?.name ?? "your agent")
}

/** What a talk is doing, a line: listening, who has it, what waits. */
export function talkStatus(state: VoiceState): string {
    const waits = state.waiting > 0 ? notes(state.waiting) : ""
    if (state.phase === "stopping") return "Sending the last words..."
    if (state.lost && state.held === "") return state.lost
    if (state.nothing && !state.silent) return "Didn't hear anything"
    if (state.agents.length === 0 && state.picked === null) {
        const held = state.pieces.filter((p) => p.state === "waiting").length
        return held > 0 ? `${notes(held)} for an agent to listen.` : ""
    }
    // At work, or waiting for the person's yes to a command: from here the two look alike.
    if (state.picked?.state === "working") return waits ? `${state.picked.name} has your last note. ${waits} for it.` : `${state.picked.name} has your last note. It may be waiting for your OK.`
    if (state.picked?.state === "gone") {
        const others = state.agents.length > 0
        if (waits) return `${state.picked.name} is not listening. ${waits} for it${others ? ", or pick another" : ""}.`
        return `${state.picked.name} is not listening.${others ? " Pick another." : ""}`
    }
    return ""
}

const OPENING = "Opening the mic..."

/** The key that is held to talk. A backquote is a few pixels of ink, and a key's fill
 *  hardly stands out from this row: it has an edge and a heavier label. */
function TalkKey({ testID }: { testID: string }) {
    const colors = useColors()
    const typography = useTypography()
    return <Keycap testID={testID} label={talkKeyLabel()} size="md" fontWeight={typography.fontWeightBold} borderColor={colors.textSecondary} />
}

/** With no network to get Apple's speech model by: the engine's own words for one it could not get. */
export const NO_MODEL = "Couldn't get the speech model. Is this Mac online?"

/** While Apple's speech model is on its way to this Mac; "" once it is here. */
function gettingLine(state: VoiceState): string {
    if (!state.getting) return ""
    if (state.offline) return state.held === "waiting" ? "Not listening yet: no network" : "Waiting for a network..."
    return state.held === "waiting" ? "Not listening yet: getting the speech model" : "Getting the speech model..."
}

/** "Hold ` to talk to Claude Code": says the key, and is held itself, with the
 *  mouse, by somebody without that key. Held, it says who hears and how to stop. */
export function TalkRow({ state, height }: { state: VoiceState; height: number }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const up = useCallback(() => holdWithPointer(false), [])
    const talking = state.held === "talking"
    const ink = talking ? colors.textInverse : colors.text
    const line = { fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: ink }
    // The mic takes a moment to open: not lit before it hears.
    const opening = talking && !state.hears
    return (
        // Held and moved off, it stays held: the press keeps the pointer.
        <View
            testID="voice-notes-talk"
            onPointerDown={(e: PointerEvent) => {
                if (e.button !== 0) return
                magerie.findElementByTestId("voice-notes-talk")?.setPointerCapture()
                holdWithPointer(true)
            }}
            onPointerUp={up}
            onLostPointerCapture={up}
            style={{
                flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing.xs, height, paddingHorizontal: spacing.md,
                borderRadius: sizing.radiusFull, backgroundColor: talking && !opening ? colors.accent : overlay.actionBarTile,
            }}
        >
            {state.getting ? <Text testID="voice-notes-talk-line" style={line}>{gettingLine(state)}</Text>
                : state.held === "cancelled" ? <Text testID="voice-notes-talk-line" style={line}>Cancelled</Text>
                : talking ? <Text testID="voice-notes-talk-line" style={{ ...line, ...(opening ? { color: colors.text } : {}) }}>{opening ? OPENING : `To ${talksTo(state)}. Esc cancels.`}</Text>
                : (
                    <>
                        <Text style={line}>Hold</Text>
                        <TalkKey testID="voice-notes-talk-key" />
                        <Text testID="voice-notes-talk-line" style={line}>{`to talk to ${talksTo(state)}`}</Text>
                    </>
                )}
        </View>
    )
}

/** What is wrong with the mic: found by the last hold, or known before one. */
function micSays(state: VoiceState): string {
    return state.silent || micWarning(state.mics, state.mic, state.micHeard)
}

/** The mic a hold hears, by name, and the others to pick from. Nothing where
 *  the engine offers no choice. */
export function MicSelect({ state }: { state: VoiceState }) {
    const colors = useColors()
    const spacing = useSpacing()
    const typography = useTypography()
    const says = micSays(state)
    if (state.mics.length === 0) return null
    const byDefault = micInUse(state.mics, null)
    const gone = state.mic && !micInUse(state.mics, state.mic) ? state.mic : null
    return (
        <View style={{ gap: spacing.xs }}>
            {says !== "" && <BodyText testID="voice-notes-mic-says" style={{ fontSize: typography.fontSizeBase, color: colors.text }}>{says}</BodyText>}
            <Select
                testID="voice-notes-mic-pick"
                value={state.mic?.id ?? ""}
                options={[
                    { label: byDefault ? `Default: ${byDefault.name}` : "Default", value: "", icon: "ui-mic" },
                    ...state.mics.map((m) => ({ label: m.name, value: m.id, icon: "ui-mic" })),
                    ...(gone ? [{ label: `${gone.name} (not connected)`, value: gone.id, icon: "ui-mic-off" }] : []),
                ]}
                onChange={pickVoiceMic}
            />
        </View>
    )
}

/** Who gets the notes: the agents listening, and the one picked while it works. */
export function AgentSelect({ state }: { state: VoiceState }) {
    const working = state.picked?.state === "working" ? state.picked.name : ""
    return (
        <Select
            testID="voice-notes-agent"
            value={state.agent}
            options={[
                ...state.agents.map((a) => ({ label: a.name, value: a.id, icon: "ui-robot" })),
                ...(working ? [{ label: `${working} (has your note)`, value: state.agent, icon: "ui-robot" }] : []),
            ]}
            placeholder="Pick an agent"
            onChange={pickVoiceAgent}
        />
    )
}

/** The panel minimized: a line that says the key, or who hears while it is
 *  held, or what is wrong. A press opens the panel again. */
export function MiniBar({ state }: { state: VoiceState }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const to = talksTo(state)
    const talking = state.held === "talking" && state.hears
    const alone = state.agents.length === 0 && state.picked === null
    const wrong = state.unavailable || state.error
    const says = state.getting ? gettingLine(state)
        : talking ? `To ${to}. Esc cancels.`
        : state.held === "talking" ? OPENING
        : state.held === "cancelled" ? "Cancelled"
        : wrong ? wrong
        : micSays(state) ? micSays(state)
        : state.lost ? state.lost
        : state.nothing ? "Didn't hear anything"
        : alone || state.picked?.state === "gone" ? `${alone && state.skill.agents.length === 0 ? "No agent is listening" : `${to} is not listening`}.${state.waiting > 0 ? ` ${notes(state.waiting)}.` : ""}`
        : ""
    const ink = talking ? colors.textInverse : colors.text
    const bad = says !== "" && (says === wrong || says === state.lost || says === micSays(state))
    const line = { fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: ink }
    const radius = bad ? sizing.radiusLg : sizing.radiusFull
    return (
        <GlassPill testID="voice-notes-bar" material="top" borderRadius={radius} boxShadow={overlay.omniShadow} style={{ padding: spacing.xs, ...(talking ? { borderColor: colors.accent } : {}) }}>
            <Pressable testID="voice-notes-unfold" onPress={() => foldVoicePanel(false)}>
                {({ hovered }) => (
                    <View
                        testID="voice-notes-bar-fill"
                        style={{
                            flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: sizing.controlHeight,
                            // An icon has room of its own around its ink, a full line has none.
                            paddingLeft: bad ? spacing.sm : spacing.md, paddingRight: spacing.md, paddingVertical: bad ? spacing.xs : 0,
                            borderRadius: radius, backgroundColor: talking ? colors.accent : hovered ? overlay.titlebarButtonHover : "transparent",
                        }}
                    >
                        <MicFade testID="voice-notes-bar-mic" on={state.phase === "listening"}>
                            <Icon name={bad ? "ui-mic-off" : "ui-mic"} size={sizing.iconSizeSm} color={bad ? colors.errorText : ink} />
                        </MicFade>
                        {says === "" && <Text style={line}>Hold</Text>}
                        {says === "" && <TalkKey testID="voice-notes-bar-key" />}
                        <View style={{ maxWidth: BAR_LINE }}>
                            {bad ? <BodyText testID="voice-notes-bar-line" style={line}>{says}</BodyText>
                                : <Text testID="voice-notes-bar-line" numberOfLines={1} style={line}>{says || `to talk to ${to}`}</Text>}
                        </View>
                    </View>
                )}
            </Pressable>
        </GlassPill>
    )
}
