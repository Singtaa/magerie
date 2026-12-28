// Check Body (docs/design/check-body.md): the
// mesh measured against a profile, a standard written as data. A row a rule:
// pass, fail or not checked, what was measured against the line. A failed
// row's click selects its offenders in the view, as Select Unpaired does;
// Copy Report puts the report on the clipboard as text. The profile is the
// last one opened (a setting), else the shipped example.

import React, { useEffect, useMemo, useState } from "react"
import { BodyText, Button, Popover, Pressable, ScrollView, SectionLabel, Select, Switch, Text, View } from "../components"
import { useColors, useOverlay, useSizing, useTheme } from "../theme"
import type { MeshCheckBodyReport, MeshCheckBodyRow } from "../magerie"
import { checkBody, listCheckBodyProfiles, onMeshChange, profileBodies, readCheckBodyProfile } from "../mesh"
import type { CheckBodyProfileFile } from "../mesh"
import { useSettingsOptional } from "../settings"
import { checkBodyLabel } from "./checkBodyLabels"

const CHECK_BODY_PANEL_WIDTH = 520
const ROW_HEIGHT = 28
const GROUP_HEIGHT = 28
const MAX_LIST_HEIGHT = 380
const ID_WIDTH = 104
const STATUS_WIDTH = 76

let openAt: { x: number; y: number } | null = null
const listeners = new Set<() => void>()

function setOpenAt(at: { x: number; y: number } | null): void {
    openAt = at
    for (const l of listeners) l()
}

/** Opens the panel at a screen point (the 3D view's menu). */
export function openCheckBodyPanel(at: { x: number; y: number }): void {
    setOpenAt(at)
}

/** Where the panel stands open, null when closed. */
export function useCheckBodyPanelAt(): [{ x: number; y: number } | null, () => void] {
    const [at, setAt] = useState(openAt)
    useEffect(() => {
        const l = () => setAt(openAt)
        listeners.add(l)
        return () => {
            listeners.delete(l)
            if (listeners.size === 0) openAt = null
        }
    }, [])
    return [at, () => setOpenAt(null)]
}

/** Where the panel stands: at the view's left, under the title bar's row,
 *  so it covers neither the body in the middle nor the notice below. */
function dock(left: number, gap: number): { x: number; y: number } {
    const bar = magerie.findElementByTestId("titlebar-tools-pill")?.getScreenRect()
    return { x: left, y: bar ? bar.y + bar.height + gap : 64 }
}

/** A row's measure in words: "1.762 m, want 1.79 to 1.81 m". */
function rowWords(row: MeshCheckBodyRow): string {
    const label = checkBodyLabel(row.check)
    if (label === null) return "Not in this version"
    return `${label}: ${rowMeasure(row)}`
}

function rowMeasure(row: MeshCheckBodyRow): string {
    if (row.status === "notChecked") return row.note ?? "Not checked"
    const measured = row.measured === undefined ? "" : `${Math.round(row.measured * 1000) / 1000}${row.unit ? ` ${row.unit}` : ""}`
    return measured ? `${measured}, want ${row.line}` : `want ${row.line}`
}

/** A failed row whose offenders the view can select. */
function selectable(row: MeshCheckBodyRow): boolean {
    return row.status === "fail" && row.kind !== "none" && row.count > 0
}

export interface MeshCheckBodyPanelProps {
    nodeId: string
    meshId: string
    /** A failed row clicked: select its offenders (the profile file and body it ran with). */
    onPick: (row: MeshCheckBodyRow, file: CheckBodyProfileFile, body: string) => void
    onNotice: (text: string) => void
    onClose: () => void
}

export function MeshCheckBodyPanel({ nodeId, meshId, onPick, onNotice, onClose }: MeshCheckBodyPanelProps) {
    const theme = useTheme()
    const colors = useColors()
    const sizing = useSizing()
    const overlay = useOverlay()
    const settings = useSettingsOptional()
    const last = settings?.settings.lastCheckBodyProfile
    const [file, setFile] = useState<CheckBodyProfileFile | null>(() => {
        const opened = last ? readCheckBodyProfile(last) : null
        return opened && !("error" in opened) ? opened : listCheckBodyProfiles()[0] ?? null
    })
    const bodies = useMemo(() => file ? profileBodies(file.profile) : [], [file])
    const [body, setBody] = useState("")
    const shownBody = bodies.includes(body) ? body : bodies[0] ?? ""
    const [failuresOnly, setFailuresOnly] = useState(false)
    // Measured again on any change to the mesh (an edit, an undo).
    const [changes, setChanges] = useState(0)
    useEffect(() => onMeshChange(id => {
        if (id === nodeId || id === "*") setChanges(c => c + 1)
    }), [nodeId])
    const report: MeshCheckBodyReport | { error: string } | null = useMemo(
        () => file ? checkBody(meshId, file.profile, { folder: file.folder, body: shownBody }) : null,
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [file, meshId, shownBody, changes])
    const open = () => magerie.dialog.showOpenDialog({ title: "Check Body profile", filters: [{ name: "Check Body profile", extensions: ["json"] }] }, paths => {
        if (paths.length === 0) return
        const read = readCheckBodyProfile(paths[0])
        if ("error" in read) {
            onNotice(read.error)
            return
        }
        settings?.updateSettings({ lastCheckBodyProfile: read.path })
        setFile(read)
    })
    const pad = theme.spacing.md
    const [position] = useState(() => dock(theme.spacing.xl, theme.spacing.md))
    const groups = report && !("error" in report)
        ? report.groups.map(g => ({ name: g.name, rows: failuresOnly ? g.rows.filter(r => r.status === "fail") : g.rows })).filter(g => g.rows.length > 0)
        : []
    const listed = groups.reduce((n, g) => n + g.rows.length + (g.name ? 1 : 0), 0)
    const listHeight = Math.min(MAX_LIST_HEIGHT, Math.max(ROW_HEIGHT, groups.reduce((h, g) => h + g.rows.length * ROW_HEIGHT + (g.name ? GROUP_HEIGHT : 0), 0)))
    const statusColor = (r: MeshCheckBodyRow) => r.status === "pass" ? colors.success : r.status === "fail" ? colors.errorText : colors.textSecondary
    return (
        <Popover testID="mesh-editor-check-body-panel" onClose={onClose} position={position} backdrop={false}
                 minWidth={CHECK_BODY_PANEL_WIDTH} maxWidth={CHECK_BODY_PANEL_WIDTH}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, paddingHorizontal: pad, height: sizing.controlHeight + theme.spacing.xs }}>
                <Text testID="mesh-editor-check-body-profile" numberOfLines={1}
                      style={{ flex: 1, fontSize: theme.typography.fontSizeMd, fontWeight: theme.typography.fontWeightMedium, color: colors.text }}>
                    {file ? file.profile.profile : "No profile"}
                </Text>
                {bodies.length > 0 && (
                    <Select testID="mesh-editor-check-body-body" value={shownBody} height={sizing.controlHeight}
                            options={bodies.map(b => ({ label: `Body ${b}`, value: b }))} onChange={setBody} />
                )}
                <Button testID="mesh-editor-check-body-open" label="Open Profile..." size="sm" height={sizing.controlHeight} onPress={open} />
            </View>
            {report && "error" in report && (
                <View style={{ paddingHorizontal: pad, paddingTop: theme.spacing.xs }}>
                    <BodyText testID="mesh-editor-check-body-error" style={{ fontSize: theme.typography.fontSizeBase, color: colors.errorText }}>{report.error}</BodyText>
                </View>
            )}
            {report && !("error" in report) && (
                <>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, paddingHorizontal: pad, paddingTop: theme.spacing.xs, height: sizing.controlHeight + theme.spacing.xs }}>
                        <Text testID="mesh-editor-check-body-summary" style={{ flex: 1, fontSize: theme.typography.fontSizeBase, color: colors.textSecondary }}>
                            {`${report.passed} pass, ${report.failed} fail, ${report.notChecked} not checked`}
                        </Text>
                        <Text style={{ fontSize: theme.typography.fontSizeBase, color: colors.text }}>Failures only</Text>
                        <Switch testID="mesh-editor-check-body-failures" onPressSelf value={failuresOnly} onChange={setFailuresOnly} />
                        <Button testID="mesh-editor-check-body-copy" label="Copy Report" size="sm" height={sizing.controlHeight}
                                onPress={() => onNotice(magerie.copyToClipboard(report.text) ? "Check Body report copied" : "Could not copy the report")} />
                    </View>
                    <ScrollView testID="mesh-editor-check-body-list" style={{ height: listHeight, overflow: "hidden", marginTop: theme.spacing.xs }}
                                scrollEnabled={listHeight < listed * ROW_HEIGHT}
                                contentSize={{ width: CHECK_BODY_PANEL_WIDTH, height: groups.reduce((h, g) => h + g.rows.length * ROW_HEIGHT + (g.name ? GROUP_HEIGHT : 0), 0) }}>
                        {groups.length === 0 && (
                            <View style={{ height: ROW_HEIGHT, justifyContent: "center", paddingHorizontal: pad }}>
                                <Text testID="mesh-editor-check-body-none" style={{ fontSize: theme.typography.fontSizeMd, color: colors.textSecondary }}>No failures.</Text>
                            </View>
                        )}
                        {groups.map(g => (
                            <View key={`g-${g.name}`}>
                                {g.name !== "" && (
                                    <View style={{ height: GROUP_HEIGHT, justifyContent: "center", paddingHorizontal: pad }}>
                                        <SectionLabel>{g.name}</SectionLabel>
                                    </View>
                                )}
                                {g.rows.map(r => (
                                    <Pressable
                                        key={r.id}
                                        testID={`mesh-editor-check-body-row-${r.id}`}
                                        disabled={!selectable(r)}
                                        onPress={() => { if (file) onPick(r, file, shownBody) }}
                                        style={({ hovered }) => ({
                                            height: ROW_HEIGHT, flexDirection: "row" as const, alignItems: "center" as const, gap: theme.spacing.sm,
                                            paddingHorizontal: pad, borderRadius: 6,
                                            backgroundColor: hovered && selectable(r) ? overlay.titlebarButtonHover : "transparent",
                                        })}
                                    >
                                        <Text testID={`mesh-editor-check-body-status-${r.id}`}
                                              style={{ width: STATUS_WIDTH, fontSize: theme.typography.fontSizeBase, fontWeight: theme.typography.fontWeightMedium, color: statusColor(r) }}>
                                            {r.status === "pass" ? "Pass" : r.status === "fail" ? `Fail ${r.count}` : "Not checked"}
                                        </Text>
                                        <Text testID={`mesh-editor-check-body-name-${r.id}`} numberOfLines={1}
                                              style={{ width: ID_WIDTH, fontSize: theme.typography.fontSizeBase, color: checkBodyLabel(r.check) === null ? colors.textSecondary : colors.text }}>{r.id}</Text>
                                        <Text testID={`mesh-editor-check-body-words-${r.id}`} numberOfLines={1}
                                              style={{ flex: 1, fontSize: theme.typography.fontSizeBase, color: colors.textSecondary }}>
                                            {rowWords(r)}
                                        </Text>
                                    </Pressable>
                                ))}
                            </View>
                        ))}
                    </ScrollView>
                </>
            )}
        </Popover>
    )
}
