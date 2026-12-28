// Voice Notes (docs/design/voice-notes.md): hold the talk key and say what you
// mean while you point at the board; let go, and a listening agent gets the line
// that reads the note (`magerie voice --read n`), kept in the app, off the board.

export type {
    VoiceWord, VoiceNodeRef, VoiceActKind, VoiceAct, VoiceMic, VoiceMicPick, VoiceSpot, VoiceMark, VoiceJoinOptions, VoicePhase, VoiceState, VoiceBoard, VoiceHost, VoiceAgent,
    VoiceFinal, ActCapture, VoicePointerFeed, VoiceTrack, VoiceTrackPoint, VoiceTrackStroke, VoiceMediaEvent, VoiceTrackClip, VoiceTrackNode,
    VoiceTrackPicture, VoiceShot, TrackRecording, TrackRecorder, VoicePoke, VoicePiece, VoiceLeftNote, RecordedVoiceNote, VoiceNotesPanelProps, VoiceSkillHarness, VoiceSkillState, VoiceSkillStatus, VoiceSkillOutcome, VoiceSurface, VoiceSurfacePick,
} from "./types"
export { findMarks, markedText, tokensIn } from "./join"
export { createActCapture } from "./capture"
export { noVoiceNotes, readVoiceNote, readVoiceNotes, voiceBoardRecovered, voiceBoardSaved, voiceNoteTrack, voiceNoteTrackJson } from "./notes"
export { waitForVoicePoke, sendVoicePoke, queueVoicePoke, moveVoicePokes, voicePokesWaiting, voiceAgents, subscribeVoiceDelivery, resetVoiceDelivery, leaveVoice } from "./delivery"
export {
    getVoiceState, subscribeVoiceState, setVoiceHost, openVoicePanel, openVoiceNotes, closeVoicePanel, endVoiceNotes, startVoiceNote,
    stopVoiceNote, voicePointerDown, voicePointerMove, voicePointerUp, pickVoiceAgent,
    foldVoicePanel, pickVoiceMic, sendLeftVoiceNote, deleteLeftVoiceNote, voiceBoardChanged, copyListenLine, setVoiceNotesOn, voiceNotesOn, voiceStrokesHeld, voiceHeldTo, beginHold, endHold, cancelHold, holdMayBegin,
} from "./session"
export { keepVoiceLog } from "./guard"
export { listenForTalkKey, talkKey, talkKeyLabel, TALK_KEYS } from "./talkKey"
export { setVoiceSurface, voiceSurface } from "./surface"
export { noteSections, saveVoiceNote } from "./noteWrite"
export { createTrackRecorder } from "./track"
export { parseVoiceTime, playheadAt, voiceTrackAt, voiceTrackOver, trackNode } from "./trackQuery"
export { VOICE_SKILL_MD, VOICE_LISTEN_LINE, voiceAgentNames, voiceAgentRefused, voiceSkillStatus } from "./agentSkill"
export { askSpeechAddonName, SPEECH_OFF, speechAddonName, subscribeVoiceGate, voiceUnavailable } from "./gate"
export { voiceNotesHidden, voiceNotesRun, voiceNotesSwitch, useVoiceNotesSwitch, useVoiceNotesLive } from "./hidden"
export { voiceNames } from "./names"
export { holdLine, micInUse, micSilence, micWarning } from "./mics"
export {
    voiceWindowOn, voiceWindowOff, voiceWindowState, pickVoiceWindow, forgetVoiceWindow, subscribeVoiceWindow, feedVoiceWindow, voiceWindowUnavailable,
} from "./window"
export { voiceLinkState } from "./link"
export { VoiceNotesPanel } from "./VoiceNotesPanel"
