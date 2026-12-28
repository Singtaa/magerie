// Shared by the code-source nodes (JavaScript, Plot, Shader): editor body,
// declaration-driven side ports, per-language completion; the live render is
// downstream. A node whose declared inputs get controls (the Shader node)
// keeps its body to the editor, like the Text node: settings open from a gear
// in the pill, and a compile error is an underline plus a pill chip
// (CodeSettingsPanel.tsx).

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text } from "../components"
import { CodeEditor, javascriptCompletionProvider, slCompletionProvider } from "../editor"
import { useColors, useNodeGraph, useTypography, useSpacing, MONOSPACE_FONT_FAMILY } from "../theme"
import { nodeBorderStyle } from "./nodeBorder"
import { useNodeShell, useResize } from "./hooks"
import { NodeTitlePill, PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "./Node"
import { ExportBadge, RunButton, ERROR_TINT, StaleDot } from "./NodeBadges"
import { useNodeStatus } from "./nodeStatus"
import { calculateNodeMinSize } from "./nodeFactory"
import type { SharedTransform, PointerEvent } from "../styles"
import type { CodeEditorMarks, CompletionProvider } from "../editor"
import type { CodeSourceLanguage, ParameterSchema } from "../nodes"
import { getCodeSource, nodeRegistry } from "../nodes"
import { NodeParameters } from "./controls"
import type { NodeParametersProps } from "./controls"
import { codeInputControls, isCodeInputKey, withCodeInputValue } from "./codeInputControls"
import { CodeErrorChip, CodeSettingsBadge, CodeSettingsPanel } from "./CodeSettingsPanel"

/** None for Plot. */
const CODE_COMPLETIONS: Partial<Record<CodeSourceLanguage, CompletionProvider>> = {
    javascript: javascriptCompletionProvider,
    sl: slCompletionProvider,
}

export function codeCompletionsFor(language: CodeSourceLanguage): CompletionProvider | undefined {
    return CODE_COMPLETIONS[language]
}

const COMMIT_DEBOUNCE_MS = 500
const SETTINGS_PANEL_MIN_WIDTH = 240
/** Under a frame, so it looks at least once per host frame. */
const COMMIT_POLL_MS = 8

import {
    NODE_WIDTH,
    NODE_HEIGHT,
    RESIZE_HANDLE_SIZE,
    type Connection,
    type GraphNode,
    type NodeChromeHandlers,
} from "./types"
import type { ChangePhase } from "../utils"
import type { NodeBodyProps } from "./graphNodeSlotCtx"

export interface CodeNodeProps {
    node: GraphNode
    getScale: () => number
    isSelected: boolean
    isDragging?: boolean
    isHidden?: boolean
    language: CodeSourceLanguage
    /** Also derives testIDs. */
    nodeType: string
    completionProvider?: CompletionProvider
    /** For completion popups. */
    onSetOverlay?: (overlay: React.ReactElement | null) => void
    /** Execute-time error, shown when there is no compile error
     *  (params._error). */
    runtimeError?: string
    chrome: NodeChromeHandlers
    onParamChange?: (nodeId: string, paramKey: string, value: unknown, phase?: ChangePhase) => void
    /** Fires directive-port sync when the code changes (`//@input` lines
     *  drive this node's dynamic input ports). */
    onButtonPress?: (nodeId: string, nodeType: string, buttonKey: string) => void
    codeFontSize?: number
    /** The commit debounce's clock (NodeGraph's `codeEditClock`). Omitted =
     *  a plain `setTimeout`, the app's path. */
    editClock?: () => number
    sharedTransform?: SharedTransform
    onToggleExport?: (nodeId: string) => void
    exportClassification?: "input" | "output" | "ignored"
    /** F2; see EditableLabel.editTrigger. */
    renameTrigger?: number
    /** Sorted, comma-joined (wiredCodeInputs). Wired inputs show as driven. */
    wiredInputs?: string
    /** ctx.openDropdown for the controls' selects; `onSelect` replaces the
     *  portal's own param write. */
    onOpenDropdown?: (
        nodeId: string,
        ...rest: [...Parameters<NonNullable<NodeParametersProps["onOpenDropdown"]>>, onSelect?: (value: string) => void]
    ) => void
}

/** A string, so a memoised node re-renders only when the set changes. */
export function wiredCodeInputs(node: GraphNode, connections: readonly Connection[]): string {
    const prefix = `${node.id}-in-`
    const names: string[] = []
    for (const c of connections) {
        if (c.toNodeId !== node.id) continue
        const port = c.toPortId.startsWith(prefix) ? c.toPortId.slice(prefix.length) : c.toPortId.startsWith("in-") ? c.toPortId.slice(3) : undefined
        if (port !== undefined) names.push(port)
    }
    return names.sort().join(",")
}

/** All but the code itself (the Output group, where there is one). */
function blockDefinitionSchemas(nodeType: string): Record<string, ParameterSchema> {
    const rows: Record<string, ParameterSchema> = {}
    for (const [key, schema] of Object.entries(nodeRegistry.get(nodeType)?.parameters ?? {})) {
        if (key !== "code") rows[key] = schema
    }
    return rows
}

export const CodeNode = memo(function CodeNode({
    node,
    getScale,
    isSelected,
    isDragging: isDraggingProp,
    isHidden,
    language,
    nodeType,
    completionProvider,
    onSetOverlay,
    runtimeError,
    chrome,
    onParamChange,
    onButtonPress,
    codeFontSize = 14,
    editClock,
    sharedTransform,
    onToggleExport,
    exportClassification,
    renameTrigger,
    wiredInputs,
    onOpenDropdown,
}: CodeNodeProps) {
    const {
        onSelect, onMove, onDragStart, onDragEnd, onClickEnd, onContextMenu, onResize, onResizeEnd,
        onHover, onHoverEnd, onRename,
    } = chrome
    const colors = useColors()
    const ng = useNodeGraph()
    const typo = useTypography()
    const sp = useSpacing()
    const nodeWidth = node.width ?? NODE_WIDTH
    const nodeHeight = node.height ?? NODE_HEIGHT
    const minSize = useMemo(
        () => calculateNodeMinSize(node.type, node.params as Record<string, unknown> | undefined),
        [node.type, node.params],
    )

    const { isDragging, dragHandlers, bodyHandlers, nodeTestId } = useNodeShell({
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

    const params = node.params as { code?: string; _error?: string } | undefined
    const code = params?.code ?? ""
    // Compile errors win: a source that no longer parses makes an execute-time
    // message stale. A run the pipeline saw fail (#881) shows here too, so a
    // code node has one error display, not this and the title pill's chip.
    const pipelineError = useNodeStatus().error
    const errorMessage = params?._error || runtimeError || pipelineError || ""

    // Not reassigned from the `code` prop in render: interim updates skip
    // setNodes, so the prop lags keystrokes, and unrelated re-renders would
    // overwrite uncommitted text. External commits sync in the effect below;
    // keystrokes write the ref in handleChangeText.
    const codeRef = useRef(code)
    useEffect(() => {
        codeRef.current = code
    }, [code])

    // Interim writes skip setNodes so the graph doesn't re-render per
    // keystroke; the final write lands ~500 ms after the last one.
    const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    // With a host clock the poll only decides WHEN to look; it compares the
    // host's clock, so the commit lands on the same host frame however often
    // it fires.
    const editClockRef = useRef(editClock)
    editClockRef.current = editClock
    const scheduleCommit = useCallback(() => {
        if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
        const commit = () => {
            commitTimerRef.current = null
            onParamChange?.(node.id, "code", codeRef.current, "commit")
        }
        const clock = editClockRef.current
        if (!clock) {
            commitTimerRef.current = setTimeout(commit, COMMIT_DEBOUNCE_MS)
            return
        }
        const due = clock() + COMMIT_DEBOUNCE_MS
        const poll = () => {
            const now = editClockRef.current
            if (!now || now() >= due) commit()
            else commitTimerRef.current = setTimeout(poll, COMMIT_POLL_MS)
        }
        commitTimerRef.current = setTimeout(poll, COMMIT_POLL_MS)
    }, [node.id, onParamChange])

    useEffect(() => {
        return () => {
            if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
        }
    }, [])

    // Re-parses `//@input` directives into dynamic ports, debounced 300 ms.
    const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => {
        if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
        syncTimerRef.current = setTimeout(() => {
            syncTimerRef.current = null
            onButtonPress?.(node.id, nodeType, "syncManifest")
        }, 300)
        return () => {
            if (syncTimerRef.current) {
                clearTimeout(syncTimerRef.current)
                syncTimerRef.current = null
            }
        }
    }, [code, node.id, nodeType, onButtonPress])

    const handleChangeText = useCallback((newText: string) => {
        codeRef.current = newText
        scheduleCommit()
    }, [scheduleCommit])

    const handleBlur = useCallback(() => {
        if (commitTimerRef.current) {
            clearTimeout(commitTimerRef.current)
            commitTimerRef.current = null
        }
        onParamChange?.(node.id, "code", codeRef.current, "commit")
    }, [node.id, onParamChange])

    // Flush a pending edit so the latest source runs.
    const handleRun = useCallback((id: string) => {
        if (commitTimerRef.current) {
            clearTimeout(commitTimerRef.current)
            commitTimerRef.current = null
        }
        onParamChange?.(node.id, "code", codeRef.current, "commit")
        onButtonPress?.(id, nodeType, "run")
    }, [node.id, nodeType, onParamChange, onButtonPress])

    // The rows NodeParameters draws for any node, from the manifest.
    const hasInputControls = !!getCodeSource(nodeType)?.inputControls
    const nodeParams = node.params as Record<string, unknown> | undefined
    const manifest = nodeParams?.portManifest as Parameters<typeof codeInputControls>[0]
    const inputValues = nodeParams?.inputValues as Record<string, number[]> | undefined
    // Two rows edited within one uncommitted gesture build on each other
    // (interim writes don't round-trip).
    const inputValuesRef = useRef(inputValues)
    useEffect(() => { inputValuesRef.current = inputValues }, [inputValues])
    const controls = useMemo(
        () => hasInputControls ? codeInputControls(manifest, inputValues) : undefined,
        [hasInputControls, manifest, inputValues],
    )
    const blockSchemas = useMemo(
        () => controls ? { ...controls.schemas, ...blockDefinitionSchemas(nodeType) } : undefined,
        [controls, nodeType],
    )
    const blockParams = useMemo(
        () => controls ? { ...nodeParams, ...controls.values } : {},
        [controls, nodeParams],
    )
    const wiredKeys = useMemo(() => {
        const keys = new Set<string>()
        if (!controls || !wiredInputs) return keys
        for (const name of wiredInputs.split(",")) {
            for (const key of controls.keysByInput.get(name) ?? []) keys.add(key)
        }
        return keys
    }, [controls, wiredInputs])
    const handleControlChange = useCallback((key: string, value: unknown, phase?: ChangePhase) => {
        if (!isCodeInputKey(key)) {
            onParamChange?.(node.id, key, value, phase)
            return
        }
        const next = withCodeInputValue(manifest, inputValuesRef.current, key, value)
        if (!next) return
        inputValuesRef.current = next
        onParamChange?.(node.id, "inputValues", next, phase)
    }, [manifest, node.id, onParamChange])

    const settingsInPill = hasInputControls
    const [settingsOpen, setSettingsOpen] = useState(false)
    const toggleSettings = useCallback(() => setSettingsOpen(v => !v), [])

    // Underlined while the editor text is the committed source.
    const diagnoseFn = getCodeSource(nodeType)?.diagnose
    const diagnostics = useMemo(() => diagnoseFn?.(code) ?? [], [diagnoseFn, code])
    const marks = useMemo<CodeEditorMarks | undefined>(
        () => diagnostics.length > 0
            ? { text: code, ranges: diagnostics.map(d => ({ start: d.start, end: d.end, color: colors.error })) }
            : undefined,
        [diagnostics, code, colors.error],
    )
    // Select the node first: the editor takes pointer and keys only when
    // selected.
    const [caretRequest, setCaretRequest] = useState<{ offset: number; seq: number } | undefined>(undefined)
    const handleErrorChipPress = useCallback(() => {
        if (!isSelected) onSelect(node.id, { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })
        const offset = diagnostics[0]?.start ?? 0
        setCaretRequest(prev => ({ offset, seq: (prev?.seq ?? 0) + 1 }))
    }, [isSelected, onSelect, node.id, diagnostics])

    // One code commit, so one undo. Diagnostics are of the COMMITTED source;
    // with typing pending their offsets may be stale, so that text is
    // committed instead and the chip re-reads.
    const firstFix = diagnostics[0]?.fix
    const handleErrorFix = useCallback(() => {
        const d = diagnostics[0]
        if (!d?.fix) return
        if (commitTimerRef.current) {
            clearTimeout(commitTimerRef.current)
            commitTimerRef.current = null
        }
        if (codeRef.current !== code) {
            onParamChange?.(node.id, "code", codeRef.current, "commit")
            return
        }
        const next = code.slice(0, d.start) + d.fix.replacement + code.slice(d.end)
        codeRef.current = next
        onParamChange?.(node.id, "code", next, "commit")
    }, [diagnostics, code, node.id, onParamChange])

    const openDropdownRef = useRef(onOpenDropdown)
    openDropdownRef.current = onOpenDropdown
    const controlChangeRef = useRef(handleControlChange)
    controlChangeRef.current = handleControlChange
    // A uniform's [Enum] dropdown is a row of inputValues, not a param: route
    // the pick through the controls' mapping, or the portal writes the row's
    // key onto the node.
    const handleOpenDropdown = useCallback<NonNullable<NodeParametersProps["onOpenDropdown"]>>(
        (paramKey, screenPosition, width, options, currentValue, parseValue) => {
            const onSelect = isCodeInputKey(paramKey) ? (v: string) => controlChangeRef.current(paramKey, v, "commit") : undefined
            openDropdownRef.current?.(node.id, paramKey, screenPosition, width, options, currentValue, parseValue, onSelect)
        },
        [node.id],
    )

    const editorTestId = `${nodeType}-editor-${node.id}`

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
                    // Explicit dims, not flex:1: handleNodeResize sets them on
                    // this testID during a drag, and with flex they'd outlive
                    // the drag, leaving the body stuck at the dragged size after
                    // a programmatic resize (Alt+F fit).
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: effectiveWidth,
                    height: effectiveHeight,
                    backgroundColor: colors.nodeBackground,
                    borderRadius: 0,
                    ...nodeBorderStyle(ng, colors, { selected: isSelected, hidden: isHidden }),
                    glow: isSelected
                        ? { radius: ng.nodeSelectedGlowRadius, color: ng.nodeSelectedGlowColor }
                        : { radius: ng.nodeShadowRadius, color: ng.nodeShadowColor },
                    overflow: "hidden",
                }}
                onPointerEnter={() => onHover?.(node.id)}
                onPointerLeave={() => onHoverEnd?.(node.id)}
                onPointerDown={bodyHandlers.onPointerDown}
                onPointerMove={bodyHandlers.onPointerMove}
                onPointerUp={bodyHandlers.onPointerUp}
            >
                <View
                    style={{
                        flex: 1,
                        pointerEvents: isSelected ? "auto" : "none",
                    }}
                    onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                >
                    <CodeEditor
                        testID={editorTestId}
                        value={code}
                        onChangeText={handleChangeText}
                        onBlur={handleBlur}
                        language={language}
                        showLineNumbers={true}
                        fontSize={codeFontSize}
                        color={colors.text}
                        backgroundColor={colors.background}
                        completionProvider={completionProvider}
                        onCompletionsChange={completionProvider ? onSetOverlay : undefined}
                        marks={marks}
                        caretRequest={caretRequest}
                        style={{
                            flex: 1,
                            flexShrink: 1,
                            paddingHorizontal: 8,
                            paddingVertical: 6,
                            borderRadius: 0,
                            focusedBorderColor: "transparent",
                        }}
                    />
                </View>
                {errorMessage && !settingsInPill ? (
                    <View
                        style={{
                            position: "absolute",
                            left: 0,
                            right: 0,
                            bottom: 0,
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            backgroundColor: ERROR_TINT,
                        }}
                        onPointerDown={(e: PointerEvent) => e.stopPropagation()}
                    >
                        <Text
                            testID={`${nodeType}-error-${node.id}`}
                            style={{
                                color: colors.errorText,
                                fontSize: typo.fontSizeBase,
                                fontFamily: MONOSPACE_FONT_FAMILY,
                                textOverflow: "ellipsis",
                            }}
                            numberOfLines={2}
                        >
                            {errorMessage}
                        </Text>
                    </View>
                ) : null}
                <StaleDot testID={`node-stale-dot-${node.id}`} />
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
                    label={node.label}
                    errorChip={false}
                    dragHandlers={dragHandlers}
                    onRename={onRename}
                    editTrigger={renameTrigger}
                    onContextMenu={onContextMenu ? (pos) => onContextMenu(node.id, pos) : undefined}
                    trailingContent={
                        (nodeType === "javascript" || onToggleExport || settingsInPill) ? (
                            <>
                                {settingsInPill && errorMessage ? (
                                    <CodeErrorChip
                                        nodeId={node.id}
                                        nodeType={nodeType}
                                        message={errorMessage}
                                        more={Math.max(0, diagnostics.length - 1)}
                                        fixTitle={firstFix?.title}
                                        onPress={handleErrorChipPress}
                                        onFix={handleErrorFix}
                                    />
                                ) : null}
                                {settingsInPill ? (
                                    <CodeSettingsBadge nodeId={node.id} nodeType={nodeType} open={settingsOpen} onToggle={toggleSettings} />
                                ) : null}
                                {onToggleExport ? (
                                    <ExportBadge
                                        nodeId={node.id}
                                        exported={!!node.exported}
                                        onToggleExport={onToggleExport}
                                        classification={exportClassification}
                                    />
                                ) : null}
                                {nodeType === "javascript" ? (
                                    <RunButton nodeId={node.id} onRun={handleRun} />
                                ) : null}
                            </>
                        ) : null
                    }
                />
            </View>

            {settingsInPill && settingsOpen && blockSchemas ? (
                <CodeSettingsPanel
                    nodeId={node.id}
                    nodeType={nodeType}
                    top={effectiveHeight + PILL_BELOW_GAP + NODE_TITLE_PILL_HEIGHT + sp.sm}
                    width={Math.max(effectiveWidth, SETTINGS_PANEL_MIN_WIDTH)}
                >
                    <View testID={`${nodeType}-controls-${node.id}`} style={{ flexShrink: 0 }}>
                        <NodeParameters
                            nodeId={node.id}
                            nodeType={nodeType}
                            params={blockParams}
                            parameters={blockSchemas}
                            flushTop
                            connectedParamKeys={wiredKeys}
                            onChange={handleControlChange}
                            onOpenDropdown={onOpenDropdown ? handleOpenDropdown : undefined}
                        />
                    </View>
                </CodeSettingsPanel>
            ) : null}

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

export function CodeBody({ node, facts, ctx, isSelected, isDragging, isHidden, sharedTransform, chrome, renameTrigger }: NodeBodyProps) {
    // Registered for codeSource only.
    const codeSource = getCodeSource(node.type)!
    return (
        <CodeNode
            node={node}
            getScale={ctx.getScale}
            isSelected={isSelected}
            isDragging={isDragging}
            isHidden={isHidden}
            language={codeSource.language}
            nodeType={node.type}
            completionProvider={codeCompletionsFor(codeSource.language)}
            onSetOverlay={ctx.setCodeNodeOverlay}
            runtimeError={facts.runtimeError} wiredInputs={facts.wiredCodeInputs}
            chrome={chrome}
            onParamChange={ctx.onParamChange}
            onButtonPress={ctx.onButtonPress} onOpenDropdown={ctx.openDropdown}
            codeFontSize={ctx.codeFontSize} editClock={ctx.codeEditClock}
            sharedTransform={sharedTransform}
            onToggleExport={ctx.onToggleExport}
            exportClassification={facts.exportClassification}
            renameTrigger={renameTrigger}
        />
    )
}
