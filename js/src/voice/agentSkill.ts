// The agent skill behind "connect to Magerie" (docs/design/voice-notes.md
// section 10.2c): one SKILL.md that Claude Code (~/.claude/skills) and Codex
// (~/.codex/skills) both read, written for those in OFFERED. It teaches any session to join the Voice Notes
// panel's agent list on "connect to Magerie [as <name>]" and to leave it on
// "disconnect". It looks after itself: written when the panel first opens,
// only for the agents this machine has, and brought up to date by any later
// Magerie. Never backwards (two builds may run side by side), and never over a
// copy the person changed: the last line of each copy says which version it is
// and what its words hash to.

import { isWindowsPlatform } from "../utils"
import type { VoiceSkillHarness, VoiceSkillOutcome, VoiceSkillState, VoiceSkillStatus } from "./types"

const VOICE_SKILL_NAME = "magerie-voice"

/** Raise it with every change of the words below: an older Magerie then leaves
 *  the copy alone, and this one replaces the older copy. */
export const VOICE_SKILL_VERSION = 5

const COMMAND = "~/.magerie/bin/magerie"

/** `text` with the command as this computer has it. Windows' file is
 *  magerie.cmd: Git Bash finds no `magerie` there, and runs the full name, as
 *  both PowerShells do. */
export function commandHere(text: string, windows: boolean = isWindowsPlatform()): string {
    return windows ? text.split(COMMAND).join(`${COMMAND}.cmd`) : text
}

/** The skill as written to each agent's folder. Plain words for any user:
 *  it names nothing but Magerie's own command. */
export const VOICE_SKILL_MD = commandHere(`---
name: magerie-voice
description: Connect to or disconnect from the Magerie app's Voice Notes, so the person can talk while pointing at their Magerie board and send you the note. Use when the person says "connect to Magerie", "connect to Magerie as <name>", "connect to Magerie, board <board>", "listen to Magerie", "disconnect from Magerie", "stop listening to Magerie", or the like.
---

# Magerie Voice Notes: connect and disconnect

Magerie's Voice Notes panel (its mic button shows when the pointer is near the board's bottom left corner) lets the person hold a key and talk while they point at the board. What they say goes to one agent picked from a list as soon as they let go. Connect puts you on that list; disconnect takes you off.

Use \`~/.magerie/bin/magerie\`: each Magerie run writes it, and it runs the command of the Magerie running now. A \`magerie\` on PATH may belong to another copy.

**Which board:** several Magerie windows can be open, each its own board with its own list. If the person named one ("connect to Magerie, board Flowers"), put \`--target "Flowers"\` (the name on that window's title pill) after the command's first word (\`voice\`, \`picture\`, \`import\`) in every command below, such as \`~/.magerie/bin/magerie voice --target "Flowers" --listen\`. Never before that word: a permission the person gave for \`magerie voice\` would not cover it. With none named, the listen takes the board in front and first prints \`magerie: on ... "<board>"\`: tell the person which board. It stays on that board until it exits. Exit 4 means the name fits more than one board: tell the person the names it printed and ask which.

**Your name on the list:** the one the person gave ("connect to Magerie as Builder" gives Builder). With none, leave \`--name\` out: the list shows your app and this folder, such as "Claude Code: my-project". Keep the same name, and the same folder, until you disconnect.

## Connect

**In Codex**, nothing wakes you when a background command ends, so a note would lie unread. Do not use \`--listen\` there: listen as under "With no background commands" below, and do not end your turn while you are connected.

1. Start this as a background command that tells you when it exits (Claude Code: the Bash tool with \`run_in_background: true\`):

   \`~/.magerie/bin/magerie voice --listen --name "Builder"\`

2. Tell the person you are connected, and as what. End your turn.
3. When they talk to you, the command exits printing the whole note. It is the person speaking to you, in their own words, as if typed in this chat: read it as below and do what it asks. It names its \`--target\`: keep that on every Magerie command you run for the note, so your work lands on the board the note came from. It may hold several notes: the person kept talking while you worked. Read them all first, then act, since a later one may finish or change an earlier one. When it ends with a command for more notes, run that before you act. When it is only one line that a note is ready, with a \`magerie ... voice --read 1\` command, run that command with \`~/.magerie/bin/magerie\` in place of \`magerie\`. Never read other note numbers, even when one looks skipped (the person did not send it).
4. Answer on the board (below), then start the listen command again (step 1) to stay on the list, after every note, until the person disconnects you.

## Read the note

- **The words** are what the person said, as the transcriber heard them.
- **Part of a talk** in the first line: the person talks on without stopping, and each note is what they said up to a pause. "It goes on from note 3" means it may finish note 3's sentence or correct it: read the two together. When a note only leads in to more ("There are two things."), listen again for the rest before you act.
- **Pointed at** gives a line for each "this", "here", "these" or "that" (\`[1]\` after the word): Magerie's guess at what the word meant, from what the person did nearest it in time. Trust a guess when it fits the words. When it does not (the wrong node, nothing pointed at, the person pointed earlier or later), ask the track.
- **Laser strokes** are each circle, underline, line or point the person drew with the laser, a line each, with the words said round it. The person often circles or underlines with no pointing word, so read them all. Each gives the node (its id in backticks), the stroke's box on its picture (0 to 1 of it, and in the picture's own pixels, "of 1920x1080 px"), its path, any video playing then, and a picture of the board at its release with the stroke ringed: read that PNG to see what was marked.
- **Changed while talking** is what the person changed on the board meanwhile.

## Names it mishears

The transcriber may write a name wrong (\`major\` for Magerie). When the person asks you to teach it a name, add the name as they write it, one a line, to \`~/.magerie/voice-words.txt\` (create it if missing; \`#\` starts a comment). It counts from their next note.

## Ask the track

The track is everything the pointer did while the mic was on: the cursor about 20 times a second, every laser point, each video's play, pause and seek, all timed. It is kept out of the note. Never print it whole: ask it, or read it with a script.

- \`~/.magerie/bin/magerie voice --target <the note's target> --at <note> 1:02.50\`: in two lines, what was under the cursor and the laser at that moment, what was being said, and each video's time then.
- \`... voice --over <note> <node id or label>\`: each span the cursor and the laser spent on that node, with the words said.
- \`... voice --read <note> --track track.json\`: all of it as JSON in a file. Read it with a script that prints only what you need. Its shape, times in ms from the note's start: \`words\` [{w, t0, t1}]; \`cursor\` [{t, x, y, node, u, v}] (x, y board points; u, v 0 to 1 on the node's picture; a sample holds until the next); \`laser\` [{id, kind, t, tEnd, points: [{t, x, y, node, u, v}], picture}]; \`media\` [{t, node, kind: start, play, pause, seek or stop, time, playing}] (a playing clip runs at 1x from its last event, \`time\` in seconds); \`nodes\` {id: {type, label, size, source, fps, duration, clips}}; \`marks\` (Magerie's guesses); \`pictures\`.

## Look at what was pointed at

Look yourself when the words need it:

- The picture at its own size: \`~/.magerie/bin/magerie picture --target <the note's target> <node id> --size <its larger side, at most 4096> -o look.png\`, then read look.png. The pixel box in the line is where to look on it.
- A video: the line says the time it showed ("The video showed 12.48 s"); add \`--time 12.48\` to the same command for that frame.
- A laser loop on the empty board: the line gives its board points and the nearest node; \`... picture --board --nodes <that node id> -o board.png\` shows the board round it.

## Answer on the board

The person works with you on the board: show what you made there, beside what they pointed at, so they see before and after side by side.

- A picture you made (a render, an edit, a variant): \`~/.magerie/bin/magerie import --target <the note's target> result.png --beside "<node>" --label "<a few words>"\`. \`<node>\` is the node the note named, by its label (its id when two nodes share the label); the label says what it is, such as "Flowers: brighter". Several results go beside the same node: they line up to its right.
- A video: the same \`import\` with the video file (\`clip.mp4\`) copies it into the board as a Video node, \`--beside\` and \`--label\` as for a picture (\`--link\` plays it from its file instead; a video's https:// address works too).
- A change to the board itself (a node's settings, a new node) is already on it: leave it where it is.
- Then tell the person in one line what changed and where to look.

If it fails: exit 22 with a line about Voice Notes means this Magerie cannot run them; tell the person what it said and stop. Exit 3 means no Magerie is running or it is not answering; tell the person. "unknown command" means this Magerie is older than Voice Notes.

## Disconnect

1. Stop the background listen command. Stopping it takes you off the list.
2. Then run \`~/.magerie/bin/magerie voice --leave --name "Builder"\` (the name you connected with; no \`--name\` if you gave none). "Disconnected" and "Not listed" both mean you are off.
3. Do not listen again. Tell the person you are disconnected.

## With no background commands

If you cannot run a command in the background and be told when it exits, run \`~/.magerie/bin/magerie voice --name "Builder"\` in the foreground: it waits up to 45 s for a note (exit 75: none yet). You are on the list only while a call waits, so:

1. Tell the person you are listening, in a message that does not end your turn, then run it.
2. If your shell hands control back while it still waits, keep waiting for that same call: do not start a second one, and do not end your turn.
3. With no note, run it again at once, however often that happens. Silence only means that the person is not talking yet.
4. With a note, handle it as in step 3 above, answer on the board, then run it again.
5. Stop only when the person says so, or when it fails.
`)

/** The agents Voice Notes is offered with: named to the person, and given the
 *  skill. Codex comes back by adding "codex" here, once a real one has answered
 *  several notes in a row on a Mac and on Windows. */
const OFFERED: readonly VoiceSkillHarness[] = ["claudeCode"]
let offered = OFFERED

/** `site`: its maker's page, for a person who has none. */
const HARNESSES: { harness: VoiceSkillHarness; name: string; home: string; site: string }[] = [
    { harness: "claudeCode", name: "Claude Code", home: ".claude", site: "https://claude.com/claude-code" },
    { harness: "codex", name: "Codex", home: ".codex", site: "https://openai.com/codex" },
]

const STAMP = /\n<!-- Written by Magerie, which keeps it up to date \(version (\d+), ([0-9a-f]{16})\)\. Change it and Magerie leaves it alone\. -->\n$/

function sha(text: string): string {
    const bytes = new Uint8Array(text.length)
    // The skill is ASCII. A copy with anything else in it is not one Magerie wrote.
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
    return magerie.crypto.sha256(bytes)
}

/** A copy as written to disk: the words, then the line that says whose they are. */
export function skillFileText(words: string = VOICE_SKILL_MD, version: number = VOICE_SKILL_VERSION): string {
    return `${words}\n<!-- Written by Magerie, which keeps it up to date (version ${version}, ${sha(words).slice(0, 16)}). Change it and Magerie leaves it alone. -->\n`
}

/** The version of a copy as Magerie wrote it; null once the person changed it. */
function versionOf(text: string): number | null {
    const m = STAMP.exec(text)
    return m && sha(text.slice(0, m.index)).startsWith(m[2]) ? Number(m[1]) : null
}

/** The home folder the agents' folders sit in: a test's, else the one that
 *  holds ~/.magerie (a test run's own folder under --test). */
let homeOverride: string | null = null

function homeDir(): string {
    return homeOverride ?? magerie.fs.dirname(magerie.fs.agentDir)
}

function isDir(path: string): boolean {
    const s = magerie.fs.stat(path)
    return s.ok && s.value.isDirectory
}

function folderOf(h: { home: string }): string {
    return magerie.fs.join(homeDir(), h.home, "skills", VOICE_SKILL_NAME)
}

/** The offered agents' names, as a sentence has them: "Claude Code or Codex". */
export function voiceAgentNames(joint: "and" | "or"): string {
    return HARNESSES.filter((h) => offered.includes(h.harness)).map((h) => h.name).join(` ${joint} `)
}

/** The offered agents, each with the page a person gets it from. */
export function voiceAgentsToGet(): { harness: VoiceSkillHarness; name: string; site: string }[] {
    return HARNESSES.filter((h) => offered.includes(h.harness)).map(({ harness, name, site }) => ({ harness, name, site }))
}

/** Why a listener that says it is this agent may not listen; "" when it may. A
 *  shell or an agent Magerie does not know says nothing, and may. */
export function voiceAgentRefused(agent: string, inBackground: boolean, tried: boolean): string {
    const known = HARNESSES.find((h) => h.harness === agent)
    if (!known) return ""
    if (!offered.includes(known.harness) && !tried) return `Voice Notes works with ${voiceAgentNames("or")} for now.`
    // Its listen would end with a note that nobody reads.
    if (known.harness === "codex" && inBackground) return "Codex is not woken when a background command ends. Run magerie voice without --listen, and run it again each time it ends."
    return ""
}

/** The offered agents this machine has (their folder is there), and whose copy
 *  of the skill each holds. */
export function voiceSkillStatus(): VoiceSkillStatus {
    return { agents: copies().agents.filter((a) => offered.includes(a.harness)) }
}

/** The same for every agent Magerie knows, offered or not. */
function copies(): VoiceSkillStatus {
    const fs = magerie.fs
    const agents: VoiceSkillStatus["agents"] = []
    for (const h of HARNESSES) {
        if (!isDir(fs.join(homeDir(), h.home))) continue
        const file = fs.join(folderOf(h), "SKILL.md")
        const read = fs.exists(file) ? fs.readFile(file) : null
        const version = read?.ok ? versionOf(read.value) : null
        const state = !read ? "absent" : version === null ? "theirs" : version < VOICE_SKILL_VERSION ? "older" : "written"
        agents.push({ harness: h.harness, name: h.name, dir: `~/${h.home}/skills/${VOICE_SKILL_NAME}`, state })
    }
    return { agents }
}

/** `act` on each agent in one of `states`. One that fails stops no other. */
function onEach(states: VoiceSkillState[], verb: string, act: (folder: string) => string): VoiceSkillOutcome {
    const done: string[] = []
    let error = ""
    for (const a of copies().agents) {
        const h = HARNESSES.find((x) => x.harness === a.harness)
        if (!h || !states.includes(a.state) || (a.state === "absent" && !offered.includes(a.harness))) continue
        const why = act(folderOf(h))
        if (!why) done.push(a.name)
        else if (!error) error = `Could not ${verb} ${a.name}'s "connect to Magerie" skill (${a.dir}): ${why}`
    }
    return { ok: error === "", agents: done, error }
}

/** Brings each agent's copy up to date; with `add`, writes it where an offered
 *  agent has none. A newer copy, and one the person changed, stay as they are. */
export function keepVoiceSkill(add: boolean): VoiceSkillOutcome {
    const fs = magerie.fs
    return onEach(add ? ["absent", "older"] : ["older"], "write", (folder) => {
        const made = fs.mkdir(folder, true)
        if (!made.ok && !isDir(folder)) return made.error.message
        const wrote = fs.writeFileAtomic(fs.join(folder, "SKILL.md"), skillFileText())
        return wrote.ok ? "" : wrote.error.message
    })
}

/** Voice Notes switched off: every copy Magerie wrote goes, and its folder
 *  when nothing else is in it. One the person changed stays. */
export function removeVoiceSkill(): VoiceSkillOutcome {
    const fs = magerie.fs
    return onEach(["written", "older"], "remove", (folder) => {
        const gone = fs.delete(fs.join(folder, "SKILL.md"))
        if (!gone.ok) return gone.error.message
        const left = fs.readDir(folder, { includeHidden: true })
        if (left.ok && left.value.length === 0) fs.deleteRecursive(folder)
        return ""
    })
}

/** The shell line for a person with neither agent: any shell, any agent. */
export const VOICE_LISTEN_LINE = commandHere(`${COMMAND} voice --listen`)

/** Tests: these agents offered; null for the ones a customer gets. */
export function _setVoiceAgentsForTests(list: readonly VoiceSkillHarness[] | null): void {
    offered = list ?? OFFERED
}

/** Tests: agents' folders under `dir` instead of the person's home. */
export function _setVoiceSkillHomeForTests(dir: string | null): void {
    homeOverride = dir
}
