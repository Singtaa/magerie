// The `table` port type: a Spreadsheet's cells on a wire, as pure JSON. A
// Spreadsheet gives one; a Chart reads it. It connects only to itself and to
// `any`, in the JS table and in native GraphCore alike.

import { describe, test, expect, afterEach } from "./framework"
import { arePortTypesCompatible, PORT_TYPES, PORT_TYPE_VISUALS } from "../src/graph-model"
import { coerceOutput } from "../src/pipeline"
import { translateNativeOutputToNodeOutput, encodeNodeOutputToNative } from "../src/pipeline/nativeOutputCodec"
import type { NodeOutput, TableSheet } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import { releaseAllSheets, sheetForNode } from "../src/spreadsheet"
import { createMockContext } from "./test-helpers"

const SHEETS: TableSheet[] = [
    { name: "Sheet1", rows: [["City", "Share"], ["Porto", { value: 0.4, text: "40%" }], ["Bergen", null], [true, -3.5]] },
    { name: "Notes", rows: [] },
]

describe("table port type", () => {
    test("a circle of the numbers' family, wired only to itself and any", () => {
        expect([PORT_TYPE_VISUALS.table.family, PORT_TYPE_VISUALS.table.shape]).toEqual(["numeric", "circle"])
        const takes = PORT_TYPES.filter(t => arePortTypesCompatible("table", t))
        const gives = PORT_TYPES.filter(t => arePortTypesCompatible(t, "table"))
        expect([...takes].sort()).toEqual(["any", "table"])
        expect([...gives].sort()).toEqual(["any", "table"])
        const t: NodeOutput = { type: "table", sheets: SHEETS }
        expect(coerceOutput(t, "table")).toBe(t)
        expect(coerceOutput(t, "image")).toBe(null)
    })

    test("it round-trips through native, and a payload that is not one is empty or an error", () => {
        const encoded = encodeNodeOutputToNative({ portId: "out-table", output: { type: "table", sheets: SHEETS } })
        expect(encoded).toHaveLength(1)
        expect(encoded[0].textureId).toBe("")
        const back = translateNativeOutputToNodeOutput(encoded[0], "table")
        if (back.type !== "table") throw new Error(`decoded a ${back.type}`)
        expect(back.sheets).toEqual(SHEETS)
        const at = (valueJson: string) => translateNativeOutputToNodeOutput({ portId: "p", textureId: "", valueJson, byteSize: 0 }, "table").type
        expect([at(""), at("{\"nope\":1}"), at("{not json")]).toEqual(["empty", "empty", "error"])
    })

    test("native GraphCore connects a Spreadsheet's table to a Chart and refuses an image", () => {
        if (!magerie.graph) throw new Error("native graph bindings not bound")
        const g = magerie.graph.create()!
        g.registerNodeType({ type: "spreadsheet", outputs: [{ id: "out-table", type: "table" }] })
        g.registerNodeType({ type: "chart", inputs: [{ id: "in-table", type: "table" }, { id: "in-image", type: "image" }] })
        g.addNode({ id: "s", type: "spreadsheet", x: 0, y: 0 })
        g.addNode({ id: "c", type: "chart", x: 200, y: 0 })
        expect(g.canConnect("s", "out-table", "c", "in-table").ok).toBe(true)
        expect(g.canConnect("s", "out-table", "c", "in-image").ok).toBe(false)
        g.release()
    })
})

describe("a Spreadsheet's Table output", () => {
    afterEach(() => releaseAllSheets())

    test("real values, formulas worked out, a number's format beside it, every sheet", async () => {
        const id = sheetForNode("tableOut")!
        const put = (row: number, column: number, text: string) => expect(magerie.sheet!.setInput(id, 0, row, column, text)).toBe(true)
        put(1, 1, "City"); put(1, 2, "Letters"); put(1, 3, "Share")
        put(2, 1, "Porto"); put(2, 2, "3912345"); put(2, 3, "40%")
        put(3, 1, "Bergen"); put(3, 2, "=B2*2")
        const def = getNodeRegistry().get("spreadsheet")!
        const [out] = await def.execute(def.getDefaultParams(), createMockContext({ nodeId: "tableOut" }))
        expect(out.portId).toBe("out-table")
        if (out.output.type !== "table") throw new Error(`gave a ${out.output.type}`)
        const [sheet] = out.output.sheets
        expect(sheet.rows[0]).toEqual(["City", "Letters", "Share"])
        expect(sheet.rows[1].slice(0, 2)).toEqual(["Porto", 3912345])
        expect(sheet.rows[1][2]).toEqual({ value: 0.4, text: "40%" })
        expect(sheet.rows[2].slice(0, 2)).toEqual(["Bergen", 7824690])
    })

    test("a node with no workbook gives an empty table, and makes none", async () => {
        const def = getNodeRegistry().get("spreadsheet")!
        const [out] = await def.execute(def.getDefaultParams(), createMockContext({ nodeId: "noSheet" }))
        expect(["empty", "table"].includes(out.output.type)).toBe(true)
        if (out.output.type === "table") expect(out.output.sheets).toHaveLength(0)
    })
})
