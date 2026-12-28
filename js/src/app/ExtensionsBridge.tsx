// The person's extensions in the App (docs/develop-your-own-tool.md Part 8):
// the folder scanned and watched, each command in the app's registry (Settings
// > Keyboard Shortcuts, its default key when free), a key or Action Bar slot
// running it on the board an agent's tools reach (mcpAppRefs, so the Agent
// Server may be off), and a card for a folder that does not load.

import React, { useEffect, useMemo, useRef, useState } from "react"
import { AppLayer, ConfirmDialog } from "../components"
import { useCommands } from "../commands"
import { useNotifications } from "../notifications"
import { useSettings } from "../settings"
import { SlotCommandsProvider } from "../action-bar"
import type { ReplayableCommand, SlotCommandHost } from "../action-bar"
import { createMCPContext, getAllResourceHandlers, getAllTools } from "../mcp"
import type { MCPContext } from "../mcp"
import { ExtensionHost, bindExtensionKeys, createExtensionRunner, extensionCommandOf, extensionsForAgents, withGrant } from "../extensions"
import type { ExtensionBoard, ExtensionFolderAsk, ExtensionInfo, ExtensionRunner } from "../extensions"
import { mcpAppRefs } from "./mcpAppRefs"
import type { AppBoardRefs } from "./types"

interface Live {
    host: ExtensionHost
    runner: ExtensionRunner
}

/** Why a slot's extension command cannot run now, or null. */
function unavailableIn(host: ExtensionHost, command: ReplayableCommand): string | null {
    const id = extensionCommandOf(command)
    if (id === null) return null
    if (host.command(id)) return null
    const extensionId = id.slice(0, id.indexOf("."))
    const ext = host.get(extensionId)
    if (!ext) return `${command.title}: the extension "${extensionId}" is not in the extensions folder.`
    const name = ext.manifest?.name ?? ext.id
    if (ext.status === "broken") return `${command.title}: ${name} did not load. ${ext.problem?.message ?? ""}`.trim()
    return `${command.title}: ${name} has no such command now.`
}

/** The card's line: "extension.js:3, setup is not a function". */
function problemLine(info: ExtensionInfo): string {
    const p = info.problem
    if (!p) return ""
    return p.where ? `${p.where.file}:${p.where.line}, ${p.message}` : p.message
}

export function ExtensionsBridge({ board, children }: { board: AppBoardRefs; children: React.ReactNode }): React.ReactElement {
    const boardRef = useRef(board)
    boardRef.current = board
    const { registry } = useCommands()
    const { notify, dismiss } = useNotifications()
    const notifyRef = useRef({ notify, dismiss })
    notifyRef.current = { notify, dismiss }
    const { settings, updateSettings } = useSettings()
    const bindingsRef = useRef(settings.userKeybindings)
    bindingsRef.current = settings.userKeybindings
    // Read at each write; Allow sets it before the run again reads it.
    const grantsRef = useRef(settings.extensionFolderGrants ?? [])
    grantsRef.current = settings.extensionFolderGrants ?? []
    // The folder a run asked for, while its dialog shows: one at a time.
    const [ask, setAsk] = useState<ExtensionFolderAsk | null>(null)
    const askRef = useRef<ExtensionFolderAsk | null>(null)
    const [live, setLive] = useState<Live | null>(null)
    // Moves on each load, reload and removal: the bar re-reads which slot
    // commands can run.
    const [version, setVersion] = useState(0)

    useEffect(() => {
        // A background export's child is no instance of the person's.
        if (magerie.window?.exportJob?.()) return
        const o = () => boardRef.current
        let ctx: MCPContext | null = null
        const extensionBoard = (): ExtensionBoard => {
            ctx ??= createMCPContext(mcpAppRefs(o))
            return { ctx, tools: getAllTools(), resources: getAllResourceHandlers() }
        }
        const host = new ExtensionHost({ grants: () => grantsRef.current })
        const runner = createExtensionRunner(host, {
            board: () => o().graphBridgeRef.current ? extensionBoard() : null,
            log: () => o().historyLogRef?.current ?? null,
            selection: () => {
                const ids = new Set(o().graphBridgeRef.current?.getSelectedNodeIds() ?? [])
                return o().graphRef.current.nodes.filter(n => ids.has(n.id)).map(n => ({ id: n.id, type: n.type, ...(n.label ? { name: n.label } : {}) }))
            },
            windowId: () => extensionBoard().ctx.getActiveWindowId() ?? "main",
            busy: () => magerie.window?.isPointerCaptured?.() === true || o().graphBridgeRef.current?.isStroking() === true,
            notify: (card) => notifyRef.current.notify(card),
            askFolder: (asked) => {
                // A headless board has no one to ask.
                if (magerie.window?.isHeadless?.() === true) return false
                if (askRef.current === null) {
                    askRef.current = asked
                    setAsk(asked)
                }
                return true
            },
        })
        // A card once per new reason a folder does not load; gone when it loads.
        const shown = new Map<string, string>()
        const card = (info: ExtensionInfo | undefined, removedId?: string) => {
            const id = info?.id ?? removedId!
            const reason = info?.problem ? problemLine(info) : ""
            if (!reason) {
                if (shown.delete(id)) notifyRef.current.dismiss(`extension.load.${id}`)
                return
            }
            if (shown.get(id) === reason) return
            shown.set(id, reason)
            const name = info!.manifest?.name ?? id
            notifyRef.current.notify({
                id: `extension.load.${id}`,
                title: info!.status === "broken" ? `${name} didn't load` : `${name}: the change didn't load`,
                body: info!.status === "broken" ? reason : `The last version still runs. ${reason}`,
                tone: "error",
            })
        }
        const off = host.subscribe(({ kind, extension }) => {
            card(kind === "removed" ? undefined : extension, extension.id)
            setVersion(v => v + 1)
        })
        host.scan()
        const keys = bindExtensionKeys(host, { registry, userBindings: () => bindingsRef.current, run: (id) => { runner.run(id, {}, "key") } })
        host.watch()
        const agents = o().extensionsRef
        if (agents) agents.current = extensionsForAgents(host, runner, keys)
        setLive({ host, runner })
        return () => {
            if (agents) agents.current = null
            off()
            keys.stop()
            host.unwatch()
            setLive(null)
        }
    }, [registry])

    const slotCommands = useMemo((): SlotCommandHost | null => {
        if (!live) return null
        return {
            replay(command) {
                const id = extensionCommandOf(command)
                if (id === null) return null
                const why = unavailableIn(live.host, command)
                if (why !== null) return { ok: false, refusal: why }
                // A refusal or failure shows on the runner's card, not twice.
                return { ok: live.runner.run(id, command.params, "slot").success, refusal: "" }
            },
            unavailable: (command) => unavailableIn(live.host, command),
        }
        // `version`: a load, reload or removal changes what can run.
    }, [live, version]) // eslint-disable-line react-hooks/exhaustive-deps

    const answer = (allow: boolean) => {
        const asked = askRef.current
        askRef.current = null
        setAsk(null)
        if (!asked) return
        if (!allow) { asked.declined(); return }
        const next = withGrant(grantsRef.current, { extension: asked.extension, name: asked.name, folder: asked.folder, opens: true })
        grantsRef.current = next
        updateSettings({ extensionFolderGrants: next }, { immediate: true })
        asked.again()
    }

    return (
        <>
            <SlotCommandsProvider value={slotCommands}>{children}</SlotCommandsProvider>
            {ask && (
                <AppLayer name="dialog">
                    {/* The full real path: the person sees exactly which folder. */}
                    <ConfirmDialog
                        title={`${ask.name} wants to open and save files in ${magerie.fs.basename(ask.folder)}.`}
                        message={ask.folder}
                        cancelLabel="Don't Allow"
                        confirmLabel="Allow and Run Again"
                        enterConfirms={false}
                        onConfirm={() => answer(true)}
                        onCancel={() => answer(false)}
                    />
                </AppLayer>
            )}
        </>
    )
}
