// gesture() (#922 M15): one pointer gesture as a hand makes it. The setup
// names the pointer, the held button and the modifiers once; down, moveTo and
// up queue the samples, and run() injects them through injectPointerEvent.
//
//   gesture({ pointer: "pen", button: 0 }).down(x, y, { pressure: 0.5 })
//       .moveTo(x + 40, y, { steps: 4 }).up().run()
//
// frameMs sets what passes between samples: above 0, one frame of that many
// ms after each but the last, so timers and animations run inside the gesture
// as they would under a hand (drag() and paintStroke() use FRAME_MS, #922
// M15c); 0, a flush after each and no time; omitted or null, back to back
// with one flush at the end.

import { advanceFrames, flushAll } from "./utils"

/** One frame at 60 Hz: what drag() and paintStroke() let pass between samples. */
export const FRAME_MS = 16

export interface GestureSetup {
    pointer?: "mouse" | "pen"
    /** 0 left (default), 1 middle, 2 right: held on the down and every move. */
    button?: number
    modifiers?: number
    /** See the header: null (or omitted) is a burst with no time between samples. */
    frameMs?: number | null
}

/** Pen fields; each one set carries on to the samples after it. */
export interface GesturePen {
    pressure?: number
    tiltX?: number
    tiltY?: number
}

export interface Gesture {
    down(x: number, y: number, pen?: GesturePen): Gesture
    /** A straight line from the last point in `steps` moves (1). */
    moveTo(x: number, y: number, options?: { steps?: number } & GesturePen): Gesture
    up(): Gesture
    run(): void
}

type Sample = { type: "down" | "move" | "up"; x: number; y: number; pen: GesturePen }

export function gesture(setup: GestureSetup = {}): Gesture {
    const samples: Sample[] = []
    let pen: GesturePen = {}
    let at: { x: number; y: number } | null = null
    let ended = false

    const keepPen = (next?: GesturePen) => {
        if (!next) return
        const { pressure, tiltX, tiltY } = next
        pen = {
            ...pen,
            ...(pressure !== undefined && { pressure }),
            ...(tiltX !== undefined && { tiltX }),
            ...(tiltY !== undefined && { tiltY }),
        }
    }
    const pointerAt = (verb: string) => {
        if (!at) throw new Error(`gesture: ${verb}() before down()`)
        if (ended) throw new Error(`gesture: ${verb}() after up()`)
        return at
    }

    const self: Gesture = {
        down(x, y, downPen) {
            if (at) throw new Error("gesture: a second down(); start another gesture()")
            keepPen(downPen)
            at = { x, y }
            samples.push({ type: "down", x, y, pen })
            return self
        },
        moveTo(x, y, options) {
            const from = pointerAt("moveTo")
            keepPen(options)
            const steps = options?.steps !== undefined && options.steps > 0 ? options.steps : 1
            for (let i = 1; i <= steps; i++) {
                const t = i / steps
                samples.push({ type: "move", x: from.x + (x - from.x) * t, y: from.y + (y - from.y) * t, pen })
            }
            at = { x, y }
            return self
        },
        up() {
            const { x, y } = pointerAt("up")
            ended = true
            samples.push({ type: "up", x, y, pen })
            return self
        },
        run() {
            const { frameMs } = setup
            samples.forEach((s, i) => {
                magerie.injectPointerEvent(s.type, s.x, s.y, {
                    ...(setup.button !== undefined && { button: setup.button }),
                    ...(setup.modifiers !== undefined && { modifiers: setup.modifiers }),
                    ...(setup.pointer === "pen" && { pointerType: "pen" as const }),
                    ...s.pen,
                })
                if (frameMs === 0) flushAll()
                else if (frameMs != null && i < samples.length - 1) advanceFrames(1, frameMs)
            })
            if (frameMs !== 0) flushAll()
            samples.length = 0
        },
    }
    return self
}
