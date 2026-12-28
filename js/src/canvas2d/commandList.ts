// Canvas2D display-list format: the contract between the JS recorder and the
// native executors (Direct2D / CoreGraphics). See
// docs/canvas2d-rearchitecture.md and #348.
//
// A recipe is a flat Float64Array of `[opcode, ...args]` records plus ref
// tables for textures and strings. Every arg is f64 (ints, 0..1 colours, coords), so a
// frame is one contiguous buffer and one JS->native crossing. Most opcodes
// have a fixed arity (OP_ARITY); the negative ones are computed from the
// record itself.
//
// Only the format and the encoder live here: the recorder and the native
// binding consume it, and neither re-defines opcodes.

import type { DrawableSource, Canvas2DCommandList, OpCode } from "./types"

// Opcodes

// Wire values are frozen: the native decoder switches on them. Append new
// opcodes at the end; never renumber.
export const Op = {
    SAVE: 0,
    RESTORE: 1,
    SET_TRANSFORM: 2,        // a b c d e f
    TRANSFORM: 3,            // a b c d e f  (multiply onto current)
    SET_FILL_COLOR: 4,       // r g b a   (0..1)
    SET_STROKE_COLOR: 5,     // r g b a
    SET_GLOBAL_ALPHA: 6,     // a
    SET_BLEND_MODE: 7,       // mode (BlendTextures enum)
    SET_LINE_WIDTH: 8,       // w
    SET_LINE_CAP: 9,         // cap (0 butt, 1 round, 2 square)
    SET_LINE_JOIN: 10,       // join (0 miter, 1 round, 2 bevel)
    SET_MITER_LIMIT: 11,     // m
    SET_LINE_DASH: 12,       // n v0..v(n-1)   (VARIABLE arity)
    SET_LINE_DASH_OFFSET: 13, // o
    FILL_RECT: 14,           // x y w h
    CLEAR_RECT: 15,          // x y w h
    STROKE_RECT: 16,         // x y w h
    BEGIN_PATH: 17,
    CLOSE_PATH: 18,
    MOVE_TO: 19,             // x y
    LINE_TO: 20,             // x y
    RECT: 21,                // x y w h
    ARC: 22,                 // cx cy r a0 a1 ccw
    ARC_TO: 23,              // x1 y1 x2 y2 r
    QUAD_TO: 24,             // cx cy x y
    CUBIC_TO: 25,            // c1x c1y c2x c2y x y
    ELLIPSE: 26,             // cx cy rx ry rot a0 a1 ccw
    FILL: 27,                // rule (0 nonzero, 1 evenodd)
    STROKE: 28,
    CLIP: 29,                // rule
    DRAW_IMAGE: 30,          // texRefIdx sx sy sw sh dx dy dw dh
    SET_FILL_GRADIENT: 31,   // gradRefIdx
    SET_STROKE_GRADIENT: 32, // gradRefIdx
    // Text
    SET_FONT: 33,            // strRefIdx
    FILL_TEXT: 34,           // strRefIdx x y maxWidth
    STROKE_TEXT: 35,         // strRefIdx x y maxWidth
} as const

/** Args after the opcode word. Negative means variable: -1 (SET_LINE_DASH)
 *  is a count `n` then `n` lengths; -2, -3, -4 are below. */
export const OP_ARITY: Record<number, number> = {
    [Op.SAVE]: 0,
    [Op.RESTORE]: 0,
    [Op.SET_TRANSFORM]: 6,
    [Op.TRANSFORM]: 6,
    [Op.SET_FILL_COLOR]: 4,
    [Op.SET_STROKE_COLOR]: 4,
    [Op.SET_GLOBAL_ALPHA]: 1,
    [Op.SET_BLEND_MODE]: 1,
    [Op.SET_LINE_WIDTH]: 1,
    [Op.SET_LINE_CAP]: 1,
    [Op.SET_LINE_JOIN]: 1,
    [Op.SET_MITER_LIMIT]: 1,
    [Op.SET_LINE_DASH]: -1,
    [Op.SET_LINE_DASH_OFFSET]: 1,
    [Op.FILL_RECT]: 4,
    [Op.CLEAR_RECT]: 4,
    [Op.STROKE_RECT]: 4,
    [Op.BEGIN_PATH]: 0,
    [Op.CLOSE_PATH]: 0,
    [Op.MOVE_TO]: 2,
    [Op.LINE_TO]: 2,
    [Op.RECT]: 4,
    [Op.ARC]: 6,
    [Op.ARC_TO]: 5,
    [Op.QUAD_TO]: 4,
    [Op.CUBIC_TO]: 6,
    [Op.ELLIPSE]: 8,
    [Op.FILL]: 1,
    [Op.STROKE]: 0,
    [Op.CLIP]: 1,
    [Op.DRAW_IMAGE]: 9,
    // Gradients are inline-encoded (no ref table): kind, 6 placement params,
    // stopCount, then 5 values per stop (offset, r, g, b, a). -2 == that
    // variable arity (computed from args[7]).
    [Op.SET_FILL_GRADIENT]: -2,
    [Op.SET_STROKE_GRADIENT]: -2,
    // Text strings are inline-encoded as UTF-16 code units. SET_FONT is
    // [len, chars...] (-3 == 1 + args[0]); FILL_TEXT/STROKE_TEXT are
    // [len, chars..., x, y, maxWidth] (-4 == 4 + args[0]).
    [Op.SET_FONT]: -3,
    [Op.FILL_TEXT]: -4,
    [Op.STROKE_TEXT]: -4,
}

// Ref table

// Encoder

const INITIAL_CAPACITY = 256

/** The recorder keeps one and reset()s it each frame, so the stream buffer
 *  is not reallocated per frame. */
export class Canvas2DCommandBuffer {
    private buf: Float64Array = new Float64Array(INITIAL_CAPACITY)
    private len = 0
    private readonly textures: DrawableSource[] = []
    private readonly strings: string[] = []

    /** The caller passes the right arity; nothing checks it here. */
    push(op: OpCode, ...args: number[]): void {
        this.ensure(1 + args.length)
        this.buf[this.len++] = op
        for (let i = 0; i < args.length; i++) this.buf[this.len++] = args[i]
    }

    addTexture(src: DrawableSource): number {
        this.textures.push(src)
        return this.textures.length - 1
    }

    /** Register a font/text string (phase 2); returns its ref index. */
    addString(s: string): number {
        this.strings.push(s)
        return this.strings.length - 1
    }

    get length(): number {
        return this.len
    }

    /** Copies, so a later reset() and re-record cannot change a list already
     *  handed out. The exact-sized copy (tens of doubles for a typical recipe)
     *  is the only per-frame allocation: reset keeps the peak capacity. */
    finish(): Canvas2DCommandList {
        return {
            ops: this.buf.slice(0, this.len),
            opCount: this.len,
            textures: this.textures.slice(),
            strings: this.strings.slice(),
        }
    }

    reset(): void {
        this.len = 0
        this.textures.length = 0
        this.strings.length = 0
    }

    private ensure(extra: number): void {
        const need = this.len + extra
        if (need <= this.buf.length) return
        let cap = this.buf.length * 2
        while (cap < need) cap *= 2
        const grown = new Float64Array(cap)
        grown.set(this.buf.subarray(0, this.len))
        this.buf = grown
    }
}

// Decoder (reference / test helper)

/** Mirrors the native decoder, so tests can check an encoding without a GPU.
 *  Throws on an unknown opcode or a truncated record. */
export function decodeCommandList(
    list: Canvas2DCommandList,
    visit: (op: OpCode, args: number[]) => void,
): void {
    const { ops, opCount } = list
    let i = 0
    while (i < opCount) {
        const op = ops[i++] as OpCode
        const fixed = OP_ARITY[op]
        if (fixed === undefined) throw new Error(`decodeCommandList: unknown opcode ${op} at ${i - 1}`)
        let arity = fixed
        if (fixed === -1) {
            // SET_LINE_DASH: count + that many segments.
            const n = ops[i]
            arity = 1 + (Number.isFinite(n) ? n : 0)
        } else if (fixed === -2) {
            // SET_*_GRADIENT: kind + 6 params + stopCount, then 5 per stop.
            const stopCount = ops[i + 7]
            arity = 8 + 5 * (Number.isFinite(stopCount) ? stopCount : 0)
        } else if (fixed === -3) {
            // SET_FONT: [len, chars...].
            const n = ops[i]
            arity = 1 + (Number.isFinite(n) ? n : 0)
        } else if (fixed === -4) {
            // FILL_TEXT / STROKE_TEXT: [len, chars..., x, y, maxWidth].
            const n = ops[i]
            arity = 4 + (Number.isFinite(n) ? n : 0)
        }
        if (i + arity > opCount) throw new Error(`decodeCommandList: truncated record for opcode ${op}`)
        const args: number[] = []
        for (let k = 0; k < arity; k++) args.push(ops[i + k])
        i += arity
        visit(op, args)
    }
}
