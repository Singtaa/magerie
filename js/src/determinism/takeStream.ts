// A take's stream (docs/design/record-mode.md section 3: "record the result,
// replay the result"). While a take records or replays, every id and seed the
// board mints for its document comes from here, numbered from the take's
// start, so a replay mints what the take minted whatever the process did
// before (the window's earlier strokes, ids, counters). Outside a take the
// callers keep their random sources.

import type { BoardClock, TakeFork, TakePurpose } from "./types"

const BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz"
const HEX = "0123456789abcdef"

let active = false
let salt = ""
let counts = new Map<TakePurpose, number>()
/** Bumped by every beginTake and endTake, so a fork outlives no take. */
let generation = 0
let clock: BoardClock | null = null

/** cyrb128: four 32-bit hashes of a string. A guid needs more than one
 *  32-bit seed's worth of ids before two collide. */
function cyrb128(str: string): [number, number, number, number] {
    let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762
    for (let i = 0; i < str.length; i++) {
        const k = str.charCodeAt(i)
        h1 = h2 ^ Math.imul(h1 ^ k, 597399067)
        h2 = h3 ^ Math.imul(h2 ^ k, 2869860233)
        h3 = h4 ^ Math.imul(h3 ^ k, 951274213)
        h4 = h1 ^ Math.imul(h4 ^ k, 2716044179)
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067)
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233)
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213)
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179)
    h1 ^= h2 ^ h3 ^ h4
    h2 ^= h1
    h3 ^= h1
    h4 ^= h1
    return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0]
}

/** sfc32: a [0, 1) generator over 128 bits of state. */
function sfc32([s0, s1, s2, s3]: [number, number, number, number]): () => number {
    let a = s0, b = s1, c = s2, d = s3
    return () => {
        a |= 0; b |= 0; c |= 0; d |= 0
        const t = (((a + b) | 0) + d) | 0
        d = (d + 1) | 0
        a = b ^ (b >>> 9)
        b = (c + (c << 3)) | 0
        c = (c << 21) | (c >>> 11)
        c = (c + t) | 0
        return (t >>> 0) / 4294967296
    }
}

/** A fresh take's salt, for its meta: each take mints its own ids, so a
 *  second take on the same board never mints the first one's again. */
export function newTakeSalt(): string {
    let out = ""
    for (let i = 0; i < 16; i++) out += BASE36[(Math.random() * 36) | 0]
    return out
}

/** A take records or replays from now, with the salt its meta holds: its
 *  stream starts at the beginning. */
export function beginTake(takeSalt: string): void {
    active = true
    salt = takeSalt
    counts = new Map()
    generation++
}

/** The take is over: callers mint at random again. */
export function endTake(): void {
    active = false
    salt = ""
    counts = new Map()
    generation++
}

function bump(purpose: TakePurpose): number {
    const n = (counts.get(purpose) ?? 0) + 1
    counts.set(purpose, n)
    return n
}

function next(purpose: TakePurpose): () => number {
    const n = bump(purpose)
    const r = sfc32(cyrb128(`${salt}|${purpose}#${n}`))
    for (let i = 0; i < 4; i++) r()
    return r
}

/** A [0, 1) generator for one mint of `purpose` (a drop's scatter, say):
 *  the take's next one, or null outside a take. */
export function takeRandom(purpose: TakePurpose): (() => number) | null {
    return active ? next(purpose) : null
}

/** `length` base-36 characters for the take's next `purpose` id, or null
 *  outside a take. */
export function takeToken(purpose: TakePurpose, length = 8): string | null {
    if (!active) return null
    const r = next(purpose)
    let out = ""
    for (let i = 0; i < length; i++) out += BASE36[(r() * 36) | 0]
    return out
}

/** A UUID v4 for the take's next `purpose` id, or null outside a take. */
export function takeGuid(purpose: TakePurpose): string | null {
    if (!active) return null
    const r = next(purpose)
    let out = ""
    for (let i = 0; i < 36; i++) {
        if (i === 8 || i === 13 || i === 18 || i === 23) out += "-"
        else if (i === 14) out += "4"
        else if (i === 19) out += HEX[((r() * 4) | 0) + 8]
        else out += HEX[(r() * 16) | 0]
    }
    return out
}

const forkGenerations = new WeakMap<TakeFork, number>()

/** A stream of its own for work that mints across event-loop turns (a file
 *  drop between its files): what runs inside the fork mints from it, numbered
 *  from the fork, so an edit that mints while the work waits shifts neither
 *  the work's ids nor its own. The fork takes the take's next `purpose` now;
 *  outside a take, or once the take is over, the work runs as it is. */
export function forkTake(purpose: TakePurpose): TakeFork {
    if (!active) return Object.assign(<R>(fn: () => R): R => fn(), { job: null })
    const forkSalt = `${salt}|${purpose}#${bump(purpose)}`
    const forkCounts = new Map<TakePurpose, number>()
    const forkGeneration = generation
    const fork = Object.assign(<R>(fn: () => R): R => {
        if (!active || generation !== forkGeneration) return fn()
        const outerSalt = salt, outerCounts = counts
        salt = forkSalt
        counts = forkCounts
        try {
            return fn()
        } finally {
            if (generation === forkGeneration) {
                salt = outerSalt
                counts = outerCounts
            }
        }
    }, { job: forkSalt })
    forkGenerations.set(fork, forkGeneration)
    return fork
}


/** The fork belongs to the take now recording or replaying. */
export function forkInTake(fork: TakeFork): boolean {
    return active && fork.job !== null && forkGenerations.get(fork) === generation
}

/** The clock the board's time-based painting and previews read: a replay
 *  sets the take's, so a hold at a gate or a slow frame is not read as the
 *  hand holding still. Null: the wall clock. */
export function setBoardClock(fn: BoardClock | null): void {
    clock = fn
}

/** Milliseconds on the board's clock. */
export function boardNow(): number {
    return clock ? clock() : Date.now()
}
