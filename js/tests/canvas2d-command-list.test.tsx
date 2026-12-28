// Canvas2D display-list format — encode/decode round-trip.
// Locks the binary command-buffer contract (#348, phase 1) the JS
// recorder and the native D2D/CoreGraphics executors agree on. Pure JS, no GPU.

import { describe, test, expect } from "./framework"
import {
    Op,
    OP_ARITY,
    Canvas2DCommandBuffer,
    decodeCommandList,
    type OpCode,
    type Canvas2DCommandList,
} from "../src/canvas2d"

function collect(list: Canvas2DCommandList): { op: OpCode; args: number[] }[] {
    const out: { op: OpCode; args: number[] }[] = []
    decodeCommandList(list, (op, args) => out.push({ op, args }))
    return out
}

describe("Canvas2D command list — encode/decode", () => {
    test("fixed-arity records round-trip in order", () => {
        const b = new Canvas2DCommandBuffer()
        b.push(Op.SAVE)
        b.push(Op.SET_FILL_COLOR, 1, 0.5, 0, 1)
        b.push(Op.FILL_RECT, 10, 20, 30, 40)
        b.push(Op.RESTORE)
        const records = collect(b.finish())
        expect(records.length).toBe(4)
        expect(records[0].op).toBe(Op.SAVE)
        expect(records[0].args).toEqual([])
        expect(records[1].op).toBe(Op.SET_FILL_COLOR)
        expect(records[1].args).toEqual([1, 0.5, 0, 1])
        expect(records[2].op).toBe(Op.FILL_RECT)
        expect(records[2].args).toEqual([10, 20, 30, 40])
        expect(records[3].op).toBe(Op.RESTORE)
    })

    test("SET_LINE_DASH variable arity decodes by leading count", () => {
        const b = new Canvas2DCommandBuffer()
        b.push(Op.SET_LINE_DASH, 3, 4, 2, 6)   // count=3, segments 4,2,6
        b.push(Op.SET_LINE_DASH_OFFSET, 1.5)
        const records = collect(b.finish())
        expect(records[0].op).toBe(Op.SET_LINE_DASH)
        expect(records[0].args).toEqual([3, 4, 2, 6])
        expect(records[1].op).toBe(Op.SET_LINE_DASH_OFFSET)
        expect(records[1].args).toEqual([1.5])
    })

    test("SET_FILL_GRADIENT variable arity decodes by stop count", () => {
        const b = new Canvas2DCommandBuffer()
        // kind=0 (linear), 6 params, stopCount=2, then 2 stops (offset,r,g,b,a).
        b.push(Op.SET_FILL_GRADIENT, 0, 0, 0, 100, 0, 0, 0, 2,
            0, 1, 0, 0, 1,   // stop 0: red
            1, 0, 0, 1, 1)   // stop 1: blue
        b.push(Op.FILL_RECT, 0, 0, 10, 10)
        const records = collect(b.finish())
        expect(records[0].op).toBe(Op.SET_FILL_GRADIENT)
        expect(records[0].args.length).toBe(18)   // 8 + 5*2
        expect(records[0].args[7]).toBe(2)         // stopCount field
        // Decoder must resume correctly at the next record.
        expect(records[1].op).toBe(Op.FILL_RECT)
        expect(records[1].args).toEqual([0, 0, 10, 10])
    })

    test("inline text opcodes decode by leading length (SET_FONT / FILL_TEXT)", () => {
        const b = new Canvas2DCommandBuffer()
        // SET_FONT "Hi" -> [len=2, 'H', 'i']
        b.push(Op.SET_FONT, 2, 72, 105)
        // FILL_TEXT "Hi" at (5, 9), maxWidth 0 -> [len=2, 'H', 'i', 5, 9, 0]
        b.push(Op.FILL_TEXT, 2, 72, 105, 5, 9, 0)
        b.push(Op.FILL_RECT, 1, 2, 3, 4)
        const records = collect(b.finish())
        expect(records[0].op).toBe(Op.SET_FONT)
        expect(records[0].args).toEqual([2, 72, 105])          // 1 + 2 chars
        expect(records[1].op).toBe(Op.FILL_TEXT)
        expect(records[1].args).toEqual([2, 72, 105, 5, 9, 0])  // 4 + 2 chars
        // Decoder resumes at the next record after the variable text run.
        expect(records[2].op).toBe(Op.FILL_RECT)
        expect(records[2].args).toEqual([1, 2, 3, 4])
    })

    test("texture ref index threads through DRAW_IMAGE", () => {
        const b = new Canvas2DCommandBuffer()
        const idx = b.addTexture({ textureId: "tex-A", width: 64, height: 48 })
        b.push(Op.DRAW_IMAGE, idx, 0, 0, 64, 48, 10, 10, 128, 96)
        const list = b.finish()
        const records = collect(list)
        expect(records[0].op).toBe(Op.DRAW_IMAGE)
        expect(records[0].args[0]).toBe(idx)
        expect(list.textures[records[0].args[0]].textureId).toBe("tex-A")
        expect(list.textures[records[0].args[0]].width).toBe(64)
    })

    test("buffer grows past initial capacity without corruption", () => {
        const b = new Canvas2DCommandBuffer()
        // 300 fillRects = 1500 doubles, well past the 256 initial capacity.
        for (let i = 0; i < 300; i++) b.push(Op.FILL_RECT, i, i + 1, i + 2, i + 3)
        const records = collect(b.finish())
        expect(records.length).toBe(300)
        expect(records[299].args).toEqual([299, 300, 301, 302])
        expect(records[0].args).toEqual([0, 1, 2, 3])
    })

    test("finish() is a stable snapshot; reset() does not mutate it", () => {
        const b = new Canvas2DCommandBuffer()
        b.push(Op.FILL_RECT, 1, 2, 3, 4)
        b.addTexture({ textureId: "keep", width: 1, height: 1 })
        const list = b.finish()
        const before = collect(list)
        b.reset()
        b.push(Op.SAVE)
        // Original snapshot is unchanged by the reset + new writes: finish()
        // copies ops to an exact-sized array, so reusing the scratch buffer
        // can't clobber a list already handed to a consumer.
        expect(collect(list)).toEqual(before)
        expect(list.textures[0].textureId).toBe("keep")
    })

    test("OP_ARITY covers every opcode in Op", () => {
        for (const [name, code] of Object.entries(Op)) {
            expect(`${name}:${OP_ARITY[code] !== undefined}`).toBe(`${name}:true`)
        }
    })

    test("decoder throws on a truncated record", () => {
        // Hand-craft an ops stream that claims FILL_RECT but is short an arg.
        const bad: Canvas2DCommandList = {
            ops: new Float64Array([Op.FILL_RECT, 1, 2, 3]),  // needs 4 args
            opCount: 4,
            textures: [],
            strings: [],
        }
        expect(() => decodeCommandList(bad, () => {})).toThrow()
    })
})
