// Voice Notes' view of this window's board (voice/, docs/design/voice-notes.md):
// the board's view, selection, tool, graph and params for the acts and the
// changes, and the undo journal's edits. A note never goes on the board. Not
// in App.tsx, whose size is capped by a ratchet.

import { useEffect, useRef } from "react"
import { keepVoiceLog, listenForTalkKey, setVoiceHost, setVoiceNotesOn, useVoiceNotesSwitch, voiceBoardChanged, voiceWindowOff, voiceWindowOn } from "../voice"
import { onWindowFocusChange } from "../node-graph"
import { useSettingsOptional } from "../settings"
import type { ActiveTool } from "../document"
import { currentInstance, targetId } from "../mcp"
import type { AppBoardRefs } from "./types"

export interface VoiceNotesBridgeProps {
    boardRefs: AppBoardRefs
    activeTool: ActiveTool
    pickTool: (tool: ActiveTool) => void
    /** Moves only when another document replaces this one. */
    documentSwitchKey: number
}

export function VoiceNotesBridge(props: VoiceNotesBridgeProps): null {
    const propsRef = useRef(props)
    propsRef.current = props

    // It comes and goes with the speech addon on Windows. The host, once set, stays:
    // a talk may still end, and the agent picked stays picked.
    const can = useVoiceNotesSwitch()
    const could = useRef(false)
    if (can) could.current = true
    const hosted = could.current
    useEffect(() => {
        if (!hosted) return
        keepVoiceLog()
        const refs = () => propsRef.current.boardRefs
        setVoiceHost({
            getBoard: () => {
                const inside = refs().subgraphPathRef.current
                return {
                    name: refs().documentNameRef.current || "Untitled", target: targetId(), windowId: currentInstance().windowId ?? "",
                    file: refs().filePathRef.current ?? refs().docHandleRef?.current?.documentPath ?? "",
                    draft: refs().filePathRef.current === null,
                    doc: String(propsRef.current.documentSwitchKey),
                    level: inside.map((f) => f.nodeId).join("/"), levelName: inside[inside.length - 1]?.label ?? "",
                }
            },
            getViewport: () => {
                const vp = refs().graphBridgeRef.current?.getViewport()
                return vp ? { x: vp.x, y: vp.y, scale: vp.scale } : null
            },
            getSelection: () => refs().graphBridgeRef.current?.getSelectedNodeIds() ?? [],
            getTool: () => propsRef.current.activeTool,
            setTool: (tool) => propsRef.current.pickTool(tool),
            getGraph: () => {
                const g = refs().graphRef.current
                return {
                    nodes: g.nodes.map((n) => ({ id: n.id, type: n.type, label: n.label, x: n.x, y: n.y, width: n.width, height: n.height })),
                    connections: g.connections.map((c) => ({ id: c.id, fromNodeId: c.fromNodeId, toNodeId: c.toNodeId })),
                }
            },
            getParams: () => Object.fromEntries(refs().graphRef.current.nodes.map((n) => [n.id, { ...n.params }])),
            pictureInfo: (nodeId) => {
                const p = refs().graphRef.current.nodes.find((n) => n.id === nodeId)?.params ?? {}
                const num = (v: unknown) => typeof v === "number" && v > 0 ? v : 0
                const w = num(p.canvasWidth) || num(p.width), h = num(p.canvasHeight) || num(p.height)
                // A video's file; an imported picture's, as the document recorded it.
                const asset = typeof p.assetRef === "string" ? p.assetRef.replace(/^assets\//, "") : ""
                const path = typeof p.sourcePath === "string" && p.sourcePath ? p.sourcePath
                    : asset ? refs().docHandleRef?.current?.document.assets.find((a) => a.id === asset)?.originalPath ?? "" : ""
                return { ...(w && h ? { size: { width: w, height: h } } : {}), ...(path ? { source: path } : {}) }
            },
            videoAt: (nodeId) => refs().playbackStore.videoPlaybackAt(nodeId),
            mediaNow: () => refs().playbackStore.videoSessionsNow(),
            mediaClips: (nodeId) => {
                // Each clip's board node: a Video or Audio Source by its source's guid, else its file.
                const nodes = refs().graphRef.current.nodes
                return refs().playbackStore.videoSessionClips(nodeId).map((c) => {
                    const from = nodes.find((n) => n.id !== nodeId && ((c.guid && n.params?.sourceGuid === c.guid) || (c.path && n.params?.sourcePath === c.path)))
                    return { ...(from ? { node: from.id } : {}), kind: c.kind, source: c.path, start: c.start, duration: c.duration, in: c.in, speed: c.speed }
                })
            },
            subscribeMedia: (listener) => refs().playbackStore.subscribeVideoActions(listener),
            subscribeEdits: (listener) => {
                const log = refs().historyLogRef?.current
                if (!log) return () => {}
                return log.subscribe((e) => { if (e.type === "appended") listener(e.action.kind) })
            },
        })
        return () => setVoiceHost(null)
    }, [hosted])

    // The switch in Settings, here or in another window.
    const settings = useSettingsOptional()?.settings
    const on = settings?.voiceNotes !== false
    useEffect(() => { if (can) setVoiceNotesOn(on) }, [on, can])
    const key = settings?.voiceTalkKey
    useEffect(() => {
        if (!can) return
        listenForTalkKey(on, key)
        return () => listenForTalkKey(false)
    }, [on, key, can])

    // Talking over other apps' windows has a switch of its own, off until turned on:
    // before that no key, no picker and no port. The person's own window only,
    // never a headless app's or an agent's window. Of several, the one used last has it.
    const own = magerie.window?.isHeadless?.() !== true && magerie.window?.isAgentWindow?.() !== true
    const overWindows = settings?.voiceAnyApp === true && on && can && own
    useEffect(() => {
        if (!overWindows) return
        voiceWindowOn()
        const quiet = onWindowFocusChange((focused) => { if (focused) voiceWindowOn() })
        return () => {
            quiet()
            voiceWindowOff()
        }
    }, [overWindows])

    // Another board: the panel lists the notes left unread on it. A save tells of itself (useDocumentSave.ts).
    const file = props.boardRefs.filePathRef.current ?? props.boardRefs.docHandleRef?.current?.documentPath ?? ""
    useEffect(() => { voiceBoardChanged() }, [file, props.documentSwitchKey])

    return null
}
