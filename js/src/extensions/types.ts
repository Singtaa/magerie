// The public shapes of extensions (README.md). Types only.

import type { ExtensionFolderGrant } from "../settings"
import type { CommandContext, CommandRegistry } from "../commands"
import type { UserKeybinding } from "../keybindings"
import type { ActionLog } from "../actions"
import type { MCPContext, ResourceHandler, ToolHandler } from "../mcp"
import type { NotificationTone } from "../notifications"

export interface ExtensionHostOptions {
    /** The extensions folder; default magerie.fs.extensionsDir. */
    root?: string
    /** The limits, default host.ts's; tests shorten them. */
    loadTimeoutMs?: number
    runTimeoutMs?: number
    /** The folders the person allowed, read at each write; default none. */
    grants?: () => readonly ExtensionFolderGrant[]
}

/** What a run reaches: the board's context and the tools a script calls. */
export interface ExtensionBoard {
    ctx: MCPContext
    tools: ToolHandler[]
    resources: ResourceHandler[]
}

/** `extension.json`, read without running code. */
export interface ExtensionManifest {
    /** The name the person sees. */
    name: string
    version: string
    /** The API it was written for: 1. */
    api: number
}

/** One argument a command declares: `args: { columns: { type: "number", default: 4 } }`. */
export type ExtensionArgSpec =
    | { type: "number"; default?: number; min?: number; max?: number; label?: string }
    | { type: "text"; default?: string; label?: string }
    | { type: "switch"; default?: boolean; label?: string }

export type ExtensionArgKind = ExtensionArgSpec["type"]

/** What `commands.add` recorded at load: everything but `run`. */
export interface ExtensionCommand {
    /** `<extension>.<command>`: the extension's folder name, a dot, its own id. */
    id: string
    /** The command's own id, as `commands.add` was given it. */
    localId: string
    label: string
    /** The default key, as written (`"F5"`, `"Cmd+Shift+P"`); absent for none. */
    key?: string
    args: Record<string, ExtensionArgSpec>
}

/** Where an error is: the file and line the script's own frame names. */
export interface ExtensionWhere { file: string; line: number; column: number }

export interface ExtensionProblem {
    message: string
    where?: ExtensionWhere
}

/** One folder under the extensions folder, as the host last read it. */
export interface ExtensionInfo {
    /** The folder's name: lowercase letters, digits and hyphens. */
    id: string
    dir: string
    /** `loaded`: it has commands to run. `broken`: it never loaded. A
     *  loaded one with a `problem`: its last reload failed, and `commands`
     *  are the last good version's, which still run. */
    status: "loaded" | "broken"
    manifest?: ExtensionManifest
    commands: ExtensionCommand[]
    /** Why it is broken, or why its last reload failed. */
    problem?: ExtensionProblem
    /** Not errors: what `check` points out (an unknown manifest field). */
    warnings: string[]
    /** When extension.js was saved, for the version these commands are: the
     *  file's modified time when it was read, ms since 1970. */
    savedAt?: number
}

/** A folder read afresh (`ExtensionHost.check`), beside what runs now. */
export interface ExtensionCheck {
    info: ExtensionInfo
    /** The version running now, or null when none of it runs. */
    running: ExtensionInfo | null
    /** Whether the version read is the one running: the same source. */
    runsThis: boolean
}

/** The board a run reaches, and what is selected on it. */
export interface ExtensionRunEnv {
    windowId: string
    /** The selected nodes, as `{ id, type, name }`. */
    selection: Array<{ id: string; type: string; name?: string }>
    /** Why no command may run now (the person is mid-stroke or mid-drag), or null. */
    busy: string | null
}

export interface ExtensionRunResult {
    success: boolean
    commandId: string
    /** What `run` returned (null for nothing). */
    value?: unknown
    /** 1, or 0 when it changed nothing or failed. */
    undoSteps: number
    /** The undo step's name: the command's label. */
    undoLabel: string
    files: string[]
    /** The files among them that replaced one there: the old one went to
     *  the Trash first. */
    replaced?: string[]
    console: Array<{ level: string; text: string }>
    calls: number
    ms: number
    /** The most its runtime held at once, and what it left once freed. */
    peakBytes?: number
    leftBytes?: number
    error?: ExtensionProblem & { refused?: { tool: string; args: unknown } }
    /** It wrote to a folder not allowed: the folder (real path) to ask for. */
    needsFolder?: string
    /** An agent's run that asked the person: their answer, when they give it. */
    answer?: Promise<ExtensionFolderAnswer>
}

/** The person's answer to a folder ask: Don't Allow, or Allow and the run it
 *  started again. */
export type ExtensionFolderAnswer = { allowed: false } | { allowed: true; rerun: ExtensionRunResult }

/** extensionsForAgents' options. */
export interface ExtensionAgentOptions {
    /** How long an agent's run that asked waits for the person's answer.
     *  Default AGENT_ANSWER_WAIT_MS, under the shell's 45 s a call. */
    answerWaitMs?: number
}

/** What the host tells its listeners: a load, a reload, a removal. */
export interface ExtensionEvent {
    kind: "loaded" | "broken" | "removed"
    extension: ExtensionInfo
}

/** A default key that stayed unbound, and who holds it. */
export interface HeldKey {
    key: string
    /** The holder's label, as the Shortcuts page names it. */
    heldBy: string
}

export interface ExtensionKeysOptions<T extends CommandContext> {
    /** The app's command registry. */
    registry: CommandRegistry<T>
    /** The person's key bindings now (the `userKeybindings` setting). */
    userBindings: () => readonly UserKeybinding[]
    /** Runs a command, as its key does (the App's runner). */
    run: (commandId: string) => void
}

/** The registry kept in step with an ExtensionHost (`bindExtensionKeys`). */
export interface ExtensionKeys {
    /** The default key this command did not take, and who holds it; null
     *  when it took it, or has none. */
    heldKey(commandId: string): HeldKey | null
    /** Who would hold `key` from `commandId` now (a check's question), or
     *  null when it is free or the command's own. */
    holder(commandId: string, key: string): HeldKey | null
    /** Unregisters every extension command and stops following the host. */
    stop(): void
}

/** Who asked for a run: a key or a slot (the person: a refusal or a failure
 *  shows on a card), or an agent (it is answered, with no card). */
export type ExtensionRunFrom = "key" | "slot" | "agent"

/** A card the runner asks the app to show (notifications' `notify`). */
export interface ExtensionCard {
    id: string
    title: string
    body: string
    tone: NotificationTone
    /** Gone by itself after this long; absent: it stays until dismissed. */
    durationMs?: number
}

/** What a run reads at the press. */
export interface ExtensionRunnerOptions {
    /** The open board, or null with none. */
    board: () => ExtensionBoard | null
    /** The board's undo log, where a run's step lands. */
    log: () => ActionLog | null
    /** The selected nodes now. */
    selection: () => ExtensionRunEnv["selection"]
    windowId: () => string
    /** True while the person has the pointer down on the board. */
    busy: () => boolean
    notify: (card: ExtensionCard) => void
    /** Asks the person to allow a folder; false when no one can be asked
     *  (a headless board). Allowing runs the command again. */
    askFolder?: (ask: ExtensionFolderAsk) => boolean
}

/** A run wrote to a folder not allowed: who asks, and what it runs again. */
export interface ExtensionFolderAsk {
    extension: string
    /** The extension's name, as the dialog says it. */
    name: string
    /** The folder's real path. */
    folder: string
    /** Runs the command again, with the same args, from the same place. */
    again: () => ExtensionRunResult
    /** The person said Don't Allow. */
    declined: () => void
}

export interface ExtensionRunner {
    /** Runs `commandId` with `args` as given (each missing one takes its
     *  default). A run that made a step is the board's last command. */
    run(commandId: string, args: Record<string, unknown>, from: ExtensionRunFrom): ExtensionRunResult
}
