// Cmd+V of a table on the board makes a Spreadsheet node (#1088): a copy
// from Excel, Sheets or Numbers (Sheets and Numbers on captured
// clipboards, fixtures/clipboard), or CSV, TSV, a Markdown table or JSON rows as
// text. The node lands selected, its workbook filled (a header row bold and
// frozen), and one undo removes it. Prose stays text, a browser's image copy
// stays an image, and a spreadsheet copy over the flavour cap says so instead
// of pasting the picture of its cells. The test clipboard is process-local
// (#590): another app's copy is _setClipboardForTests.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, stubNative, primaryModifier, repoPath, click } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { getNodeGraphDebugState } from "./node-graph-utils"
import { useGraphActions } from "../src/node-graph"
import { _lastPasteDecisionForTests } from "../src/node-graph/testing"
import { peekSheetForNode, releaseAllSheets } from "../src/spreadsheet"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph } from "../src/graph-model"

interface Host { graph: Graph; undo: () => void }

function RoundTrip({ host }: { host: { current: Host | null } }) {
    const { graph, handleAction, undo, actionLog } = useGraphActions({ nodes: [], connections: [] })
    host.current = { graph, undo }
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            actionLog={actionLog}
            onAction={(a: NodeGraphAction) => handleAction(a)}
            initialViewport={{ x: 0, y: 0, scale: 1 }}
        />
    )
}

function mountBoard(): { current: Host | null } {
    const host: { current: Host | null } = { current: null }
    mountTestHarness(<RoundTrip host={host} />)
    flushAll()
    return host
}

function pressPaste(): void {
    magerie.injectKeyboardEvent("down", "v", "KeyV", primaryModifier())
    magerie.injectKeyboardEvent("up", "v", "KeyV", primaryModifier())
    advanceFrames(2)
}

function decided(): { intents: string[]; chosen: string | null } {
    const d = _lastPasteDecisionForTests()
    if (!d) throw new Error("the paste never reached the classifier")
    return { intents: d.intents.map(i => i.kind), chosen: d.chosen?.kind ?? null }
}

/** The one node the paste made, its workbook, and the workbook's rows. */
function pastedSheet(host: { current: Host | null }, rows: number, columns: number): { nodeId: string; sheet: string; cells: string[][] } {
    const nodes = host.current!.graph.nodes
    expect(nodes.map(n => n.type)).toEqual(["spreadsheet"])
    const sheet = peekSheetForNode(nodes[0].id)
    expect(sheet === undefined ? "no workbook" : "workbook").toBe("workbook")
    const cells = Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => magerie.sheet!.formattedValue(sheet!, 0, r + 1, c + 1) ?? ""))
    return { nodeId: nodes[0].id, sheet: sheet!, cells }
}

/** Excel and Numbers also put a picture of the cells on the clipboard; the
 *  test clipboard holds one kind at a time, so the picture is stubbed. */
function withCellsPicture(): void {
    stubNative(magerie, "hasClipboardImage", () => true)
    stubNative(magerie, "getClipboardImagePath", (destPath: string) => destPath)
}

/** A captured Mac clipboard (fixtures/clipboard/mac-*.pasteboard.txt):
 *  the pasteboard's types, a "---" line, then its public.html. */
function macCapture(name: string): { types: string[]; html: string } {
    const read = magerie.fs.readFile(repoPath(`js/tests/fixtures/clipboard/${name}.pasteboard.txt`))
    if (!read.ok) throw new Error(`${name}: ${read.error.message}`)
    const at = read.value.indexOf("\n---\n")
    expect(at > 0 ? "capture" : "no --- line").toBe("capture")
    return { types: read.value.slice(0, at).split("\n"), html: read.value.slice(at + 5) }
}

describe("board paste: a table becomes a Spreadsheet (#1088)", () => {
    afterEach(() => {
        magerie.copyToClipboard("")
        releaseAllSheets()
    })

    test("an Excel copy (TSV, HTML and a picture) makes a selected sheet with Excel's look, header frozen; one undo removes it", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({
            text: "Item\tPrice\tShare\nInk\t$4.50\t25%\nPaper\t$12.00\t75%\n",
            tsv: "Item\tPrice\tShare\nInk\t$4.50\t25%\nPaper\t$12.00\t75%\n",
            // Excel's clipboard HTML: a <style> block of classes for the look.
            html: "<html><head><style><!--td {color:windowtext; font-weight:400;}\n.xl65 {font-weight:700; background:#DDEBF7; mso-pattern:black none;}\n.xl66 {mso-number-format:\"\\0022$\\0022\\#\\,\\#\\#0\\.00\"; color:#C00000;}--></style></head><body><table><tr><td class=xl65>Item</td><td class=xl65>Price</td><td class=xl65>Share</td></tr><tr><td>Ink</td><td class=xl66 x:num=\"4.5\">$4.50</td><td x:num=\"0.25\">25%</td></tr><tr><td>Paper</td><td class=xl66 x:num=\"12\">$12.00</td><td x:num=\"0.75\">75%</td></tr></table></body></html>",
        })
        withCellsPicture()
        pressPaste()
        expect(decided().chosen).toBe("spreadsheet")
        const { nodeId, sheet, cells } = pastedSheet(host, 3, 3)
        expect(cells).toEqual([["Item", "Price", "Share"], ["Ink", "$4.50", "25%"], ["Paper", "$12.00", "75%"]])
        // Typed, not text: the price is a number with its currency format.
        expect(magerie.sheet!.content(sheet, 0, 2, 2)).toBe("4.5")
        expect([magerie.sheet!.cellStyle(sheet, 0, 1, 1)?.bold, magerie.sheet!.cellStyle(sheet, 0, 1, 1)?.fill, magerie.sheet!.view(sheet)?.frozenRows]).toEqual([true, "#DDEBF7", 1])
        expect(magerie.sheet!.cellStyle(sheet, 0, 2, 2)?.color).toBe("#C00000")
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([nodeId])
        host.current!.undo()
        flushAll()
        expect(host.current!.graph.nodes.length).toBe(0)
    })

    test("a real Google Sheets copy (HTML with inline styles, no TSV flavour) makes a sheet with its fill, bold and currency", () => {
        const sheets = macCapture("mac-sheets")
        expect(sheets.types.includes("public.utf8-tab-separated-values-text")).toBe(false)
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "aaa\tbbb\tggg\t$111.00", html: sheets.html })
        pressPaste()
        expect(decided().chosen).toBe("spreadsheet")
        const { sheet, cells } = pastedSheet(host, 1, 4)
        expect(cells).toEqual([["aaa", "bbb", "ggg", "$111.00"]])
        expect([magerie.sheet!.cellStyle(sheet, 0, 1, 1)?.fill, magerie.sheet!.cellStyle(sheet, 0, 1, 2)?.bold, magerie.sheet!.cellStyle(sheet, 0, 1, 3)?.bold]).toEqual(["#00FF00", true, false])
        // No format attribute here: the currency comes from the text, as typed.
        expect(magerie.sheet!.content(sheet, 0, 1, 4)).toBe("111")
    })

    test("a real Numbers copy (HTML and pictures, no TSV flavour) makes a sheet with its fill and bold, not a picture", () => {
        const numbers = macCapture("mac-numbers")
        expect([numbers.types.includes("public.png"), numbers.types.includes("public.utf8-tab-separated-values-text")]).toEqual([true, false])
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "abc\tggg\tOff\t$111.00", html: numbers.html })
        withCellsPicture()
        pressPaste()
        expect(decided()).toEqual({ intents: ["spreadsheet", "image", "text"], chosen: "spreadsheet" })
        const { sheet, cells } = pastedSheet(host, 1, 4)
        expect(cells).toEqual([["abc", "ggg", "Off", "$111.00"]])
        expect(magerie.sheet!.cellStyle(sheet, 0, 1, 1)).toEqual({ bold: false, italic: false, underline: false, strike: false, color: null, fill: "#7AFF3E", align: "left", valign: "top", wrap: false })
        // Numbers' cell size, padding included, becomes the column width.
        expect(magerie.sheet!.trackSize(sheet, 0, "column", 1)).toBe(97)
        expect([magerie.sheet!.cellStyle(sheet, 0, 1, 2)?.bold, magerie.sheet!.content(sheet, 0, 1, 4)]).toEqual([true, "111"])
    })

    test("CSV text makes a sheet, quoted commas kept", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "name,qty\napples,3\n\"pears, ripe\",5" })
        pressPaste()
        expect(pastedSheet(host, 3, 2).cells).toEqual([["name", "qty"], ["apples", "3"], ["pears, ripe", "5"]])
    })

    test("TSV text makes a sheet", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "layer\topacity\nsky\t80\nhills\t100" })
        pressPaste()
        expect(pastedSheet(host, 3, 2).cells).toEqual([["layer", "opacity"], ["sky", "80"], ["hills", "100"]])
    })

    test("a Markdown table makes a sheet: no separator row, no empty edge columns", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "| Brush | Size |\n| --- | ---: |\n| Pencil | 4 |\n| Airbrush | 40 |\n" })
        pressPaste()
        expect(pastedSheet(host, 4, 3).cells).toEqual([["Brush", "Size", ""], ["Pencil", "4", ""], ["Airbrush", "40", ""], ["", "", ""]])
    })

    test("JSON rows make a sheet, the keys its header", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "[{\"shot\": \"A\", \"frames\": 12}, {\"shot\": \"B\", \"frames\": 30, \"note\": \"slow\"}]" })
        pressPaste()
        expect(pastedSheet(host, 3, 3).cells).toEqual([["shot", "frames", "note"], ["A", "12", ""], ["B", "30", "slow"]])
    })

    test("Cmd+V twice on the board makes two sheets: the pasted sheet is selected but leaves the keys with the board", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "name,qty\napples,3\npears,5" })
        pressPaste()
        const first = host.current!.graph.nodes[0]
        const grid = `spreadsheet-grid-${first.id}`
        expect(getNodeGraphDebugState().selectedNodeIds).toEqual([first.id])
        expect(magerie.getFocusedTestId() === grid ? "the grid took the keys" : "keys on the board").toBe("keys on the board")
        pressPaste()
        expect(host.current!.graph.nodes.map(n => n.type)).toEqual(["spreadsheet", "spreadsheet"])
        // The first sheet kept its header: the second Cmd+V did not land in it.
        expect(magerie.sheet!.formattedValue(peekSheetForNode(first.id)!, 0, 1, 1)).toBe("name")
    })

    test("the first press into a pasted sheet gives it the keys", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "name,qty\napples,3\npears,5" })
        pressPaste()
        const grid = `spreadsheet-grid-${host.current!.graph.nodes[0].id}`
        expect(magerie.getFocusedTestId() === grid ? "the grid took the keys" : "keys on the board").toBe("keys on the board")
        click(grid)
        advanceFrames(2)
        expect(magerie.getFocusedTestId()).toBe(grid)
    })

    test("prose makes no sheet: it pastes as a Text node", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({ text: "Remember to soften the hills, then try a warmer sky. Ask Ada, before Friday, about the frame count." })
        pressPaste()
        expect(decided().intents.includes("spreadsheet")).toBe(false)
        expect(host.current!.graph.nodes.map(n => n.type)).toEqual(["text"])
    })

    test("a browser's image copy stays an image", () => {
        const host = mountBoard()
        magerie._setClipboardForTests?.({ html: "<meta charset=\"utf-8\"><img src=\"https://example.com/cat.png\">" })
        withCellsPicture()
        pressPaste()
        expect(decided().chosen).toBe("image")
        expect(host.current!.graph.nodes.map(n => n.type)).toEqual(["image"])
    })

    for (const [app, typesOf] of [
        ["Excel", () => ["public.utf8-tab-separated-values-text", "public.html"]],
        // Numbers has no TSV flavour: its iWork marker names the table (a real capture).
        ["Numbers", () => macCapture("mac-numbers").types],
    ] as const) {
        test(`a ${app} copy over the cap says so and pastes no picture`, () => {
            const host = mountBoard()
            const types = typesOf()
            stubNative(magerie, "getClipboardFlavors", () => ({ types, html: "", tsv: "", urls: [], truncated: true }))
            stubNative(magerie, "getClipboardText", () => "")
            withCellsPicture()
            const failed: string[] = []
            stubNative(magerie.progress!, "fail", (_id: number, reason: string) => { failed.push(reason) })
            pressPaste()
            expect(decided().chosen).toBe(null)
            expect(failed).toEqual(["Too large for a sheet (over 50 MB)"])
            expect(host.current!.graph.nodes.length).toBe(0)
        })
    }
})
