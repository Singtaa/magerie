// The Format part at the top of the grid's right-click menu:
// bold, italic and underline beside the alignment, text colours, fills,
// the number format, and merging, each acting on the whole selection as one
// undo step. Nothing is labelled: every chip shows what it sets, the chips
// the active cell has now are ringed, and the number format reads as a
// sample opening a list of samples. "…" on a colour row opens the app's full
// picker. B, I and U toggle (Cmd+B / I / U do the same on the grid).

import React from "react"
import { View, Text } from "../../components"
import type { MenuChip, MenuItem, MenuItemOrSeparator } from "../../components"
import { useColors } from "../../theme"
import type { SheetRun } from "./sheetMenu"
import { onEachRange, selectedRanges, wholeTracks } from "./sheetRange"

/** null: the grid's own text colour. Content colours, not theme tokens: a
 *  sheet keeps them whatever the theme. */
const SHEET_TEXT_COLOURS: (string | null)[] = [null, "#E8A33D", "#E75C5C", "#6CC070", "#3FC7EB", "#A082E6", "#8C8C8C"]
/** null: no fill. Dark enough for the grid's own text to read on. */
const SHEET_FILL_COLOURS: (string | null)[] = [null, "#2E4A62", "#5C4028", "#642C2C", "#2C5434", "#463C64", "#505050"]

/** Each format with a sample the engine draws it as (pinned by
 *  spreadsheet-format-menu.test: the sample is what a cell shows). */
const SHEET_NUMBER_FORMATS: { code: string; sample: string }[] = [
    { code: "general", sample: "1234.5" },
    { code: "#,##0.00", sample: "1,234.50" },
    { code: "$#,##0.00", sample: "$1,234.50" },
    { code: "0.00%", sample: "12.34%" },
    { code: "m/d/yyyy", sample: "10/31/2026" },
    { code: "h:mm", sample: "22:55" },
]

type SheetAlign = "left" | "center" | "right"
const ALIGNS: SheetAlign[] = ["left", "center", "right"]

type PickSheetColour = (kind: "text" | "fill") => void

function sameColour(a: string | null | undefined, b: string | null): boolean {
    return (a ?? null) === null ? b === null : b !== null && a!.toLowerCase() === b.toLowerCase()
}

function LetterChip({ colour }: { colour: string | null }) {
    const colors = useColors()
    const ink = colour ?? colors.text
    return (
        <View style={{ alignItems: "center" }}>
            <Text style={{ fontSize: 14, fontWeight: "semibold", color: ink }}>A</Text>
            <View style={{ width: 14, height: 3, marginTop: 2, backgroundColor: ink }} />
        </View>
    )
}

function FillChip({ colour }: { colour: string | null }) {
    const colors = useColors()
    if (colour === null) {
        // None: an empty square, struck through.
        return (
            <View style={{ width: 18, height: 18, borderRadius: 4, borderWidth: 1.5, borderColor: colors.textSecondary, alignItems: "center", justifyContent: "center" }}>
                <View style={{ width: 20, height: 2, backgroundColor: colors.error, transform: [{ rotate: "-45deg" }] }} />
            </View>
        )
    }
    return <View style={{ width: 18, height: 18, borderRadius: 4, backgroundColor: colour, borderWidth: 1, borderColor: colors.textSecondary }} />
}

/** The letter, set the way it sets the text. */
function FaceChip({ face }: { face: "bold" | "italic" | "underline" }) {
    const colors = useColors()
    const letter = face === "bold" ? "B" : face === "italic" ? "I" : "U"
    return (
        <Text testID={`sheet-format-${face}-label`} style={{
            fontSize: 15,
            color: colors.text,
            fontWeight: face === "bold" ? "bold" : "normal",
            fontStyle: face === "italic" ? "italic" : "normal",
            textDecorationLine: face === "underline" ? "underline" : "none",
        }}>{letter}</Text>
    )
}

/** Four lines set the way the text sits. */
function AlignChip({ align }: { align: SheetAlign }) {
    const colors = useColors()
    const alignItems = align === "left" ? "flex-start" : align === "center" ? "center" : "flex-end"
    return (
        <View style={{ width: 16, gap: 2, alignItems }}>
            {[16, 10, 16, 10].map((w, i) => <View key={i} style={{ width: w, height: 2, backgroundColor: colors.text }} />)}
        </View>
    )
}

/** The Format part, then a separator; empty without a selection. */
export function sheetFormatMenuItems(sheetId: string, run: SheetRun, pickColour: PickSheetColour): MenuItemOrSeparator[] {
    const sheet = magerie.sheet
    const view = sheet?.view(sheetId)
    if (!sheet || !view) return []
    const now = sheet.cellStyle(sheetId, view.sheet, view.row, view.column)
    const [r0, c0, r1, c1] = view.range
    // Every selected range, as one undo step.
    const style = (label: string, path: string, value: string) =>
        run(label, id => onEachRange(id, ([a, b, c, d]) => sheet.setRangeStyle(id, view.sheet, a, b, c, d, path, value)))
    const several = selectedRanges(sheetId).length > 1

    const textChips: MenuChip[] = SHEET_TEXT_COLOURS.map(c => ({
        content: <LetterChip colour={c} />,
        selected: sameColour(now?.color, c),
        onSelect: () => style("Text colour", "font.color", c ?? ""),
    }))
    const fillChips: MenuChip[] = SHEET_FILL_COLOURS.map(c => ({
        content: <FillChip colour={c} />,
        selected: sameColour(now?.fill, c),
        onSelect: () => style("Fill", "fill.color", c ?? ""),
    }))
    const faces: [face: "bold" | "italic" | "underline", path: string, label: string, on: boolean][] = [
        ["bold", "font.b", "Bold", now?.bold ?? false],
        ["italic", "font.i", "Italic", now?.italic ?? false],
        ["underline", "font.u", "Underline", now?.underline ?? false],
    ]
    const faceChips: MenuChip[] = faces.map(([face, path, label, on]) => ({
        content: <FaceChip face={face} />,
        selected: on,
        testID: `sheet-format-${face}`,
        onSelect: () => style(label, path, on ? "false" : "true"),
    }))
    const alignChips: MenuChip[] = ALIGNS.map((a, i) => ({
        content: <AlignChip align={a} />,
        selected: now?.align === a,
        groupStart: i === 0,
        testID: `sheet-format-align-${i}`,
        onSelect: () => style("Align", "alignment.horizontal", a),
    }))

    const code = sheet.numberFormat(sheetId, view.sheet, view.row, view.column) ?? "general"
    const known = SHEET_NUMBER_FORMATS.find(f => f.code === code)
    // A format from a paste or an import that the list lacks reads as the
    // active cell shows it.
    const label = known?.sample ?? (sheet.formattedValue(sheetId, view.sheet, view.row, view.column) || code)
    const formats: MenuItem[] = SHEET_NUMBER_FORMATS.map(f => ({
        label: f.sample,
        checked: f.code === code,
        onSelect: () => style("Number format", "num_fmt", f.code),
    }))

    // Merge on a range of cells; Unmerge when it holds a merged cell. Not on
    // whole rows or columns (a merge there would stamp a million cells), nor
    // on a selection of several ranges.
    const merged = sheet.merges(sheetId, view.sheet).some(([mr0, mc0, mr1, mc1]) => mr0 <= r1 && mr1 >= r0 && mc0 <= c1 && mc1 >= c0)
    const merge: MenuItemOrSeparator[] = several ? [] : merged
        ? [{ label: "Unmerge cells", onSelect: () => run("Unmerge cells", id => sheet.unmerge(id, view.sheet, r0, c0, r1, c1)) }]
        : (r0 !== r1 || c0 !== c1) && !wholeTracks(view.range)
            ? [{ label: "Merge cells", onSelect: () => run("Merge cells", id => Math.max(0, sheet.merge(id, view.sheet, r0, c0, r1, c1))) }]
            : []

    return [
        { chips: [...faceChips, ...alignChips], testID: "sheet-format-face" },
        { chips: textChips, more: () => pickColour("text"), testID: "sheet-format-text" },
        { chips: fillChips, more: () => pickColour("fill"), testID: "sheet-format-fill" },
        { label, submenu: formats },
        ...merge,
        { separator: true },
    ]
}
