// A native <magerie-terminal> bound to a PTY session. The session is
// EPHEMERAL: started on demand, killed on unmount, never serialized.
//
// Clicking the terminal focuses the native element (which consumes ALL keys)
// and selects the node without a drag; the node moves by its pill or border.
// Focus suppresses board shortcuts while typing.

import React, { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { View, Text, Button } from "../components"
import { useColors, useNodeGraph } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell, useResize } from "./hooks"
import { useTextInputFocus } from "../keybindings"
import { boardControl } from "../board-control"
import { useDocumentOptional } from "../context"
import { isDraftPath } from "../document"
import { noteTerminalSession } from "../record"
import { subscribeVoiceState, voiceHeldTo } from "../voice"
import { calculateNodeMinSize } from "./nodeFactory"
import { takeStartAsk } from "./startAsks"
import { NodeTitlePill } from "./Node"
import type { SharedTransform, PointerEvent } from "../styles"
import type { TerminalNodeParams } from "../node-types"
import { StaleDot } from "./NodeBadges"
import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type GraphNode,
    type NodeChromeHandlers,
} from "./types"
import type { ChangePhase } from "../utils"
import type { NodeBodyProps } from "./graphNodeSlotCtx"

// Must match TerminalElement's kPadding.
const TERMINAL_PADDING = 6
/** The shortest time between two sizes told to the shell during a drag. */
const RESIZE_SYNC_MS = 120

/** TerminalElement's own formulas (stride ascent+descent+leading, width the
 *  advance of "0"), so cols/rows agree with the painted grid. */
export function terminalCellSize(fontSize: number): { width: number; height: number } {
    const style = { fontFamily: "monospace", fontSize, osTextScale: false }
    const fm = magerie.getFontMetrics(style)
    const height = Math.ceil(fm.ascent + fm.descent + fm.leading)
    const width = magerie.measureText("0", style)?.width ?? 0
    return {
        width: width > 0 ? width : fontSize * 0.6,
        height: height > 0 ? height : fontSize * 1.3,
    }
}

function gridForSize(width: number, height: number, cell: { width: number; height: number }) {
    return {
        cols: Math.max(2, Math.floor((width - 2 * TERMINAL_PADDING) / cell.width)),
        rows: Math.max(2, Math.floor((height - 2 * TERMINAL_PADDING) / cell.height)),
    }
}

export interface TerminalNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    /** Gates the keyboard grab: a group selection must not steal keys. */
    isSoleSelected?: boolean
    isDragging?: boolean
    isHidden?: boolean
    chrome: NodeChromeHandlers
    onParamChange?: (nodeId: string, paramId: string, value: unknown, phase?: ChangePhase, transient?: boolean, dirties?: boolean) => void
    sharedTransform?: SharedTransform
    renameTrigger?: number
}

export const TerminalNode = memo(function TerminalNode({
    node,
    getScale,
    isSelected,
    isSoleSelected,
    isDragging: isDraggingProp,
    isHidden,
    chrome,
    onParamChange,
    sharedTransform,
    renameTrigger,
}: TerminalNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    const params = (node.params ?? {}) as Partial<TerminalNodeParams>
    const fontSize = params.fontSize ?? 13

    const available = magerie.terminal.isAvailable()
    const cell = useMemo(() => terminalCellSize(fontSize), [fontSize])

    // Cwd: the saved document's folder, else home (a draft's tempDir is
    // nobody's). Read at spawn via a ref, so a later Save As applies to a
    // Restart. The document's own folder, not its working copy's.
    const doc = useDocumentOptional()
    const docPath = doc?.handle?.documentPath ?? null
    const shellCwdRef = useRef<string | undefined>(undefined)
    shellCwdRef.current = docPath && !isDraftPath(docPath) && magerie.fs
        ? magerie.fs.dirname(docPath)
        : undefined

    const [sessionId, setSessionId] = useState("")
    const hears = useSyncExternalStore(subscribeVoiceState, () => voiceHeldTo(sessionId))
    const [exitCode, setExitCode] = useState<number | null>(null)
    const [shellTitle, setShellTitle] = useState("")
    const sessionRef = useRef("")
    const sizeRef = useRef({ width: nodeWidth, height: nodeHeight })
    sizeRef.current = { width: nodeWidth, height: nodeHeight }
    // A running shell holds one unit of board-control demand, keeping the MCP
    // server up; the spawn waits for it because the PTY inherits
    // MAGERIE_MCP_URL at spawn.
    const releaseDemandRef = useRef<(() => void) | null>(null)
    const startingRef = useRef(false)
    const [starting, setStarting] = useState(false)

    const startSession = useCallback(() => {
        if (!available || sessionRef.current || startingRef.current) return
        startingRef.current = true
        setStarting(true)
        if (!releaseDemandRef.current) releaseDemandRef.current = boardControl.acquire()
        void boardControl.whenResolved().then(() => {
            if (!startingRef.current) return  // stopped meanwhile
            startingRef.current = false
            setStarting(false)
            const { width, height } = sizeRef.current
            const grid = gridForSize(width, height, cell)
            const id = magerie.terminal.createSession(grid.cols, grid.rows, shellCwdRef.current)
            sessionRef.current = id
            setSessionId(id)
            noteTerminalSession(node.id, id)
            setExitCode(null)
            setShellTitle("")
        })
    }, [available, cell, node.id])

    const stopSession = useCallback(() => {
        startingRef.current = false
        setStarting(false)
        if (sessionRef.current) {
            magerie.terminal.killSession(sessionRef.current)
            sessionRef.current = ""
            setSessionId("")
            noteTerminalSession(node.id, "")
        }
        releaseDemandRef.current?.()
        releaseDemandRef.current = null
    }, [node.id])

    // A Terminal the person just added starts at once; any other (a file
    // opened, a paste, an agent's add) shows Start (#1384).
    useEffect(() => {
        if (takeStartAsk(node.id) && available) startSession()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => stopSession, [stopSession])

    // OSC title and exit only; frames render without React.
    useEffect(() => {
        if (!sessionId) return
        const timer = setInterval(() => {
            const status = magerie.terminal.getStatus(sessionId)
            if (!status) return
            if (!status.running) {
                setExitCode(status.exitCode)
                releaseDemandRef.current?.()
                releaseDemandRef.current = null
            } else if (status.title !== undefined) {
                setShellTitle((prev) => (prev === status.title ? prev : status.title))
            }
        }, 500)
        return () => clearInterval(timer)
    }, [sessionId])

    const { onFocus: focusGained, onBlur: focusLost } = useTextInputFocus()

    // No "agent connected" indicator on purpose: MCP has no reliable
    // end-of-session signal, and a stale one is worse than none.

    // As the SOLE selection with the shell running, it takes focus; otherwise
    // it hands focus back (an empty-board click reassigns nothing natively).
    // Both hops are deferred out of the selection mutation.
    const running = sessionId !== "" && exitCode === null
    useEffect(() => {
        if (isSoleSelected && running) {
            const t = setTimeout(() => {
                magerie.setFocusByTestId(`terminal-view-${node.id}`)
            }, 0)
            return () => clearTimeout(t)
        }
        // Releasing on group-select is the load-bearing half: a group always
        // starts with a sole-select tick that grabs focus.
        const t = setTimeout(() => {
            if (magerie.getFocusedTestId() === `terminal-view-${node.id}`) {
                magerie.setFocusByTestId("node-graph")
            }
        }, 0)
        return () => clearTimeout(t)
    }, [isSoleSelected, running, node.id])

    const minSize = useMemo(() => calculateNodeMinSize(node.type), [node.type])

    const { isDragging, dragHandlers, bodyStandsDown, bodyHandlers, nodeTestId } = useNodeShell({
        nodeId: node.id,
        isSelected,
        onSelect,
        onMove,
        onDragStart,
        onDragEnd,
        onClickEnd,
        onContextMenu,
        isDragging: isDraggingProp,
    })

    // Cmd+= / Cmd+-: the element lets non-clipboard Cmd chords bubble, so catch
    // them before the board. fontSize is an undoable param.
    const handleShellKeyDown = useCallback((e: {
        key: string
        metaKey: boolean
        ctrlKey: boolean
        stopPropagation: () => void
        preventDefault: () => void
    }) => {
        if (!e.metaKey && !e.ctrlKey) return
        if (e.key !== "=" && e.key !== "+" && e.key !== "-") return
        e.stopPropagation()
        e.preventDefault()
        const next = Math.min(32, Math.max(8, fontSize + (e.key === "-" ? -1 : 1)))
        if (next !== fontSize) onParamChange?.(node.id, "fontSize", next, "commit")
    }, [fontSize, node.id, onParamChange])

    const { isResizing, currentWidth: resizeWidth, currentHeight: resizeHeight, handlers: resizeHandlers } = useResize({
        initialX: node.x,
        initialY: node.y,
        initialWidth: nodeWidth,
        initialHeight: nodeHeight,
        getScale,
        minWidth: minSize.width,
        minHeight: minSize.height,
        onResize: (_x, _y, width, height) => {
            onResize?.(node.id, width, height)
        },
        onResizeEnd: (_x, _y, width, height) => {
            onResizeEnd?.(node.id, width, height)
        },
    })

    const effectiveWidth = isResizing ? resizeWidth : nodeWidth
    const effectiveHeight = isResizing ? resizeHeight : nodeHeight

    // The one place the shell gets its size: from the box the node shows,
    // whoever set it (an edge drag, an agent's resizeNode, undo, #1486) and
    // whatever the cell measures. Mid-drag at most every RESIZE_SYNC_MS: no
    // TIOCSWINSZ per pointer move.
    const { cols, rows } = gridForSize(effectiveWidth, effectiveHeight, cell)
    const lastSyncRef = useRef(0)
    useEffect(() => {
        if (!sessionId) return
        const sync = () => {
            lastSyncRef.current = Date.now()
            magerie.terminal.resizeSession(sessionId, cols, rows)
        }
        const wait = isResizing ? lastSyncRef.current + RESIZE_SYNC_MS - Date.now() : 0
        if (wait <= 0) {
            sync()
            return
        }
        const timer = setTimeout(sync, wait)
        return () => clearTimeout(timer)
    }, [sessionId, cols, rows, isResizing])

    return (
        <View
            style={{
                position: "absolute",
                left: node.x,
                top: node.y,
                width: effectiveWidth,
                height: effectiveHeight,
            }}
            sharedTransform={sharedTransform}
        >
            <View
                testID={nodeTestId}
                style={{
                    // Explicit dims: handleNodeResize sets them on this testID
                    // mid-drag (as MarkdownNode).
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: effectiveWidth,
                    height: effectiveHeight,
                    // eslint-disable-next-line magerie/no-raw-hex-colors -- terminal canvas bg, theme-independent: must byte-match the native session default (TerminalEngine.cpp kTerminalBg) so frame and cells are seamless
                    backgroundColor: "#101014",
                    borderRadius: 0,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden, highlight: hears ? colors.accent : undefined }),
                    // The words said now go to the agent in this Terminal: its frame says so.
                    glow: hears
                        ? { radius: ng.nodeSelectedGlowRadius * 2, color: colors.accent }
                        : isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                }}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                {running ? (
                    // Two-click model: unselected, the shell area is hit-test
                    // transparent (wrapper AND element, which must opt out
                    // itself), so click selects and drag moves. Selected, the
                    // shell owns the pointer, and stopPropagation keeps the node
                    // from dragging under a text selection.
                    <View
                        style={{ flex: 1, pointerEvents: isSelected ? "auto" : "none" }}
                        onPointerDown={isSelected ? (e: PointerEvent) => e.stopPropagation() : undefined}
                        onKeyDown={handleShellKeyDown}
                    >
                        <magerie-terminal
                            testID={`terminal-view-${node.id}`}
                            sessionId={sessionId}
                            fontSize={fontSize}
                            onFocus={focusGained}
                            onBlur={focusLost}
                            style={{ flex: 1, pointerEvents: isSelected ? "auto" : "none" }}
                        />
                    </View>
                ) : (
                    <View
                        style={{
                            flex: 1,
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 8,
                            padding: 16,
                        }}
                        // Or the node's drag capture eats the Start press. Under a
                        // paint tool there is no drag to guard against, and the
                        // stroke reaches what is under it (#912).
                        onPointerDown={bodyStandsDown ? undefined : (e: PointerEvent) => e.stopPropagation()}
                    >
                        {!available ? (
                            <Text
                                testID={`terminal-unavailable-${node.id}`}
                                style={{ color: colors.textSecondary, fontSize: 13 }}
                            >
                                Terminal not available on this platform yet
                            </Text>
                        ) : (
                            <>
                                {exitCode !== null && (
                                    <Text
                                        testID={`terminal-exited-${node.id}`}
                                        style={{ color: colors.textSecondary, fontSize: 12 }}
                                    >
                                        {`Shell exited (code ${exitCode})`}
                                    </Text>
                                )}
                                <Button
                                    testID={`terminal-start-${node.id}`}
                                    label={starting ? "Starting..." : (exitCode !== null ? "Restart Shell" : "Start Shell")}
                                    disabled={starting}
                                    onPress={() => {
                                        stopSession()
                                        startSession()
                                    }}
                                />
                            </>
                        )}
                    </View>
                )}
                <StaleDot testID={`node-stale-dot-${node.id}`} />
            </View>

            {/* Debug mirror: session id and spawn phase. */}
            <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                <Text testID={`terminal-debug-session-${node.id}`}>{sessionId}</Text>
                <Text testID={`terminal-debug-phase-${node.id}`}>{starting ? "starting" : (running ? "running" : "idle")}</Text>
            </View>

            <View style={{
                position: "absolute",
                left: 0,
                top: effectiveHeight,
                width: effectiveWidth,
                pointerEvents: "box-none",
            }}>
                <NodeTitlePill
                    nodeId={node.id}
                    nodeType={node.type}
                    label={node.label ?? (shellTitle !== "" ? shellTitle : undefined)}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                />
            </View>

            {isSelected && onResize && (
                <View
                    testID={`resize-handle-${node.id}`}
                    style={{
                        position: "absolute",
                        right: 0,
                        bottom: 0,
                        width: RESIZE_HANDLE_SIZE,
                        height: RESIZE_HANDLE_SIZE,
                        backgroundColor: colors.nodeSelected,
                    }}
                    onPointerDown={resizeHandlers.onPointerDown}
                    onPointerMove={resizeHandlers.onPointerMove}
                    onPointerUp={resizeHandlers.onPointerUp}
                    onLostPointerCapture={resizeHandlers.onLostPointerCapture}
                />
            )}
        </View>
    )
})

export function TerminalBody({ node, ctx, isSelected, takesKeys, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    return (
        <TerminalNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isSoleSelected={takesKeys}
            isDragging={isDragging}
            isHidden={isHidden}
            chrome={chrome}
            onParamChange={ctx.onParamChange}
            sharedTransform={sharedTransform}
            renameTrigger={renameTrigger}
        />
    )
}
