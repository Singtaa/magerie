// `magerie voice` (docs/design/voice-notes.md section 10): waits for the poke
// the person sends from the Voice Notes panel, for an agent's shell, and
// `--read n` (or `3,4,5`), the whole note, or notes, the poke names (kept in the app, off the board).
// Not an
// MCP tool: the shell command is the one road, so any harness that runs a
// shell hears it, and `--listen` (calls back to back, run as a background
// command) has no tool-call cut. Each call carries the name the panel lists.

import type { TransportResponse } from "../magerie"
import {
    leaveVoice, noVoiceNotes, parseVoiceTime, readVoiceNote, readVoiceNotes, SPEECH_OFF, trackNode, voiceNoteTrack, voiceNoteTrackJson, voiceAgentRefused, voiceNotesOn, voiceNotesHidden, voiceNotesSwitch, voiceTrackAt, voiceTrackOver,
    voiceUnavailable, waitForVoicePoke,
} from "../voice"

/** Under the shell's own 50 s per call (`magerie` cli()). */
const VOICE_WAIT_MAX_SECONDS = 45

/** 200 with the poke; 200 and an empty body when none came in `wait`
 *  seconds; with `leave`, 200 and what left; with `read`, 200 and the note
 *  (`plain`: Magerie's guesses left out; `track`: its track, JSON; `at`:
 *  that moment of it; `over`: the spans on that node), 422 when this window
 *  has none by that number or the time or node is not in it; 422 where Voice
 *  Notes does not run or is switched off, and for an `agent` ("claudeCode",
 *  "codex") it is not offered with or whose background `listen` nobody would
 *  hear. `try` lets one not offered in, in a development build. */
export async function answerVoiceOp(op: {
    listener?: unknown; name?: unknown; folder?: unknown; session?: unknown; terminal?: unknown; wait?: unknown; leave?: unknown; read?: unknown
    plain?: unknown; track?: unknown; at?: unknown; over?: unknown; agent?: unknown; listen?: unknown; try?: unknown
}): Promise<TransportResponse> {
    if (voiceNotesHidden()) return text(422, "magerie: Voice Notes is not in this version of Magerie yet.")
    // A note handed on reads after the speech addon is gone too.
    const reads = op.read !== undefined && voiceUnavailable() === SPEECH_OFF
    if (!voiceNotesSwitch() && !reads) {
        const why = voiceUnavailable()
        return text(422, `magerie: ${why === SPEECH_OFF ? "Voice Notes is off. " : ""}${why}`)
    }
    if (!voiceNotesOn()) return text(422, "magerie: Voice Notes is off. The person can turn it on in Magerie's Settings, under Integrations.")
    if (op.read !== undefined) return readOp(op)
    const listener = typeof op.listener === "string" ? op.listener.slice(0, 80) : ""
    const name = typeof op.name === "string" ? op.name.trim().slice(0, 60) : ""
    const folder = typeof op.folder === "string" ? op.folder.trim().slice(0, 60) : ""
    const session = typeof op.session === "string" ? op.session.slice(0, 120) : ""
    const terminal = typeof op.terminal === "string" ? op.terminal.slice(0, 80) : ""
    if (op.leave === true) {
        // Disconnect: off the list at once, whatever call it had waiting.
        const who = name || "that listener"
        return leaveVoice(listener, name, folder, session) > 0
            ? text(200, `Disconnected: ${who} is off the Voice Notes list.`)
            : text(200, `Not listed: no agent named ${who} was listening.`)
    }
    const refused = voiceAgentRefused(String(op.agent ?? ""), op.listen === true, op.try === true && magerie.isDevBuild)
    if (refused) return text(422, `magerie: ${refused}`)
    const raw = typeof op.wait === "number" && Number.isFinite(op.wait) ? op.wait : VOICE_WAIT_MAX_SECONDS
    const seconds = Math.min(VOICE_WAIT_MAX_SECONDS, Math.max(0, raw))
    const poke = await waitForVoicePoke(listener, name, seconds * 1000, folder, session, terminal)
    return text(200, poke ?? "")
}

function readOp(op: { read?: unknown; plain?: unknown; track?: unknown; at?: unknown; over?: unknown }): TransportResponse {
    const asked = String(op.read).split(",").map(Number)
    if (asked.length > 1) {
        if (op.track === true || op.at !== undefined || op.over !== undefined) return text(422, "magerie: one note's track at a time.")
        const notes = readVoiceNotes(asked, op.plain === true)
        return notes !== null ? text(200, notes) : text(422, `magerie: ${noVoiceNotes(asked)}`)
    }
    const n = asked[0]
    const note = Number.isInteger(n) ? readVoiceNote(n, op.plain === true) : null
    if (note === null) return text(422, `magerie: ${noVoiceNotes([Number.isInteger(n) ? n : String(op.read)])}`)
    if (op.track === true) {
        const json = voiceNoteTrackJson(n)
        return json !== null ? { status: 200, contentType: "application/json", body: json } : text(422, `magerie: voice note ${n} has no track.`)
    }
    if (op.at === undefined && op.over === undefined) return text(200, note)
    const track = voiceNoteTrack(n)
    if (!track) return text(422, `magerie: voice note ${n} has no track.`)
    if (op.at !== undefined) {
        const ms = parseVoiceTime(String(op.at))
        if (ms === null || ms < 0) return text(422, `magerie: --at takes a time as the note writes it (1:02.50), in seconds (62.5s) or in ms (62500), not "${String(op.at)}".`)
        if (ms > track.durationMs + 1000) return text(422, `magerie: voice note ${n} is ${(track.durationMs / 1000).toFixed(1)} s long.`)
        return text(200, voiceTrackAt(track, ms))
    }
    const node = trackNode(track, String(op.over))
    if (!node) return text(422, `magerie: nothing in voice note ${n} was on a node "${String(op.over)}". Its nodes: ${Object.entries(track.nodes).map(([id, x]) => `${x.label} (${id})`).join(", ") || "none"}.`)
    return text(200, voiceTrackOver(track, node))
}

function text(status: number, body: string): TransportResponse {
    return { status, contentType: "text/plain; charset=utf-8", body: body.replace(/\n+$/, "") }
}
