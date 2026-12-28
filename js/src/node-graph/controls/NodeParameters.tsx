import React, { useRef, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useState } from "react"
import { View, Text, SectionLabel, NodeSectionHeader, Pressable, Icon, FieldTabGroup } from "../../components"
import { useTypography, useColors } from "../../theme"
import { SelectControl } from "./SelectControl"
import { ToggleControl } from "./ToggleControl"
import { NumberControl } from "./NumberControl"
import { ColorControl } from "./ColorControl"
import { TextControl } from "./TextControl"
import { ImageControl } from "./ImageControl"
import { SteppedControl, parseSteppedValue } from "./SteppedControl"
import { ButtonControl } from "./ButtonControl"
import { BrushRangeSlider } from "./BrushRangeSlider"
import { GradientStopsEditor } from "./GradientStopsEditor"
import { CurvePointsEditor } from "./CurvePointsEditor"
import { ToneCurveEditor } from "./ToneCurveEditor"
import { HistogramStrip } from "./HistogramStrip"
import { HueBandStrip } from "./HueBandStrip"
import { nodeRegistry, shownParamSchema } from "../../nodes"
import { NODE_WIDTH, PARAM_CONTAINER_PADDING, PORT_ROW_HEIGHT } from "../../graph-model"
import { isParamRowRendered } from "../nodeFactory"
import { groupedParamPortKeys, groupPortCenterY, PARAM_LOCK_TOGGLE_SIZE } from "../nodeSizing"
import type { ParameterSchema, SteppedParameterSchema, NumberParameterSchema, SliderParameterSchema, ButtonParameterSchema, ColorParameterSchema, TextParameterSchema, GradientParameterSchema, GradientStop, SelectParameterSchema, CurveParameterSchema, ToneCurveParameterSchema } from "../../nodes"
import type { NodeType } from "../../document"
import type { LayoutEvent } from "../../styles"
import type { ChangePhase } from "../../utils"
import type { SteppedValue } from "./types"

// Supports schema-driven dynamic options (resolveOptions / subscribeOptions),
// re-rendering when the source fires (e.g. an async voice list resolving).
function SelectParamControl({
    schema,
    nodeId,
    paramKey,
    value,
    onChange,
    onOpenDropdown,
}: {
    schema: SelectParameterSchema
    nodeId: string
    paramKey: string
    value: string
    onChange: (value: string, phase?: ChangePhase) => void
    onOpenDropdown?: NodeParametersProps["onOpenDropdown"]
}) {
    const [, bump] = useReducer((x: number) => x + 1, 0)
    useEffect(() => {
        if (!schema.subscribeOptions) return
        return schema.subscribeOptions(bump)
    }, [schema])
    const dynamic = schema.resolveOptions?.(value)
    const options = dynamic ?? schema.options
    return (
        <SelectControl
            label={schema.label}
            value={value}
            options={options}
            // Node-scoped: two Blends on one board both have `mode`, and an
            // unscoped id resolves to whichever renders first, silently driving
            // the WRONG node.
            testID={`select-control-${nodeId}-${paramKey}`}
            onChange={onChange}
            hideLabel={schema.hideLabel}
            tooltip={schema.description ? { title: schema.label, description: schema.description } : undefined}
            onOpenDropdown={onOpenDropdown ? (position, width, opts, currentValue) =>
                onOpenDropdown(paramKey, position, width, opts, currentValue) : undefined}
        />
    )
}

/** Unset counts as default; objects (gradient stops, stepped nulls) compare
 *  structurally via JSON, cheap for param-sized values. */
function isParamModified(value: unknown, defaultValue: unknown): boolean {
    if (value === undefined || value === defaultValue) return false
    if (typeof value === "object" || typeof defaultValue === "object") {
        return JSON.stringify(value) !== JSON.stringify(defaultValue)
    }
    return true
}

/** Every control gets a tip when the schema has a description. */
function tipFor(schema: ParameterSchema): { title: string; description: string } | undefined {
    return schema.description ? { title: schema.label, description: schema.description } : undefined
}

/** From the schema's `display` / `unit`. Storage is never rescaled; only
 *  the shown value and typed-edit parsing. */
function sliderFormat(schema: SliderParameterSchema): {
    formatValue?: (v: number) => string
    parseValue?: (text: string) => number
} {
    if (schema.display === "percent") {
        // Resolution follows the step: at 0.001, 0.5% and 1.4% would both
        // read "1%".
        const decimals = (schema.step ?? 0.01) < 0.01 ? 1 : 0
        return {
            formatValue: (v) => `${(v * 100).toFixed(decimals)}%`,
            parseValue: (text) => {
                const n = parseFloat(text.replace("%", "").trim())
                return Number.isFinite(n) ? n / 100 : NaN
            },
        }
    }
    if (schema.unit) {
        const step = schema.step ?? 1
        const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2
        return {
            formatValue: (v) => `${v.toFixed(decimals)}${schema.unit}`,
            parseValue: (text) => parseFloat(text.replace(schema.unit!, "").trim()),
        }
    }
    return {}
}

export interface NodeParametersProps {
    nodeId: string
    nodeType: string
    params: Record<string, unknown>
    /** Shown instead of params for driven/animated values (e.g. Time during
     *  playback). */
    drivenParamValues?: Record<string, number>
    /** alignWithParam ports that are connected: the upstream value drives
     *  the param, so the control is disabled. */
    connectedParamKeys?: ReadonlySet<string>
    /** Driven by a Curve node: the control stays LIVE (drags write at the
     *  playhead, routed upstream) and the label gets "(at playhead)". */
    curveDrivenParamKeys?: ReadonlySet<string>
    /** On a param with an aligned input port: one-gesture curve creation. */
    onAltClickParam?: (paramKey: string) => void
    /** For time-anchored chrome (the curve editor's playhead line). */
    playbackStore?: import("../../pipeline").PlaybackStore
    /** Feeds the histogram strip on capabilities.inputHistogram nodes. */
    getNodeInstanceState?: <T = unknown>(nodeId: string, key: string) => T | undefined
    /** Centre Y of each control, in layout px relative to NodeParameters'
     *  parent (the node body's content area), for aligned ports. */
    onParamLayout?: (paramKey: string, centerY: number) => void
    /** `phase` "live": mid-interaction (slider drag) rather than final. */
    onChange: (paramKey: string, value: unknown, phase?: ChangePhase) => void
    onOpenDropdown?: (
        paramKey: string,
        position: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        parseValue?: (value: string) => unknown
    ) => void
    onButtonPress?: (paramKey: string) => void
    /** Increments on every pointer-down in the node body. Controls with
     *  selection state (GradientStopsEditor) clear it on change; clicks inside
     *  a control must stopPropagation so they don't bump it. */
    paramBlurSignal?: number
    visibleParamKeys?: Set<string>
    /** Managed satellite nodes. */
    readOnly?: boolean
    /** Replaces the definition's `parameters` for nodes whose rows are not all
     *  static (a code node's declared inputs). Groups still come from the
     *  definition. */
    parameters?: Record<string, ParameterSchema>
    /** The rows start at a panel's own top edge (a code node's gear panel):
     *  a section header as the first row sits flush with no groove, since
     *  the panel's border is already the line. A first control row keeps
     *  its padding. */
    flushTop?: boolean
}

export const NodeParameters = React.memo(function NodeParameters({
    nodeId,
    nodeType,
    params,
    drivenParamValues,
    connectedParamKeys,
    curveDrivenParamKeys,
    onAltClickParam,
    playbackStore,
    getNodeInstanceState,
    onParamLayout,
    onChange,
    onOpenDropdown,
    onButtonPress,
    paramBlurSignal,
    visibleParamKeys,
    readOnly,
    parameters: parametersOverride,
    flushTop = false,
}: NodeParametersProps) {
    const typo = useTypography()
    const colors = useColors()

    const definition = nodeRegistry.get(nodeType)
    const parameters = parametersOverride ?? definition?.parameters

    // The baseline for the modified dot. NOT schema.default, which for some
    // keys is the LEGACY fallback for a saved node missing the key (Noise
    // aspect "stretch" while new nodes get "square").
    const freshParams = useMemo(
        () => (definition?.getDefaultParams() ?? {}) as Record<string, unknown>,
        [definition],
    )

    // Fold state is transient, as in BrushNode's sections: a new mount starts
    // from the schema's `collapsed` (true unless false). Never persisted,
    // never in undo.
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => {
        const init = new Set<string>()
        const groups = definition?.parameterGroups
        if (groups) {
            for (const [name, cfg] of Object.entries(groups)) {
                if (cfg.collapsed !== false) init.add(name)
            }
        }
        return init
    })
    const toggleGroup = useCallback((name: string, accordion: boolean) => {
        setCollapsedGroups(prev => {
            // A solo node (parameterGroupsSolo) solos on a plain click too,
            // when the click opens; closing the open one leaves all folded.
            if (accordion || (nodeRegistry.get(nodeType)?.parameterGroupsSolo && prev.has(name))) {
                // Alt-click solos the section.
                const all = Object.keys(nodeRegistry.get(nodeType)?.parameterGroups ?? {})
                return new Set(all.filter(g => g !== name))
            }
            const next = new Set(prev)
            if (next.has(name)) next.delete(name)
            else next.add(name)
            return next
        })
    }, [nodeType])

    const containerYRef = useRef(0)
    const paramMeasurementsRef = useRef(new Map<string, number>())
    const groupMeasurementsRef = useRef(new Map<string, Pick<LayoutEvent, "y" | "height">>())
    const portsByGroup = useMemo(() => onParamLayout && definition && parameters && definition.parameterGroups
        ? groupedParamPortKeys(definition, params, Object.entries(parameters), visibleParamKeys)
        : undefined, [onParamLayout, definition, parameters, params, visibleParamKeys])
    const paddingTop = PARAM_CONTAINER_PADDING / 2

    const reportPositions = useCallback(() => {
        if (!onParamLayout) return
        const containerY = containerYRef.current
        for (const [key, centerY] of paramMeasurementsRef.current) {
            const group = parameters?.[key]?.group
            if (group && collapsedGroups.has(group)) continue
            // centerY includes container padding (onLayout.y is border-box).
            onParamLayout(key, containerY + centerY)
        }
        if (!portsByGroup) return
        for (const [group, keys] of portsByGroup) {
            if (!collapsedGroups.has(group)) continue
            const header = groupMeasurementsRef.current.get(group)
            if (!header) continue
            for (const [index, key] of keys.entries()) {
                onParamLayout(key, containerY + header.y + groupPortCenterY(header.height, keys.length, index))
            }
        }
    }, [onParamLayout, parameters, collapsedGroups, portsByGroup])

    // A lone port fits in the normal header height. Folding can leave that
    // rect unchanged, so publish its saved measurement even without onLayout.
    useLayoutEffect(() => {
        if (portsByGroup?.size) reportPositions()
    }, [portsByGroup, reportPositions])

    const handleContainerLayout = useCallback((e: LayoutEvent) => {
        containerYRef.current = e.y
        reportPositions()
    }, [reportPositions])

    if (!definition || !parameters) {
        return null
    }

    // A slider that tops out at the inputs shown (Switch's Selection) gets that top.
    const parameterEntries = Object.entries(parameters).map(([k, s]) => [k, shownParamSchema(nodeType, k, s, params)] as const)

    if (parameterEntries.length === 0) {
        return null
    }

    const rowGroups = new Map<string, { keys: string[]; type: "stepped" | "number" }>()
    const processedInRow = new Set<string>()

    for (const [key, schema] of parameterEntries) {
        let rowWith: string | undefined
        let groupType: "stepped" | "number" | undefined

        if (schema.type === "stepped" && (schema as SteppedParameterSchema).rowWith) {
            rowWith = (schema as SteppedParameterSchema).rowWith
            groupType = "stepped"
        } else if ((schema.type === "number" || schema.type === "slider") &&
                   ((schema as NumberParameterSchema).rowWith || (schema as SliderParameterSchema).rowWith)) {
            rowWith = (schema as NumberParameterSchema).rowWith ?? (schema as SliderParameterSchema).rowWith
            groupType = "number"
        }

        if (rowWith && groupType) {
            const groupKey = [key, rowWith].sort().join(":")
            if (!rowGroups.has(groupKey)) {
                rowGroups.set(groupKey, { keys: [key, rowWith], type: groupType })
            }
            processedInRow.add(key)
            processedInRow.add(rowWith)
        }
    }

    // MAX halves of range pairs (rangeWith) get no row of their own.
    const rangePartners = new Set<string>()
    for (const [, schema] of parameterEntries) {
        if (schema.type === "slider" && (schema as SliderParameterSchema).rangeWith) {
            rangePartners.add((schema as SliderParameterSchema).rangeWith!)
        }
    }

    // The rule lives in nodeFactory so the sizing and port-position passes
    // apply the same one.
    const isVisible = (schema: ParameterSchema, key: string): boolean =>
        isParamRowRendered(key, schema, params)

    // A folded section holding tweaked values shouldn't read as inert.
    const groupHoldsModifiedParams = (name: string): boolean => {
        for (const [key, schema] of parameterEntries) {
            if (schema.group !== name) continue
            const baseline = key in freshParams ? freshParams[key] : schema.default
            if (isParamModified(params[key], baseline)) return true
        }
        return false
    }

    const renderedGroups = new Set<string>()
    const renderedCollapsibleHeaders = new Set<string>()
    const elements: React.ReactNode[] = []
    let lastGroup: string | undefined
    // A section header as the first row (flushTop): it meets the panel's edge.
    let leadsWithHeader = false

    for (const [key, schema] of parameterEntries) {
        if (visibleParamKeys && !visibleParamKeys.has(key)) {
            continue
        }

        if (!isVisible(schema, key)) {
            continue
        }

        // Groups in definition.parameterGroups get the collapsible header;
        // the rest a flat label.
        const groupName = schema.group
        const groupCfg = groupName ? definition.parameterGroups?.[groupName] : undefined
        if (groupName && groupName !== lastGroup) {
            lastGroup = groupName
            if (groupCfg) {
                if (!renderedCollapsibleHeaders.has(groupName)) {
                    renderedCollapsibleHeaders.add(groupName)
                    if (elements.length === 0) leadsWithHeader = true
                    const collapsed = collapsedGroups.has(groupName)
                    const portCount = portsByGroup?.get(groupName)?.length ?? 0
                    elements.push(
                        <NodeSectionHeader
                            key={`group-${groupName}`}
                            label={schema.groupLabel ?? groupName}
                            collapsed={collapsed}
                            minHeight={collapsed && portCount > 0 ? portCount * PORT_ROW_HEIGHT : undefined}
                            onLayout={portCount > 0 ? ({ y, height }) => {
                                groupMeasurementsRef.current.set(groupName, { y, height })
                                reportPositions()
                            } : undefined}
                            modified={groupHoldsModifiedParams(groupName)}
                            testID={`param-group-${groupName.toLowerCase().replace(/\s+/g, "-")}-${nodeId}`}
                            groove={!(flushTop && elements.length === 0)}
                            onToggle={(accordion) => toggleGroup(groupName, accordion)}
                        />
                    )
                }
            } else {
                elements.push(
                    <SectionLabel
                        key={`group-${groupName}`}
                        testID={`param-group-${groupName}`}
                        style={{
                            marginTop: elements.length > 0 ? 10 : 0,
                            marginBottom: 6,
                        }}
                    >
                        {schema.groupLabel ?? groupName}
                    </SectionLabel>
                )
            }
        }

        if (groupName && groupCfg && collapsedGroups.has(groupName)) {
            continue
        }

        let groupKey: string | null = null
        for (const [gk, group] of rowGroups.entries()) {
            if (group.keys.includes(key)) {
                groupKey = gk
                break
            }
        }

        if (groupKey && !renderedGroups.has(groupKey)) {
            renderedGroups.add(groupKey)
            const group = rowGroups.get(groupKey)!
            const visibleMembers = group.keys.filter((k) => isVisible(parameters[k], k))
            if (visibleMembers.length > 0) {
                if (group.type === "stepped") {
                    elements.push(
                        <SteppedRow
                            key={groupKey}
                            paramKeys={visibleMembers}
                            schemas={visibleMembers.map((k) => parameters[k] as SteppedParameterSchema)}
                            values={visibleMembers.map((k) => params[k] as SteppedValue)}
        
                            onChange={(paramKey, value, phase) => onChange(paramKey, value, phase)}
                            onOpenDropdown={onOpenDropdown}
                            onLayout={onParamLayout ? (e: LayoutEvent) => {
                                const centerY = e.y + e.height / 2
                                for (const k of visibleMembers) {
                                    paramMeasurementsRef.current.set(k, centerY)
                                }
                                reportPositions()
                            } : undefined}
                        />
                    )
                } else {
                    elements.push(
                        <NumberRow
                            key={groupKey}
                            nodeId={nodeId}
                            paramKeys={visibleMembers}
                            schemas={visibleMembers.map((k) => parameters[k] as NumberParameterSchema | SliderParameterSchema)}
                            values={visibleMembers.map((k) => params[k] as number)}

                            drivenParamValues={drivenParamValues}
                            connectedParamKeys={connectedParamKeys}
                            curveDrivenParamKeys={curveDrivenParamKeys}
                            altClickableKeys={new Set(visibleMembers.filter(k =>
                                definition.ports.inputs.some(p => p.alignWithParam === k)))}
                            onAltClickParam={onAltClickParam}
                            onChange={(paramKey, value, phase) => onChange(paramKey, value, phase)}
                            onLayout={onParamLayout ? (e: LayoutEvent) => {
                                const centerY = e.y + e.height / 2
                                for (const k of visibleMembers) {
                                    paramMeasurementsRef.current.set(k, centerY)
                                }
                                reportPositions()
                            } : undefined}
                        />
                    )
                }
            }
        } else if (rangePartners.has(key)) {
            // Drawn by its MIN partner's row.
            continue
        } else if (schema.type === "slider" && (schema as SliderParameterSchema).rangeWith) {
            // ONE two-handle slider; both keys stay separate in the document.
            // Label = rangeLabel, else the min label without " Min".
            const rs = schema as SliderParameterSchema
            const partner = parameters[rs.rangeWith!] as SliderParameterSchema | undefined
            const label = rs.rangeLabel ?? rs.label.replace(/\s+Min$/i, "")
            const fmt = sliderFormat(rs)
            const step = rs.step ?? 0.01
            const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3
            const description = rs.description
                ? `${rs.description}${partner?.description ? ` ${partner.description}` : ""}`
                : partner?.description
            const minV = typeof params[key] === "number" ? (params[key] as number) : rs.default
            const maxV = typeof params[rs.rangeWith!] === "number" ? (params[rs.rangeWith!] as number) : (partner?.default ?? rs.max)
            elements.push(
                <BrushRangeSlider
                    key={key}
                    label={label}
                    tooltip={description ? { title: label, description } : undefined}
                    minValue={minV}
                    maxValue={maxV}
                    min={rs.min}
                    max={rs.max}
                    step={step}
                    formatValue={fmt.formatValue ?? ((v) => v.toFixed(decimals))}
                    parseValue={fmt.parseValue ?? ((text) => parseFloat(text))}
                    testID={`param-range-${nodeId}-${key}`}
                    onChangeMin={(v, phase) => onChange(key, v, phase)}
                    onChangeMax={(v, phase) => onChange(rs.rangeWith!, v, phase)}
                />
            )
        } else if (!processedInRow.has(key)) {
            const drivenValue = drivenParamValues?.[key]

            let statusValue: string | undefined
            if (schema.type === "button" && (schema as ButtonParameterSchema).statusParam) {
                statusValue = String(params[(schema as ButtonParameterSchema).statusParam!] ?? "")
            }

            // Absent window keys fall back to 5 s over 0..1.
            let curveWindow: { duration: number; vMin: number; vMax: number } | undefined
            if (schema.type === "curve") {
                const cs = schema as CurveParameterSchema
                const num = (k: string | undefined, fallback: number) => {
                    const v = k ? params[k] : undefined
                    return typeof v === "number" && Number.isFinite(v) ? v : fallback
                }
                curveWindow = {
                    duration: num(cs.durationParam, 5),
                    vMin: num(cs.vMinParam, 0),
                    vMax: num(cs.vMaxParam, 1),
                }
            }

            const hasAlignedPort = (schema.type === "slider" || schema.type === "number")
                && !!definition.ports.inputs.some(p => p.alignWithParam === key)

            // Directly above its mapped hue row, with the targeting cluster.
            const hueBand = definition.capabilities?.hueBand
            if (hueBand && key === hueBand.hue) {
                const numOr = (k: string | undefined, fallback: number): number => {
                    if (!k) return fallback
                    const raw = params[k]
                    return typeof raw === "number" ? raw : fallback
                }
                elements.push(
                    <HueBandStrip
                        key={`hue-band-${key}`}
                        nodeId={nodeId}
                        width={NODE_WIDTH - 28}
                        hue={{
                            value: numOr(hueBand.hue, 0),
                            disabled: (connectedParamKeys?.has(hueBand.hue) ?? false) && !(curveDrivenParamKeys?.has(hueBand.hue) ?? false),
                        }}
                        range={{
                            value: numOr(hueBand.range, 180),
                            disabled: (connectedParamKeys?.has(hueBand.range) ?? false) && !(curveDrivenParamKeys?.has(hueBand.range) ?? false),
                        }}
                        falloff={numOr(hueBand.falloff, 0)}
                        onHandleChange={(role, v, phase) => {
                            const target = role === "hue" ? hueBand.hue : hueBand.range
                            onChange(target, v, phase)
                        }}
                    />
                )
            }

            // While locked, this row MIRRORS its partner: it shows the partner's
            // value and a drag writes the partner, so one write and one undo
            // entry. Unlocking copies the value across first so the pair
            // doesn't jump. An absent lock param reads as locked iff the two
            // values are equal.
            const link = schema.type === "slider" ? (schema as SliderParameterSchema).link : undefined
            let linkedValue: unknown = params[key]
            let linkedTarget = key
            let trailing: React.ReactNode
            if (link) {
                const lockState = params[link.lockParam]
                const locked = typeof lockState === "boolean" ? lockState : params[key] === params[link.param]
                if (locked) {
                    linkedValue = params[link.param]
                    linkedTarget = link.param
                }
                trailing = (
                    <Pressable
                        testID={`param-lock-${nodeId}-${key}-${locked ? "locked" : "unlocked"}`}
                        // A 20x20 hit target, not the 11 px glyph.
                        style={({ hovered }) => ({
                            marginLeft: 4,
                            width: PARAM_LOCK_TOGGLE_SIZE,
                            height: PARAM_LOCK_TOGGLE_SIZE,
                            borderRadius: 4,
                            alignItems: "center",
                            justifyContent: "center",
                            backgroundColor: hovered ? colors.surfaceHover : "transparent",
                        })}
                        onPointerDown={(e) => {
                            // Not the row's label handler (inline value
                            // editor) nor the node drag.
                            e.stopPropagation()
                        }}
                        onPress={() => {
                            if (locked) {
                                // Seed the freed slider BEFORE unlocking: no jump.
                                onChange(key, params[link.param])
                            }
                            onChange(link.lockParam, !locked)
                        }}
                    >
                        <Icon name={locked ? "ui-lock" : "ui-unlock"} size={14} color={locked ? colors.accent : colors.textSecondary} />
                    </Pressable>
                )
            }

            // A slider that tops out at the inputs shown (Switch's Selection)
            // shows the value it acts on: a stored 4 on a card showing A to C
            // reads 3, the executor's clamp. The stored value is kept, so a
            // wire into D brings 4 back.
            if (schema.type === "slider" && schema.maxShownInputs && typeof linkedValue === "number") {
                linkedValue = Math.min(linkedValue, schema.max)
            }

            elements.push(
                <ParameterControl
                    key={key}
                    nodeId={nodeId}
                    paramKey={key}
                    schema={schema}
                    value={linkedValue}
                    displayValue={drivenValue}
                    statusValue={statusValue}
                    curveWindow={curveWindow}
                    disabled={connectedParamKeys?.has(key) ?? false}
                    curveDriven={curveDrivenParamKeys?.has(key) ?? false}
                    onAltClick={hasAlignedPort && onAltClickParam ? () => onAltClickParam(key) : undefined}
                    playbackStore={playbackStore}
                    trailing={trailing}
                    onChange={(value, phase) => onChange(linkedTarget, value, phase)}
                    onOpenDropdown={onOpenDropdown}
                    onButtonPress={onButtonPress}
                    paramBlurSignal={paramBlurSignal}
                    onLayout={onParamLayout ? (e: LayoutEvent) => {
                        paramMeasurementsRef.current.set(key, e.y + e.height / 2)
                        reportPositions()
                    } : undefined}
                />
            )
        }
    }

    // A node's fields take Tab among themselves.
    return (
        <FieldTabGroup>
        <View
            style={{
                paddingHorizontal: 14,
                paddingTop: flushTop && leadsWithHeader ? 0 : paddingTop,
                paddingBottom: paddingTop,
                pointerEvents: readOnly ? "none" : "auto",
                opacity: readOnly ? 0.7 : 1,
            }}
            onLayout={handleContainerLayout}
        >
            {definition.capabilities?.inputHistogram && (() => {
                // Capability roles -> live params. A param without a curve
                // renders its handle read-only (the diamond port drives it);
                // curve-driven ones stay live, writes go to the playhead.
                const roleMap = definition.capabilities?.histogramHandles
                const bind = (key: string | undefined) => {
                    if (!key) return undefined
                    const schema = parameters[key] as { default?: unknown } | undefined
                    const raw = params[key]
                    const fallback = typeof schema?.default === "number" ? schema.default : 0
                    return {
                        value: typeof raw === "number" ? raw : fallback,
                        disabled: (connectedParamKeys?.has(key) ?? false) && !(curveDrivenParamKeys?.has(key) ?? false),
                    }
                }
                const handleBindings = roleMap ? {
                    black: bind(roleMap.black),
                    gamma: bind(roleMap.gamma),
                    white: bind(roleMap.white),
                } : undefined
                return (
                    <HistogramStrip
                        nodeId={nodeId}
                        playbackStore={playbackStore}
                        getNodeInstanceState={getNodeInstanceState}
                        width={NODE_WIDTH - 28}
                        handles={handleBindings}
                        onHandleChange={roleMap ? (role, value, phase) => {
                            const key = roleMap[role]
                            if (key) onChange(key, value, phase)
                        } : undefined}
                    />
                )
            })()}
            {elements}
        </View>
        </FieldTabGroup>
    )
})

interface SteppedRowProps {
    paramKeys: string[]
    schemas: SteppedParameterSchema[]
    values: SteppedValue[]
    onChange: (paramKey: string, value: unknown, phase?: ChangePhase) => void
    onOpenDropdown?: (
        paramKey: string,
        position: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        parseValue?: (value: string) => unknown
    ) => void
    onLayout?: (e: LayoutEvent) => void
}

function SteppedRow({
    paramKeys,
    schemas,
    values,
    onChange,
    onOpenDropdown,
    onLayout,
}: SteppedRowProps) {
    return (
        <View
            style={{
                flexDirection: "row",
                gap: 10,
                marginBottom: 8,
            }}
            onLayout={onLayout}
        >
            {paramKeys.map((key, i) => (
                <SteppedControl
                    key={key}
                    label={schemas[i].label}
                    tooltip={tipFor(schemas[i])}
                    value={values[i]}
                    steps={schemas[i].steps}
                    autoLabel={schemas[i].autoLabel}
                    min={schemas[i].min}
                    max={schemas[i].max}

                    onChange={(value, phase) => onChange(key, value, phase)}
                    onOpenDropdown={onOpenDropdown ? (position, width, options, currentValue) =>
                        onOpenDropdown(key, position, width, options, currentValue, parseSteppedValue) : undefined}
                />
            ))}
        </View>
    )
}

interface NumberRowProps {
    nodeId: string
    paramKeys: string[]
    schemas: (NumberParameterSchema | SliderParameterSchema)[]
    values: number[]
    drivenParamValues?: Record<string, number>
    connectedParamKeys?: ReadonlySet<string>
    curveDrivenParamKeys?: ReadonlySet<string>
    /** Only params that have an aligned port. */
    altClickableKeys?: ReadonlySet<string>
    onAltClickParam?: (paramKey: string) => void
    onChange: (paramKey: string, value: unknown, phase?: ChangePhase) => void
    onLayout?: (e: LayoutEvent) => void
}

function NumberRow({
    nodeId,
    paramKeys,
    schemas,
    values,
    drivenParamValues,
    connectedParamKeys,
    curveDrivenParamKeys,
    altClickableKeys,
    onAltClickParam,
    onChange,
    onLayout,
}: NumberRowProps) {
    return (
        <View
            style={{
                flexDirection: "row",
                gap: 10,
                marginBottom: 8,
            }}
            onLayout={onLayout}
        >
            {paramKeys.map((key, i) => (
                <NumberControl
                    key={key}
                    label={curveDrivenParamKeys?.has(key) ? `${schemas[i].label} (at playhead)` : schemas[i].label}
                    tooltip={tipFor(schemas[i])}
                    value={typeof values[i] === "number" ? values[i] : schemas[i].default}
                    displayValue={drivenParamValues?.[key]}
                    min={schemas[i].min}
                    max={schemas[i].max}
                    step={schemas[i].step}
                    allowUnbounded={(schemas[i] as SliderParameterSchema).allowUnbounded}
                    entryMax={(schemas[i] as SliderParameterSchema).entryMax}
                    curve={(schemas[i] as SliderParameterSchema).curve}
                    disabled={connectedParamKeys?.has(key) ?? false}
                    onAltClick={altClickableKeys?.has(key) && onAltClickParam ? () => onAltClickParam(key) : undefined}
                    valueTestID={`driven-value-${nodeId}-${key}`}
                    trackTestID={`param-track-${nodeId}-${key}`}
                    onChange={(value, phase) => onChange(key, value, phase)}
                    inRow
                />
            ))}
        </View>
    )
}

interface ParameterControlProps {
    nodeId: string
    paramKey: string
    schema: ParameterSchema
    value: unknown
    displayValue?: number
    statusValue?: string
    /** Resolved from sibling params by the caller. */
    curveWindow?: { duration: number; vMin: number; vMax: number }
    /** alignWithParam input connected: text shows the disabled variant with a
     *  hint; slider/number go inert showing the driven value. */
    disabled?: boolean
    curveDriven?: boolean
    onAltClick?: () => void
    playbackStore?: import("../../pipeline").PlaybackStore
    /** Slider-only: after the label (a linked pair's lock toggle). */
    trailing?: React.ReactNode
    onChange: (value: unknown, phase?: ChangePhase) => void
    onOpenDropdown?: (
        paramKey: string,
        position: { x: number; y: number },
        width: number,
        options: Array<{ label: string; value: string }>,
        currentValue: string,
        parseValue?: (value: string) => unknown
    ) => void
    onButtonPress?: (paramKey: string) => void
    paramBlurSignal?: number
    onLayout?: (e: LayoutEvent) => void
}

function ParameterControl({
    nodeId,
    paramKey,
    schema,
    value,
    displayValue,
    statusValue,
    curveWindow,
    disabled,
    curveDriven,
    onAltClick,
    playbackStore,
    trailing,
    onChange,
    onOpenDropdown,
    onButtonPress,
    paramBlurSignal,
    onLayout,
}: ParameterControlProps) {
    switch (schema.type) {
        case "slider":
            return (
                <NumberControl
                    label={curveDriven ? `${schema.label} (at playhead)` : schema.label}
                    value={typeof value === "number" ? value : schema.default}
                    displayValue={displayValue}
                    min={schema.min}
                    max={schema.max}
                    step={schema.step}
                    allowUnbounded={schema.allowUnbounded}
                    entryMax={schema.entryMax}
                    curve={schema.curve}
                    disabled={disabled}
                    onAltClick={onAltClick}
                    valueTestID={`driven-value-${nodeId}-${paramKey}`}
                    trackTestID={`param-track-${nodeId}-${paramKey}`}
                    trailing={trailing}
                    tooltip={tipFor(schema)}
                    {...sliderFormat(schema)}
                    onLayout={onLayout}
                    onChange={onChange}
                />
            )

        case "select":
            return (
                <SelectParamControl
                    schema={schema}
                    nodeId={nodeId}
                    paramKey={paramKey}
                    value={typeof value === "string" ? value : schema.default}
                    onChange={onChange}
                    onOpenDropdown={onOpenDropdown}
                />
            )

        case "checkbox":
        case "toggle":
            return (
                <ToggleControl
                    label={schema.label}
                    tooltip={tipFor(schema)}
                    value={typeof value === "boolean" ? value : schema.default}
                    testID={`toggle-control-${nodeId}-${paramKey}`}
                    onChange={onChange}
                />
            )

        case "number":
            return (
                <NumberControl
                    label={curveDriven ? `${schema.label} (at playhead)` : schema.label}
                    value={typeof value === "number" ? value : schema.default}
                    displayValue={displayValue}
                    min={schema.min}
                    max={schema.max}
                    step={schema.step}
                    allowUnbounded={schema.allowUnbounded}
                    disabled={disabled}
                    onAltClick={onAltClick}
                    valueTestID={`driven-value-${nodeId}-${paramKey}`}
                    tooltip={tipFor(schema)}
                    onLayout={onLayout}
                    onChange={onChange}
                />
            )

        case "color":
            return (
                <ColorControl
                    label={schema.label}
                    tooltip={tipFor(schema)}
                    value={typeof value === "string" ? value : schema.default}
                    labelWidth={(schema as ColorParameterSchema).labelWidth}
                    allowNone={(schema as ColorParameterSchema).allowNone}
                    labelTestID={`color-label-${nodeId}-${paramKey}`}
                    onChange={onChange}
                />
            )

        case "text": {
            const ts = schema as TextParameterSchema
            return (
                <TextControl
                    label={ts.label}
                    value={typeof value === "string" ? value : ts.default}
                    placeholder={ts.placeholder}
                    paramKey={paramKey}
                    hideLabel={ts.hideLabel}
                    multiline={ts.multiline}
                    readOnly={ts.readOnly}
                    clearable={ts.clearable}
                    copyOnClick={ts.copyOnClick}
                    plainMessage={ts.plainMessage}
                    valueTooltip={ts.valueTooltip}
                    disabled={disabled}
                    disabledHint="Using connected input"
                    onChange={onChange}
                />
            )
        }

        case "image":
            return (
                <ImageControl
                    label={schema.label}
                    value={typeof value === "string" ? value : schema.default}

                    onChange={onChange}
                />
            )

        case "stepped":
            return (
                <View style={{ marginBottom: 8 }}>
                    <SteppedControl
                        label={schema.label}
                        value={(value === undefined ? schema.default : value) as SteppedValue}
                        steps={schema.steps}
                        autoLabel={schema.autoLabel}
                        min={schema.min}
                        max={schema.max}

                        onChange={onChange}
                        onOpenDropdown={onOpenDropdown ? (position, width, options, currentValue) =>
                            onOpenDropdown(paramKey, position, width, options, currentValue, parseSteppedValue) : undefined}
                    />
                </View>
            )

        case "button":
            return (
                <ButtonControl
                    label={schema.label}
                    buttonLabel={(schema as ButtonParameterSchema).buttonLabel}
                    onPress={() => onButtonPress?.(paramKey)}
                    status={statusValue}
                    // Node-scoped, like param-track-: a board with two
                    // Image Exporters has two Export buttons.
                    testID={`param-button-${nodeId}-${paramKey}`}
                    errorTestID={`param-button-${nodeId}-${paramKey}-error`}
                    busyTestID={`param-button-${nodeId}-${paramKey}-busy`}
                />
            )

        case "gradient": {
            const gSchema = schema as GradientParameterSchema
            const stops = Array.isArray(value) ? (value as GradientStop[]) : gSchema.default
            return (
                <GradientStopsEditor
                    label={gSchema.label}
                    value={stops}
                    minStops={gSchema.minStops}
                    maxStops={gSchema.maxStops}
                    onLayout={onLayout}
                    onChange={onChange}
                    blurSignal={paramBlurSignal}
                />
            )
        }

        case "curve": {
            const cSchema = schema as CurveParameterSchema
            const points = Array.isArray(value)
                ? (value as Array<{ t: number; v: number }>)
                : cSchema.default
            return (
                <CurvePointsEditor
                    label={cSchema.label}
                    hideLabel={cSchema.hideLabel}
                    value={points}
                    duration={curveWindow?.duration ?? 5}
                    vMin={curveWindow?.vMin ?? 0}
                    vMax={curveWindow?.vMax ?? 1}
                    playbackStore={playbackStore}
                    testID={`curve-editor-${nodeId}-${paramKey}`}
                    onLayout={onLayout}
                    onChange={onChange}
                />
            )
        }

        case "toneCurve": {
            const tSchema = schema as ToneCurveParameterSchema
            const points = Array.isArray(value) ? (value as number[][]) : tSchema.default
            return (
                <ToneCurveEditor
                    label={tSchema.label}
                    hideLabel={tSchema.hideLabel}
                    value={points}
                    testID={`tone-curve-${nodeId}-${paramKey}`}
                    onLayout={onLayout}
                    onChange={onChange}
                />
            )
        }

        default:
            return null
    }
}
