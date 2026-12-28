// The dab-stream oracle's file side (#770 P0): the tap's record layout, the
// golden format, golden IO, the byte-exact compare and the sentinel.
//
// The native tap (src/core/canvas/DabStreamTap.h) records every call that
// reaches a canvas's stroke API, in call order, 48 bytes a record: op, canvas,
// aux, aux2 as uint32, then eight float32. `magerie.canvas._dabTapTake()`
// hands the list over as one ArrayBuffer, which this file reads as a
// Uint32Array of 12 words a record, so a float compares by its BITS: -0 is not
// 0, and one NaN payload is not another.
//
// A golden is one case: the input that drove it (setup + every event, in the
// order the player ran them) and the records it produced. Format:
//
//   "DABO"  u32 format version  u32 header length  header (ASCII JSON)
//   u32 record count  records (delta-coded, below)
//
// Records are coded against the previous record of the same kind (op, plus the
// chunk for StrokeOpts): op u8, canvas / aux / aux2 as LEB128, a u8 mask of the
// float words that changed, then those words. A stroke's dabs mostly move in
// x and y only, so this keeps a golden at roughly a third of the raw size.
//
// Re-recording takes an explicit flag: a `.record` file in the fixtures
// directory whose first line is the commit the goldens are recorded at. A
// record run never passes (the sentinel test fails with the summary), so a
// flag left behind cannot turn the suite into a green no-op. What a record run
// may rewrite depends on WHY a golden differs:
//
//   new case, or a golden in an older format   rewritten
//   the case's INPUT changed (a case edit, a library.mage brush edit)
//                                               rewritten, named "input changed"
//   the STREAM changed under the same input     refused unless `.record` has an
//                                               `accept <case>` or `accept <family>/`
//                                               line for it (P2's route B is the
//                                               expected one)
//
// manifest.json keeps every golden's sha256 and a history entry per record
// run naming what changed and why; the sentinel fails on any golden that does
// not match it.

import { repoPath } from "../framework"

/** The golden FORMAT: bump it when the record layout, the tap's ops or the
 *  header change. Every golden is then re-recorded, and the summary still
 *  compares each with its old stream (without the ops the new format adds). */
export const DAB_ORACLE_FORMAT_VERSION = 2

/** A tree of goldens under js/tests/fixtures, each with its own goldens,
 *  manifest.json, `.record` flag and history. "dab-oracle" is today's JS
 *  engine, which every #770 P1 port reproduces byte for byte;
 *  "dab-oracle-routeb" is route B's JS reference (#770 P2), whose stream
 *  differs by design. Only the engine that owns a tree records into it
 *  (js/tests/dab-oracle-engines.ts). */
export type GoldenTree = "dab-oracle" | "dab-oracle-routeb"
const DEFAULT_TREE: GoldenTree = "dab-oracle"
const fixturesRel = (tree: GoldenTree) => `js/tests/fixtures/${tree}`
const MAGIC = 0x4f424144  // "DABO", little-endian
const WORDS = 12          // uint32 words per tap record

/** Tap ops (DabStreamTap.h `DabTapOp`). */
export const TapOp = {
    BeginStroke: 1,
    StrokeOpts: 2,
    Dab: 3,
    BeginDabBatch: 4,
    EndDabBatch: 5,
    CommitStroke: 6,
    CancelStroke: 7,
    ClearStrokeLayer: 8,
    RenderDabs: 9,
    Mark: 10,
    SelectionMask: 11,
    TextureIdentity: 12,
} as const

/** The ops each format version added, so a format bump's summary can compare
 *  an old golden with the new stream minus what the old format never had. */
const OPS_ADDED_IN: Record<number, number[]> = {
    2: [TapOp.TextureIdentity],
}

const OP_NAMES: Record<number, string> = {}
for (const [k, v] of Object.entries(TapOp)) OP_NAMES[v] = k

const DAB_FIELDS = ["worldX", "worldY", "radius", "opacity", "rotation", "wetPull", "wetDeposit", "wetBlurRadius"]
/** StrokeOpts in Canvas.cpp TapStrokeOpts order, eight a chunk. */
const STROKE_OPTS_FIELDS = [
    "size", "opacity", "flow", "spacing", "hardness", "blendMode", "renderingMode", "cloneOffsetX",
    "cloneOffsetY", "healSeamless", "roundness", "flipX", "flipY", "r", "g", "b",
    "a", "hasShape", "hasGrain", "grainMode", "grainDepth", "grainScale", "grade", "grainApply",
    "grainDetail", "grainDepthMin", "buildup", "alphaLock", "pull", "wetMixBlur", "wetBlur", "wetEdges",
    "burntEdges", "burntEdgesBlendMode", "grainMovement", "unused35", "unused36", "unused37", "unused38", "unused39",
]
const AUX_NAMES: Record<number, [string, string]> = {
    [TapOp.BeginStroke]: ["layer", "began"],
    [TapOp.StrokeOpts]: ["chunk", "aux2"],
    [TapOp.Dab]: ["finalFire", "squash (1 - roundness, f32 bits)"],
    [TapOp.RenderDabs]: ["layer", "dabCount"],
    [TapOp.Mark]: ["event", "aux2"],
    [TapOp.SelectionMask]: ["bound", "aux2"],
    [TapOp.TextureIdentity]: ["slot (1 shape, 2 grain)", "hash"],
}
/** DabStreamTap.h DabTapTextureSource: 0 not in the registry, 1 the file's
 *  bytes, 2 the pixels read back. */
const TEXTURE_FIELDS = ["width", "height", "source"]

export function opName(op: number): string {
    return OP_NAMES[op] ?? `op${op}`
}

function fieldName(op: number, aux: number, word: number): string {
    if (word === 0) return "op"
    if (word === 1) return "canvas"
    if (word === 2 || word === 3) return (AUX_NAMES[op] ?? ["aux", "aux2"])[word - 2]
    const f = word - 4
    if (op === TapOp.Dab) return DAB_FIELDS[f]
    if (op === TapOp.StrokeOpts) return STROKE_OPTS_FIELDS[aux * 8 + f] ?? `f${f}`
    if (op === TapOp.TextureIdentity) return TEXTURE_FIELDS[f] ?? `f${f}`
    return `f${f}`
}

// The live tap

/** Start a recording: the list and the canvas / layer numbering restart. */
export function tapOn(): void {
    magerie.canvas!._dabTap(true)
}

/** Stop and return everything recorded since tapOn, as 12 words a record. */
export function tapOff(): Uint32Array {
    const buf = magerie.canvas!._dabTapTake()
    magerie.canvas!._dabTap(false)
    if (buf.byteLength % (WORDS * 4) !== 0) throw new Error(`dab tap: ${buf.byteLength} bytes is not a whole number of records`)
    return new Uint32Array(buf)
}

/** Stamp the event the player is about to run, so a divergence names it. */
export function tapMark(eventIndex: number): void {
    magerie.canvas!._dabTapMark(eventIndex)
}

export function recordCount(records: Uint32Array): number {
    return records.length / WORDS
}

export function countOp(records: Uint32Array, op: number): number {
    let n = 0
    for (let i = 0; i < records.length; i += WORDS) if (records[i] === op) n++
    return n
}

/** The stream with the frame structure taken out: no Marks, no batch
 *  boundaries. What a stroke COMMITS, independent of which frame drew what:
 *  the stream the tick-rate cases compare. */
export function withoutFrames(records: Uint32Array): Uint32Array {
    return withoutOps(records, [TapOp.Mark, TapOp.BeginDabBatch, TapOp.EndDabBatch])
}

/** The stream with every record of the given ops taken out. */
export function withoutOps(records: Uint32Array, ops: ReadonlyArray<number>): Uint32Array {
    const out = new Uint32Array(records.length)
    let n = 0
    for (let i = 0; i < records.length; i += WORDS) {
        if (ops.includes(records[i])) continue
        out.set(records.subarray(i, i + WORDS), n)
        n += WORDS
    }
    return out.slice(0, n)
}

// Numbers that JSON cannot carry

/** JSON with NaN, the infinities and -0 kept (tagged strings), and non-ASCII
 *  escaped, so the header is plain ASCII and round-trips exactly. */
export function oracleJson(value: unknown): string {
    const s = JSON.stringify(value, (_k, v) => {
        if (typeof v !== "number") return v
        if (Number.isNaN(v)) return "#NaN"
        if (v === Infinity) return "#Inf"
        if (v === -Infinity) return "#-Inf"
        if (Object.is(v, -0)) return "#-0"
        return v
    })
    return s.replace(/[\u0080-￿]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
}

export function parseOracleJson<T>(text: string): T {
    return JSON.parse(text, (_k, v) => {
        if (v === "#NaN") return NaN
        if (v === "#Inf") return Infinity
        if (v === "#-Inf") return -Infinity
        if (v === "#-0") return -0
        return v
    }) as T
}

// Golden encode / decode

/** What a golden's header holds. `input` is the case's setup and the events
 *  the player ran (drain ticks included), exactly as replayed. */
export interface OracleHeader {
    formatVersion: number
    case: string
    /** The commit the golden was recorded at (the `.record` file's content). */
    commit: string
    input: unknown
}

class ByteWriter {
    private buf = new Uint8Array(1 << 16)
    private n = 0
    private grow(extra: number) {
        if (this.n + extra <= this.buf.length) return
        let cap = this.buf.length
        while (cap < this.n + extra) cap *= 2
        const next = new Uint8Array(cap)
        next.set(this.buf.subarray(0, this.n))
        this.buf = next
    }
    u8(v: number) { this.grow(1); this.buf[this.n++] = v & 0xff }
    u32(v: number) {
        this.grow(4)
        this.buf[this.n++] = v & 0xff
        this.buf[this.n++] = (v >>> 8) & 0xff
        this.buf[this.n++] = (v >>> 16) & 0xff
        this.buf[this.n++] = (v >>> 24) & 0xff
    }
    leb(v: number) {
        let x = v >>> 0
        do {
            let b = x & 0x7f
            x >>>= 7
            if (x !== 0) b |= 0x80
            this.u8(b)
        } while (x !== 0)
    }
    ascii(s: string) {
        this.grow(s.length)
        for (let i = 0; i < s.length; i++) this.buf[this.n++] = s.charCodeAt(i) & 0x7f
    }
    bytes(): Uint8Array { return this.buf.slice(0, this.n) }
}

class ByteReader {
    private n = 0
    constructor(private buf: Uint8Array, private what: string) {}
    private need(k: number) {
        if (this.n + k > this.buf.length) throw new Error(`${this.what}: truncated at byte ${this.n}`)
    }
    u8(): number { this.need(1); return this.buf[this.n++] }
    u32(): number {
        this.need(4)
        const v = this.buf[this.n] | (this.buf[this.n + 1] << 8) | (this.buf[this.n + 2] << 16) | (this.buf[this.n + 3] << 24)
        this.n += 4
        return v >>> 0
    }
    leb(): number {
        let v = 0
        let shift = 0
        for (;;) {
            const b = this.u8()
            v |= (b & 0x7f) << shift
            if ((b & 0x80) === 0) return v >>> 0
            shift += 7
            if (shift > 28) throw new Error(`${this.what}: bad varint at byte ${this.n}`)
        }
    }
    ascii(len: number): string {
        this.need(len)
        let s = ""
        for (let i = 0; i < len; i += 4096) {
            s += String.fromCharCode.apply(null, Array.from(this.buf.subarray(this.n + i, this.n + Math.min(len, i + 4096))))
        }
        this.n += len
        return s
    }
    done(): boolean { return this.n === this.buf.length }
}

function deltaKey(op: number, aux: number): number {
    if (op === TapOp.StrokeOpts) return 1000 + aux
    if (op === TapOp.TextureIdentity) return 2000 + aux
    return op
}

export function encodeGolden(header: OracleHeader, records: Uint32Array): Uint8Array {
    const w = new ByteWriter()
    const json = oracleJson(header)
    w.u32(MAGIC)
    w.u32(header.formatVersion)
    w.u32(json.length)
    w.ascii(json)
    const count = recordCount(records)
    w.u32(count)
    const prev = new Map<number, Uint32Array>()
    for (let r = 0; r < count; r++) {
        const at = r * WORDS
        const op = records[at]
        const aux = records[at + 2]
        w.u8(op)
        w.leb(records[at + 1])
        w.leb(aux)
        w.leb(records[at + 3])
        const key = deltaKey(op, aux)
        const last = prev.get(key)
        let mask = 0
        for (let f = 0; f < 8; f++) {
            if (!last || last[f] !== records[at + 4 + f]) mask |= 1 << f
        }
        w.u8(mask)
        for (let f = 0; f < 8; f++) if (mask & (1 << f)) w.u32(records[at + 4 + f])
        prev.set(key, records.slice(at + 4, at + 12))
    }
    return w.bytes()
}

export function decodeGolden(bytes: Uint8Array, what: string): { header: OracleHeader; records: Uint32Array } {
    const rd = new ByteReader(bytes, what)
    if (rd.u32() !== MAGIC) throw new Error(`${what}: not a dab-oracle golden (bad magic)`)
    const version = rd.u32()
    const header = parseOracleJson<OracleHeader>(rd.ascii(rd.u32()))
    if (header.formatVersion !== version) throw new Error(`${what}: header says format ${header.formatVersion}, file says ${version}`)
    const count = rd.u32()
    const records = new Uint32Array(count * WORDS)
    const prev = new Map<number, Uint32Array>()
    for (let r = 0; r < count; r++) {
        const at = r * WORDS
        const op = rd.u8()
        records[at] = op
        records[at + 1] = rd.leb()
        const aux = rd.leb()
        records[at + 2] = aux
        records[at + 3] = rd.leb()
        const key = deltaKey(op, aux)
        const last = prev.get(key)
        const mask = rd.u8()
        for (let f = 0; f < 8; f++) {
            records[at + 4 + f] = (mask & (1 << f)) ? rd.u32() : (last ? last[f] : 0)
        }
        prev.set(key, records.slice(at + 4, at + 12))
    }
    if (!rd.done()) throw new Error(`${what}: trailing bytes after ${count} records`)
    return { header, records }
}

// Compare

const f32 = new Float32Array(1)
const u32 = new Uint32Array(f32.buffer)
function showWord(word: number, bits: number): string {
    if (word < 4) return String(bits)
    u32[0] = bits
    return `${f32[0]} (0x${bits.toString(16).padStart(8, "0")})`
}

/** Where record `index` sits: the event it follows, its batch and its place
 *  in the batch. `events` describes Mark k's event. */
function locate(records: Uint32Array, index: number, events?: ReadonlyArray<string>): string {
    let mark = -1
    let batch = 0
    let inBatch = -1
    let dabInBatch = 0
    for (let r = 0; r < index && r * WORDS < records.length; r++) {
        const op = records[r * WORDS]
        if (op === TapOp.Mark) mark = records[r * WORDS + 2]
        else if (op === TapOp.BeginDabBatch) { batch++; inBatch = batch; dabInBatch = 0 }
        else if (op === TapOp.EndDabBatch) inBatch = -1
        else if (op === TapOp.Dab && inBatch > 0) dabInBatch++
    }
    const ev = mark < 0 ? "before the first event" : `after event #${mark}${events?.[mark] ? ` (${events[mark]})` : ""}`
    const where = inBatch > 0 ? `inside batch ${inBatch}, after ${dabInBatch} dab(s) of it` : "outside any batch"
    return `${ev}, ${where}`
}

/** First difference between two record streams, described for a person:
 *  the record, the event it follows, the batch and dab index, the field and
 *  both values. null when the streams are identical word for word. */
export function firstDivergence(golden: Uint32Array, actual: Uint32Array, events?: ReadonlyArray<string>): string | null {
    const n = Math.min(golden.length, actual.length)
    for (let i = 0; i < n; i++) {
        if (golden[i] === actual[i]) continue
        const r = Math.floor(i / WORDS)
        const word = i % WORDS
        const at = r * WORDS
        const op = golden[at]
        const field = word === 0 ? "op" : fieldName(op, golden[at + 2], word)
        const g = word === 0 ? opName(golden[at]) : showWord(word, golden[i])
        const a = word === 0 ? opName(actual[at]) : showWord(word, actual[i])
        return `record ${r} (${opName(op)} on canvas ${golden[at + 1]}), ${locate(golden, r, events)}: ` +
            `${field} golden ${g}, actual ${a}`
    }
    if (golden.length === actual.length) return null
    const r = n / WORDS
    if (golden.length > actual.length) {
        return `actual ends at record ${r} (${locate(golden, r, events)}); golden continues with ` +
            `${recordCount(golden) - r} more record(s), the next ${opName(golden[n])}`
    }
    return `golden ends at record ${r} (${locate(actual, r, events)}); actual continues with ` +
        `${recordCount(actual) - r} more record(s), the next ${opName(actual[n])}`
}

export function streamSummary(records: Uint32Array): string {
    return `${recordCount(records)} records, ${countOp(records, TapOp.Dab)} dabs, ${countOp(records, TapOp.BeginDabBatch)} batches`
}

// Golden files

export function oracleDir(tree: GoldenTree = DEFAULT_TREE): string {
    return repoPath(fixturesRel(tree))
}

function goldenPath(tree: GoldenTree, caseName: string): string {
    return `${oracleDir(tree)}/${caseName}.dabo`
}

/** The `.record` flag of a record run: the commit to stamp (its first line)
 *  and the cases whose STREAM may change under the same input, one
 *  `accept <case>` or `accept <family>/` line each. */
export interface RecordFlag {
    commit: string
    accept: string[]
}

/** The tree's `.record` flag, or null in verify mode. */
export function recordFlag(tree: GoldenTree = DEFAULT_TREE): RecordFlag | null {
    const flag = `${oracleDir(tree)}/.record`
    if (!magerie.fs?.exists(flag)) return null
    const rd = magerie.fs.readFile(flag)
    const lines = (rd.ok ? rd.value : "").split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0 && !l.startsWith("#"))
    const commit = lines[0] ?? ""
    if (!/^[0-9a-f]{7,40}$/.test(commit)) {
        throw new Error(`dab oracle: ${flag} must start with the commit you record at (git rev-parse HEAD > ${fixturesRel(tree)}/.record); it starts "${commit}"`)
    }
    const accept: string[] = []
    for (const line of lines.slice(1)) {
        const m = /^accept\s+(\S+)$/.exec(line)
        if (!m) throw new Error(`dab oracle: ${flag}: "${line}" is neither "accept <case>" nor "accept <family>/"`)
        accept.push(m[1])
    }
    return { commit, accept }
}

/** The commit to stamp, when re-recording; null in verify mode. */
export function recordCommit(tree: GoldenTree = DEFAULT_TREE): string | null {
    return recordFlag(tree)?.commit ?? null
}

/** Why a record run rewrote a golden. */
type Change = "new" | "format" | "input" | "stream"

interface HistoryEntry {
    formatVersion: number
    commit: string
    digest: string
    /** The goldens this record run rewrote, by why. */
    changed?: Partial<Record<Change, string[]>>
}

interface Manifest {
    formatVersion: number
    files: Record<string, string>
    history: HistoryEntry[]
}

function manifestPath(tree: GoldenTree): string {
    return `${oracleDir(tree)}/manifest.json`
}

function readManifest(tree: GoldenTree): Manifest | null {
    const path = manifestPath(tree)
    if (!magerie.fs!.exists(path)) return null
    const rd = magerie.fs!.readFile(path)
    if (!rd.ok) throw new Error(`dab oracle: read ${path} failed: ${rd.error.message}`)
    return JSON.parse(rd.value) as Manifest
}

function readGoldenBytes(tree: GoldenTree, caseName: string): Uint8Array | null {
    const path = goldenPath(tree, caseName)
    if (!magerie.fs!.exists(path)) return null
    const rd = magerie.fs!.readFileBuffer(path)
    if (!rd.ok) throw new Error(`dab oracle: read ${path} failed: ${rd.error.message}`)
    return new Uint8Array(rd.value)
}

function digestOf(files: Record<string, string>): string {
    const lines = Object.keys(files).sort().map(k => `${k}:${files[k]}\n`).join("")
    const bytes = new Uint8Array(lines.length)
    for (let i = 0; i < lines.length; i++) bytes[i] = lines.charCodeAt(i) & 0x7f
    return magerie.crypto!.sha256(bytes)
}

/** Per-case results of a record run, for the sentinel's summary and the
 *  manifest's history; and the accept lines that let a stream change. One of
 *  each per tree. */
type RecordLog = Array<{ name: string; change: Change | null; line: string }>
const recordLogs = new Map<GoldenTree, RecordLog>()
const acceptsUsed = new Map<GoldenTree, Set<string>>()
function recordLogOf(tree: GoldenTree): RecordLog {
    let log = recordLogs.get(tree)
    if (!log) recordLogs.set(tree, log = [])
    return log
}
function acceptUsedOf(tree: GoldenTree): Set<string> {
    let used = acceptsUsed.get(tree)
    if (!used) acceptsUsed.set(tree, used = new Set())
    return used
}

function acceptedBy(flag: RecordFlag, caseName: string): string | null {
    for (const a of flag.accept) {
        if (a === caseName || (a.endsWith("/") && caseName.startsWith(a))) return a
    }
    return null
}

function familyOf(caseName: string): string {
    const k = caseName.lastIndexOf("/")
    return k < 0 ? caseName : caseName.slice(0, k + 1)
}

function inputDifference(golden: string, live: string): string {
    let k = 0
    while (k < golden.length && golden[k] === live[k]) k++
    return `first difference at character ${k}: golden "${golden.slice(Math.max(0, k - 40), k + 40)}", ` +
        `now "${live.slice(Math.max(0, k - 40), k + 40)}"`
}

export interface GoldenCheck {
    /** The tree the case's golden lives in. Default "dab-oracle". */
    tree?: GoldenTree
    /** Never write, even in a record run: an engine held to a tree it does
     *  not own (a native port against today's goldens). */
    verifyOnly?: boolean
}

/** Compare a case's stream with its golden (verify), or write the golden
 *  (record). Throws with the first divergence, named down to the field. */
export function checkGolden(caseName: string, input: unknown, records: Uint32Array, events?: ReadonlyArray<string>, opts: GoldenCheck = {}): void {
    const tree = opts.tree ?? DEFAULT_TREE
    const rel = fixturesRel(tree)
    const flag = opts.verifyOnly ? null : recordFlag(tree)
    const bytes = readGoldenBytes(tree, caseName)
    const old = bytes ? decodeGolden(bytes, `${caseName}.dabo`) : null
    const liveInput = oracleJson(input)

    if (flag === null) {
        if (!old) {
            throw new Error(`dab oracle "${caseName}": no golden at ${goldenPath(tree, caseName)}. Record one: ` +
                `git rev-parse HEAD > ${rel}/.record, run the oracle, delete .record`)
        }
        if (old.header.formatVersion !== DAB_ORACLE_FORMAT_VERSION) {
            throw new Error(`dab oracle "${caseName}": golden is format ${old.header.formatVersion}, the oracle is ` +
                `${DAB_ORACLE_FORMAT_VERSION}; re-record (a format change rewrites every golden)`)
        }
        const goldenInput = oracleJson(old.header.input)
        if (goldenInput !== liveInput) {
            throw new Error(`dab oracle "${caseName}": the case's INPUT changed since the golden was recorded ` +
                `(${inputDifference(goldenInput, liveInput)}). Re-record it; an input change needs no version bump and no accept line`)
        }
        const diff = firstDivergence(old.records, records, events)
        if (diff !== null) {
            throw new Error(`dab oracle "${caseName}" diverged (golden ${streamSummary(old.records)}; actual ${streamSummary(records)}; ` +
                `golden recorded at ${old.header.commit}): ${diff}`)
        }
        return
    }

    // Record mode: why does the golden differ? A stream that changes under
    // the same input is the guarded event, in a format bump too.
    const oldInput = old ? oracleJson(old.header.input) : ""
    const refuse = (diff: string) => new Error(`dab oracle "${caseName}": the STREAM changed under the same input: ${diff}. ` +
        `If the change is intended, add "accept ${caseName}" (or "accept ${familyOf(caseName)}") to ${rel}/.record and re-run`)
    let change: Change | null = null
    let why = "unchanged"
    if (!old) {
        change = "new"
        why = "new"
    } else if (old.header.formatVersion > DAB_ORACLE_FORMAT_VERSION) {
        throw new Error(`dab oracle "${caseName}": golden is format ${old.header.formatVersion}, newer than the oracle's ${DAB_ORACLE_FORMAT_VERSION}`)
    } else {
        const newOps: number[] = []
        for (const [v, ops] of Object.entries(OPS_ADDED_IN)) if (Number(v) > old.header.formatVersion) newOps.push(...ops)
        const diff = firstDivergence(old.records, newOps.length ? withoutOps(records, newOps) : records, events)
        const sameInput = oldInput === liveInput
        if (diff !== null && sameInput) {
            const by = acceptedBy(flag, caseName)
            if (by === null) throw refuse(diff)
            acceptUsedOf(tree).add(by)
        }
        const stream = diff === null ? "stream unchanged" : `${sameInput ? `STREAM CHANGED (accepted by "accept ${acceptedBy(flag, caseName)}")` : "stream changed"}: ${diff}`
        if (old.header.formatVersion < DAB_ORACLE_FORMAT_VERSION) {
            change = "format"
            const without = newOps.length ? ` without the new ${newOps.map(opName).join(", ")} records` : ""
            why = `format ${old.header.formatVersion} -> ${DAB_ORACLE_FORMAT_VERSION}${sameInput ? "" : ", input changed"};${without} ${stream}`
        } else if (!sameInput) {
            change = "input"
            why = `input changed (${inputDifference(oldInput, liveInput)}); ${stream}`
        } else if (diff !== null) {
            change = "stream"
            why = stream
        }
    }
    if (change === null) {
        recordLogOf(tree).push({ name: caseName, change, line: `${caseName}: unchanged (${streamSummary(records)})` })
        return
    }
    const header: OracleHeader = { formatVersion: DAB_ORACLE_FORMAT_VERSION, case: caseName, commit: flag.commit, input }
    const out = encodeGolden(header, records)
    const path = goldenPath(tree, caseName)
    const dir = path.slice(0, path.lastIndexOf("/"))
    const mk = magerie.fs!.mkdir(dir, true)
    if (!mk.ok) throw new Error(`dab oracle: mkdir ${dir} failed: ${mk.error.message}`)
    const wr = magerie.fs!.writeFileBuffer(path, out.slice().buffer)
    if (!wr.ok) throw new Error(`dab oracle: write ${path} failed: ${wr.error.message}`)
    const was = old ? `was ${streamSummary(old.records)}; ` : ""
    recordLogOf(tree).push({ name: caseName, change, line: `${caseName}: RECORDED ${streamSummary(records)}, ${out.length} bytes (${was}${why})` })
}

/** The sentinel of one tree: every golden matches its manifest.json, the
 *  manifest matches the oracle's format version, and the goldens on disk are
 *  exactly the cases. In record mode it rewrites the manifest, prints the
 *  per-case summary and fails on purpose. */
export function checkSentinel(caseNames: ReadonlyArray<string>, tree: GoldenTree = DEFAULT_TREE): void {
    const rel = fixturesRel(tree)
    const dir = oracleDir(tree)
    const flag = recordFlag(tree)
    const files: Record<string, string> = {}
    for (const name of caseNames) {
        const bytes = readGoldenBytes(tree, name)
        if (!bytes) throw new Error(`dab oracle sentinel: case "${name}" has no golden`)
        files[`${name}.dabo`] = magerie.crypto!.sha256(bytes)
    }
    const listed = new Set(Object.keys(files))
    const strays: string[] = []
    const ls = magerie.fs!.readDir(dir, { recursive: true })
    if (!ls.ok) throw new Error(`dab oracle sentinel: cannot list ${dir}: ${ls.error.message}`)
    const base = rel + "/"
    for (const e of ls.value) {
        if (!e.isFile || !e.name.endsWith(".dabo")) continue
        const p = e.path.replace(/\\/g, "/")
        const rel = p.includes(base) ? p.slice(p.indexOf(base) + base.length) : null
        const known = rel !== null ? listed.has(rel) : [...listed].some(f => f.endsWith(`/${e.name}`) || f === e.name)
        if (!known) strays.push(rel ?? e.name)
    }
    const digest = digestOf(files)

    if (flag !== null) {
        const log = recordLogOf(tree).splice(0)
        const changed: Partial<Record<Change, string[]>> = {}
        for (const e of log) {
            if (e.change === null) continue
            const list = changed[e.change] ?? []
            list.push(e.name)
            changed[e.change] = list
        }
        const used = acceptUsedOf(tree)
        const unusedAccepts = flag.accept.filter(a => !used.has(a))
        used.clear()
        const prior = readManifest(tree)
        const history = prior?.history ?? []
        const lastDigest = history.length > 0 ? history[history.length - 1].digest : ""
        if (digest !== lastDigest) history.push({ formatVersion: DAB_ORACLE_FORMAT_VERSION, commit: flag.commit, digest, changed })
        const manifest: Manifest = { formatVersion: DAB_ORACLE_FORMAT_VERSION, files, history }
        const wr = magerie.fs!.writeFile(manifestPath(tree), JSON.stringify(manifest, null, 2) + "\n")
        if (!wr.ok) throw new Error(`dab oracle: write ${manifestPath(tree)} failed: ${wr.error.message}`)
        const counts = (Object.keys(changed) as Change[]).map(k => `${changed[k]!.length} ${k}`).join(", ") || "none"
        console.log(`[dab-oracle] ${tree}: record run at ${flag.commit}, format ${DAB_ORACLE_FORMAT_VERSION} (rewritten: ${counts}):\n  ` +
            `${log.map(e => e.line).join("\n  ")}`)
        throw new Error(`dab oracle ${tree}: RECORD RUN (${log.filter(e => e.change !== null).length} of ${caseNames.length} goldens written: ${counts}` +
            `${unusedAccepts.length ? `; accept lines that matched no changed stream: ${unusedAccepts.join(", ")}` : ""}` +
            `${strays.length ? `; stray goldens to delete: ${strays.join(", ")}` : ""}). Delete ${rel}/.record and re-run to verify`)
    }

    const manifest = readManifest(tree)
    if (!manifest) throw new Error(`dab oracle sentinel: no ${manifestPath(tree)}`)
    if (manifest.formatVersion !== DAB_ORACLE_FORMAT_VERSION) {
        throw new Error(`dab oracle sentinel: manifest is format ${manifest.formatVersion}, the oracle is ${DAB_ORACLE_FORMAT_VERSION}`)
    }
    const last = manifest.history[manifest.history.length - 1]
    if (!last || last.formatVersion !== DAB_ORACLE_FORMAT_VERSION) {
        throw new Error(`dab oracle sentinel: the manifest history does not end at format ${DAB_ORACLE_FORMAT_VERSION}`)
    }
    for (let i = 1; i < manifest.history.length; i++) {
        if (manifest.history[i].formatVersion < manifest.history[i - 1].formatVersion) {
            throw new Error(`dab oracle sentinel: the manifest history goes back from format ${manifest.history[i - 1].formatVersion} ` +
                `to ${manifest.history[i].formatVersion}`)
        }
    }
    for (const [file, sha] of Object.entries(files)) {
        if (manifest.files[file] !== sha) {
            throw new Error(`dab oracle sentinel: ${file} changed outside a record run (sha256 ${sha}, manifest ` +
                `${manifest.files[file] ?? "absent"}). Goldens change only by a record run, which rewrites the manifest`)
        }
    }
    for (const file of Object.keys(manifest.files)) {
        if (!listed.has(file)) throw new Error(`dab oracle sentinel: manifest lists ${file}, which is no longer a case`)
    }
    if (strays.length > 0) throw new Error(`dab oracle sentinel: goldens with no case: ${strays.join(", ")}`)
    if (last.digest !== digest) {
        throw new Error(`dab oracle sentinel: the goldens' digest ${digest} is not the last one the manifest recorded (${last.digest})`)
    }
}
