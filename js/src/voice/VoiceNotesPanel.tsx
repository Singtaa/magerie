// Voice Notes on the board (docs/design/voice-notes.md section 10.2n), bottom
// left: a round mic button that fades in when the pointer comes near the
// corner, and its panel in the same corner, or the small line the panel
// minimizes to. One of the two shows as long as the board is recorded. No
// button in a replay window, whose play bar is there. What is said while the
// talk key is held shows as it comes, each "this" with what it pointed at
// (TalkFlow.tsx), and goes to the agent picked when the key is let go.

import React, { useEffect, useState, useSyncExternalStore } from "react"
import { View, Text, BodyText, Pressable, Button, GlassPill, Icon } from "../components"
import { useColors, useOverlay, useSizing, useSpacing, useTypography } from "../theme"
import { replayWindow, useRecordState } from "../record"
import {
    copyListenLine, foldVoicePanel, endVoiceNotes, getVoiceState, openVoiceNotes, startVoiceNote, subscribeVoiceState, voiceNotesOn,
} from "./session"
import { MicFade } from "./MicFade"
import { FirstWords } from "./FirstWords"
import { WindowRow } from "./WindowRow"
import { TalkFlow } from "./TalkFlow"
import { AgentSelect, MicSelect, NO_MODEL, TalkRow, MiniBar, talkStatus, talksTo } from "./TalkPanel"
import { VOICE_LISTEN_LINE, voiceAgentNames, voiceAgentsToGet } from "./agentSkill"
import { Tooltip } from "../tooltip"
import { useVoiceNotesLive } from "./hidden"
import type { VoiceNotesPanelProps, VoiceState } from "./types"

const BUTTON_TEST_ID = "voice-notes-button"
/** As wide as the Voice Note node was, for the mark lines. */
const WIDTH = 340
const BUTTON = 40
/** How far past the button the pointer still counts as near it, px. */
const NEAR_MARGIN = 72
const FADE = "opacity 120ms ease-out"

function useVoiceState(): VoiceState {
    return useSyncExternalStore(subscribeVoiceState, getVoiceState)
}

function isNear(pointer: { x: number; y: number } | null): boolean {
    if (!pointer) return false
    const r = magerie.findElementByTestId(BUTTON_TEST_ID)?.getScreenRect()
    if (!r) return false
    return pointer.x <= r.x + r.width + NEAR_MARGIN && pointer.y >= r.y - NEAR_MARGIN
}

/** The button, or the panel once it is open; nothing where Voice Notes does
 *  not run. `pointerFeed`: the board's pointer (NodeGraph's), for the fade. */
export function VoiceNotesPanel(props: VoiceNotesPanelProps) {
    const on = useSyncExternalStore(subscribeVoiceState, voiceNotesOn)
    const live = useVoiceNotesLive()
    return on && live ? <VoiceNotesCorner {...props} /> : null
}

/** How many editors hold the panel now. The board lies under them, and a press
 *  on its panel there would land on the editor. */
let editorsOver = 0
const overListeners = new Set<() => void>()

function holdOverEditor(by: 1 | -1): void {
    editorsOver += by
    for (const tell of overListeners) tell()
}

function subscribeOver(tell: () => void): () => void {
    overListeners.add(tell)
    return () => overListeners.delete(tell)
}

function VoiceNotesCorner({ pointerFeed, bottomInset = 16, overEditor = false, chromeHidden = false }: VoiceNotesPanelProps) {
    const spacing = useSpacing()
    const sizing = useSizing()
    // Drawn again when the window becomes a replay, or a board.
    useRecordState()
    const state = useVoiceState()
    const [near, setNear] = useState(false)
    const open = state.phase !== "off"
    const covered = useSyncExternalStore(subscribeOver, () => editorsOver > 0)

    useEffect(() => {
        if (!overEditor) return
        holdOverEditor(1)
        return () => holdOverEditor(-1)
    }, [overEditor])

    useEffect(() => {
        if (!pointerFeed || open) return
        return pointerFeed.subscribe((pointer) => {
            const next = isNear(pointer)
            setNear((prev) => (prev === next ? prev : next))
        })
    }, [pointerFeed, open])

    const inReplay = replayWindow() !== null
    if (inReplay && !open) return null
    if (overEditor ? !open : covered) return null
    // While the board is recorded, something always says so.
    const recorded = state.phase === "listening" || state.phase === "stopping"
    if (chromeHidden && !recorded) return null
    // The replay's bar: a control in a pill padded 2.
    const bottom = inReplay ? bottomInset + sizing.controlHeightXl + 4 + spacing.sm : bottomInset

    return (
        <View
            testID="voice-notes-container"
            style={{ position: "absolute", left: spacing.lg, bottom, alignItems: "flex-start", pointerEvents: "box-none" }}
        >
            {open && (state.folded || chromeHidden) ? <MiniBar state={state} /> : open ? <Panel state={state} /> : <MicButton shown={!pointerFeed || near} />}
        </View>
    )
}

function MicButton({ shown }: { shown: boolean }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    return (
        <GlassPill
            testID={BUTTON_TEST_ID}
            material="top"
            borderRadius={sizing.radiusFull}
            boxShadow={overlay.omniShadow}
            style={{ opacity: shown ? 1 : 0, transition: FADE }}
        >
            <Pressable testID="voice-notes-open" onPress={openVoiceNotes}>
                {({ hovered, pressed }) => (
                    <View
                        style={{
                            width: BUTTON, height: BUTTON, borderRadius: sizing.radiusFull, alignItems: "center", justifyContent: "center",
                            backgroundColor: pressed ? overlay.titlebarButtonPressed : hovered ? overlay.titlebarButtonHover : "transparent",
                        }}
                    >
                        <Icon name="ui-mic" size={sizing.iconSizeMd} color={colors.text} />
                    </View>
                )}
            </Pressable>
        </GlassPill>
    )
}

function Panel({ state }: { state: VoiceState }) {
    const colors = useColors()
    const overlay = useOverlay()
    const sizing = useSizing()
    const spacing = useSpacing()
    const typography = useTypography()
    const listening = state.phase === "listening" || state.phase === "stopping"
    const said = state.text !== "" || state.heldLive !== "" || state.pieces.length > 0
    const talkingNow = state.held === "talking" && listening

    const wrong = state.unavailable || state.error || (state.offline ? NO_MODEL : "")
    const status = wrong || talkStatus(state)
    // The panel grows upwards: a line that comes, or takes a second row, would move the old
    // notes, and a press meant for one of them would delete the next. Its room is kept.
    const statusRoom = state.left.length > 0 ? Math.ceil(magerie.measureText("1\n1", { fontSize: typography.fontSizeBase })?.height ?? 0) : 0

    return (
        <GlassPill
            testID="voice-notes-panel"
            material="top"
            borderRadius={sizing.radiusLg}
            boxShadow={overlay.omniShadow}
            style={{ width: WIDTH, padding: spacing.md, gap: spacing.sm, ...(talkingNow ? { borderColor: colors.accent } : {}) }}
        >
            <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                {/* While the mic is on its icon brightens with the voice, so a glance says it hears. */}
                <MicFade testID="voice-notes-mic" on={listening}>
                    <Icon name="ui-mic" size={sizing.iconSizeSm} color={talkingNow ? colors.accent : listening ? colors.text : overlay.titlebarText} />
                </MicFade>
                <Text testID="voice-notes-title" style={{ flex: 1, fontSize: typography.fontSizeMd, fontWeight: typography.fontWeightMedium, color: talkingNow ? colors.accent : colors.text }}>
                    {talkingNow ? `To ${talksTo(state)}` : "Voice Notes"}
                </Text>
                <CornerButton testID="voice-notes-fold" icon="ui-minus" title="Minimize" onPress={() => foldVoicePanel(true)} />
                <CornerButton testID="voice-notes-close" icon="ui-close" title="Close" onPress={endVoiceNotes} />
            </View>

            {state.unavailable === "" && <TalkRow state={state} height={sizing.controlHeightXl} />}

            {state.firstTime && state.unavailable === "" && <FirstWords />}

            {(said || state.left.length > 0) && (
                <TalkFlow
                    pieces={state.pieces} text={state.text} live={listening ? state.heldLive : ""} marks={state.marks}
                    left={state.left} canSend={state.agent !== ""} width={WIDTH - 2 * spacing.md}
                />
            )}

            {(status !== "" || statusRoom > 0) && (
                <View style={{ minHeight: statusRoom }}>
                    {status !== "" && (
                        <BodyText testID="voice-notes-status" style={{ fontSize: typography.fontSizeBase, color: wrong ? colors.text : overlay.titlebarText }}>
                            {status}
                        </BodyText>
                    )}
                </View>
            )}

            {/* The recording ended by itself: the mic was refused, the speech model could not be got. */}
            {state.phase === "ready" && state.error !== "" && state.unavailable === "" && (
                <Button testID="voice-notes-again" label="Try again" variant="outline" onPress={() => { startVoiceNote() }} />
            )}

            {state.unavailable === "" && <MicSelect state={state} />}

            {state.unavailable === "" && <WindowRow />}

            {state.skillError !== "" && (
                <BodyText testID="voice-notes-skill-error" style={{ fontSize: typography.fontSizeBase, color: overlay.titlebarText }}>{state.skillError}</BodyText>
            )}

            {/* The one that left is no choice: with no other, what to say to get it back. */}
            {(state.agents.length > 0 || state.picked?.state === "working") && <AgentSelect state={state} />}
            {state.agents.length === 0 && state.picked?.state !== "working" && state.unavailable === "" && <AgentSetup state={state} />}
        </GlassPill>
    )
}

function CornerButton({ testID, icon, title, onPress }: { testID: string; icon: string; title: string; onPress: () => void }) {
    const overlay = useOverlay()
    const sizing = useSizing()
    return (
        <Tooltip title={title}>
            <Pressable testID={testID} onPress={onPress}>
                {({ hovered }) => (
                    <View style={{ width: sizing.controlHeightSm, height: sizing.controlHeightSm, alignItems: "center", justifyContent: "center", borderRadius: sizing.radiusSm, backgroundColor: hovered ? overlay.titlebarButtonHover : "transparent" }}>
                        <Icon name={icon} size={sizing.iconSizeSm} color={overlay.titlebarText} />
                    </View>
                )}
            </Pressable>
        </Tooltip>
    )
}

/** With nobody listening: what to say to an agent that has the connect skill
 *  (agentSkill.ts writes it by itself); with no agent here, which to get; and the
 *  shell line that listens, for any other. */
function AgentSetup({ state }: { state: VoiceState }) {
    const colors = useColors()
    const overlay = useOverlay()
    const spacing = useSpacing()
    const typography = useTypography()
    const small = { fontSize: typography.fontSizeBase, color: overlay.titlebarText }
    const names = state.skill.agents.filter((a) => a.state !== "absent").map((a) => a.name).join(" or ")
    if (names) return <BodyText testID="voice-notes-to" style={small}>{`Tell ${names} "connect to Magerie".`}</BodyText>
    // No agent on this computer, or one whose skill could not be written (the panel says why).
    const none = state.skill.agents.length === 0
    return (
        <View style={{ gap: spacing.sm }}>
            {none && <BodyText testID="voice-notes-no-agent" style={{ ...small, color: colors.text }}>{`Voice Notes talks to an AI agent on this computer. Get ${voiceAgentNames("or")}, then open this again.`}</BodyText>}
            {none && voiceAgentsToGet().map((a) => (
                <Button key={a.harness} testID={`voice-notes-get-${a.harness}`} label={`Get ${a.name}`} variant="outline" onPress={() => { magerie.shell.openUrl(a.site) }} />
            ))}
            <BodyText testID="voice-notes-to" style={small}>
                {none ? "Another agent? In its shell, run this in the background:" : "No agent is listening. In your agent's shell, run this in the background:"}
            </BodyText>
            <Text testID="voice-notes-listen-line" style={{ fontFamily: typography.fontFamilyMono, fontSize: typography.fontSizeBase, color: colors.text }}>
                {VOICE_LISTEN_LINE}
            </Text>
            <Button testID="voice-notes-copy-listen" label={state.listenCopied ? "Copied" : "Copy command"} variant="ghost" onPress={copyListenLine} />
        </View>
    )
}
