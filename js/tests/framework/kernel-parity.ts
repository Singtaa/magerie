// Cross-platform pixel-diff harness for IRenderer kernels (#226).
//
// Two modes, gated by a sentinel file at <fixtures>/.record:
//
//   - Verify (default): read the committed baseline .bin file, byte-diff
//     against the current kernel output. Within tolerance (±N per channel)
//     passes; outside fails with a precise pixel location. A missing
//     baseline fails, unless the name is listed in pending-mac.json (a
//     Windows-added fixture waiting for its Mac recording; see the
//     fixtures README), which skips with a log line (#822 item 11).
//
//   - Record (sentinel exists): write the current kernel output as the
//     new baseline. To enable: `touch js/tests/fixtures/kernel-parity/.record`.
//     A record run never passes: the runner fails every test that recorded,
//     naming the baselines it wrote (#974), as the dab oracle's record runs
//     do. After recording, remove the sentinel and run again to check them;
//     a full ./test.sh refuses to start while it exists.
//
// Baselines should be recorded on Mac (the algorithmic reference). The
// ±1 tolerance absorbs Mac/Windows float-rounding differences in low-bit
// positions. If both platforms drift in opposite directions and the
// total spread exceeds tolerance, the harness flags it -- which is the
// intended behavior, since one of them is wrong.
//
// Files are read/written via `magerie.fs.{readFileBuffer,writeFileBuffer}`.

import { repoPath } from "./repoPath"

const FIXTURES_REL = "js/tests/fixtures/kernel-parity"

let fixturesDirOverride: string | null = null

function fixturesDir(): string {
    return fixturesDirOverride ?? repoPath(FIXTURES_REL)
}

/** Test seam: record and read under `dir` (null: the committed fixtures). */
export function _setKernelParityFixturesDirForTests(dir: string | null): void {
    fixturesDirOverride = dir
}

// The baselines written since the runner last asked.
const recordedSinceCheck: string[] = []

/** The runner asks at the end of every test: an error naming the baselines
 *  that test recorded, or null. */
export function kernelParityRecordedAtTestEnd(): string | null {
    if (recordedSinceCheck.length === 0) return null
    const names = recordedSinceCheck.splice(0)
    return `kernel-parity RECORDED ${names.length} baseline(s) instead of checking: ${names.join(", ")}. ` +
        `${sentinelPath()} is present: remove it and run again to check them, and git status for baselines you did not mean to rewrite.`
}

function sentinelPath(): string {
    return `${fixturesDir()}/.record`
}

function baselinePath(name: string): string {
    return `${fixturesDir()}/${name}.bin`
}

function isRecordMode(): boolean {
    return magerie.fs?.exists(sentinelPath()) ?? false
}

// Names waiting for their Mac recording; the static check
// (scripts/check-kernel-parity.mjs) keeps the list from going stale.
function isPendingMac(name: string): boolean {
    const rd = magerie.fs!.readFile(`${fixturesDir()}/pending-mac.json`)
    if (!rd.ok) return false
    const list: unknown = JSON.parse(rd.value)
    return Array.isArray(list) && list.includes(name)
}

export interface ParityOptions {
    /** Per-channel byte tolerance. Default 1 (absorbs float→uint8 rounding). */
    tolerance?: number
    /** Max number of bytes allowed to exceed tolerance. Default 0 (strict). */
    maxFailingBytes?: number
}

/**
 * Compare a kernel's output texture to the committed baseline `name`.
 *
 * - Record mode: writes baseline file, returns; the runner then fails the
 *   test, naming it (#974).
 * - Verify mode + baseline exists: byte-diff, throws on drift.
 * - Verify mode + no baseline: throws, unless the name is in pending-mac.json.
 *
 * `name` is a path under `fixtures/kernel-parity/`. Use `/` as a
 * directory separator -- the harness creates intermediate dirs.
 * Example: `assertKernelOutput(outId, "blur/opaque-uniform")`.
 */
export function assertKernelOutput(
    textureId: string,
    name: string,
    options: ParityOptions = {}
): void {
    const tolerance = options.tolerance ?? 1
    const maxFail = options.maxFailingBytes ?? 0

    const rb = magerie.gpu?.readbackTexture?.(textureId)
    if (!rb) throw new Error(`kernel-parity ${name}: readback failed`)
    // Copy to a fresh Uint8Array so callers can release the texture
    // immediately and we still own the bytes.
    const actual = new Uint8Array(rb.data)

    const path = baselinePath(name)

    if (isRecordMode()) {
        // Ensure the (possibly nested) directory exists.
        const lastSlash = path.lastIndexOf("/")
        if (lastSlash >= 0) {
            const dir = path.slice(0, lastSlash)
            const mk = magerie.fs!.mkdir(dir, true)
            if (!mk.ok) throw new Error(`kernel-parity ${name}: mkdir ${dir} failed: ${mk.error.message}`)
        }
        // Write the new baseline. Slice gives us a tight ArrayBuffer.
        const buf = actual.slice().buffer
        const wr = magerie.fs!.writeFileBuffer(path, buf)
        if (!wr.ok) throw new Error(`kernel-parity ${name}: write ${path} failed: ${wr.error.message}`)
        console.log(`[kernel-parity] recorded ${name} (${actual.length} bytes, ${rb.width}x${rb.height})`)
        recordedSinceCheck.push(name)
        return
    }

    // Verify mode.
    if (!magerie.fs!.exists(path)) {
        if (isPendingMac(name)) {
            console.log(`[kernel-parity] SKIP ${name}: pending its Mac recording (pending-mac.json).`)
            return
        }
        throw new Error(`kernel-parity ${name}: no baseline at ${path}. Touch ${sentinelPath()} on the Mac to record, or list the name in pending-mac.json on Windows.`)
    }

    const rd = magerie.fs!.readFileBuffer(path)
    if (!rd.ok) throw new Error(`kernel-parity ${name}: read ${path} failed: ${rd.error.message}`)
    const expected = new Uint8Array(rd.value)

    if (expected.length !== actual.length) {
        throw new Error(
            `kernel-parity ${name}: size mismatch -- baseline ${expected.length} bytes, ` +
            `actual ${actual.length} bytes (${rb.width}x${rb.height}). ` +
            `Touch ${sentinelPath()} to re-record if the kernel output shape legitimately changed.`
        )
    }

    let failing = 0
    let firstFail = -1
    let firstFailDiff = 0
    for (let i = 0; i < actual.length; ++i) {
        const diff = Math.abs(actual[i] - expected[i])
        if (diff > tolerance) {
            if (firstFail < 0) {
                firstFail = i
                firstFailDiff = diff
            }
            failing++
        }
    }

    if (failing > maxFail) {
        const w = rb.width
        const px = firstFail >>> 2
        const x = px % w
        const y = (px / w) | 0
        const ch = "RGBA"[firstFail & 3]
        throw new Error(
            `kernel-parity drift in ${name}: ${failing} byte(s) exceed tolerance ±${tolerance} ` +
            `(maxFailingBytes=${maxFail}). First diverge at pixel (${x}, ${y}) channel ${ch}: ` +
            `baseline=${expected[firstFail]} actual=${actual[firstFail]} (diff=${firstFailDiff}). ` +
            `If the new output is correct, touch ${sentinelPath()} and re-run to re-record.`
        )
    }
}

export interface FloatParityOptions {
    /** Absolute tolerance per channel value. Default 2^-10, a quarter of an
     *  8-bit step: the float twin of the ±1 byte tolerance, tight enough
     *  that a 32-bit float output cannot drift by a whole 8-bit level. */
    tolerance?: number
}

/**
 * assertKernelOutput for a float texture (a generator's Bit Depth 32,
 * docs/design/height-precision.md): reads it with readbackTextureFloat and
 * keeps the baseline as raw float32 values, RGBA per texel. Same record /
 * verify / pending-mac rules.
 */
export function assertKernelOutputFloat(
    textureId: string,
    name: string,
    options: FloatParityOptions = {}
): void {
    const tolerance = options.tolerance ?? 1 / 1024
    const rb = magerie.gpu?.readbackTextureFloat?.(textureId)
    if (!rb) throw new Error(`kernel-parity ${name}: float readback failed`)
    const actual = new Float32Array(rb.data)
    const path = baselinePath(name)

    if (isRecordMode()) {
        const lastSlash = path.lastIndexOf("/")
        if (lastSlash >= 0) {
            const dir = path.slice(0, lastSlash)
            const mk = magerie.fs!.mkdir(dir, true)
            if (!mk.ok) throw new Error(`kernel-parity ${name}: mkdir ${dir} failed: ${mk.error.message}`)
        }
        const wr = magerie.fs!.writeFileBuffer(path, actual.slice().buffer)
        if (!wr.ok) throw new Error(`kernel-parity ${name}: write ${path} failed: ${wr.error.message}`)
        console.log(`[kernel-parity] recorded ${name} (${actual.length} floats, ${rb.width}x${rb.height})`)
        recordedSinceCheck.push(name)
        return
    }

    if (!magerie.fs!.exists(path)) {
        if (isPendingMac(name)) {
            console.log(`[kernel-parity] SKIP ${name}: pending its Mac recording (pending-mac.json).`)
            return
        }
        throw new Error(`kernel-parity ${name}: no baseline at ${path}. Touch ${sentinelPath()} on the Mac to record, or list the name in pending-mac.json on Windows.`)
    }
    const rd = magerie.fs!.readFileBuffer(path)
    if (!rd.ok) throw new Error(`kernel-parity ${name}: read ${path} failed: ${rd.error.message}`)
    const expected = new Float32Array(rd.value)
    if (expected.length !== actual.length) {
        throw new Error(`kernel-parity ${name}: size mismatch -- baseline ${expected.length} floats, actual ${actual.length} (${rb.width}x${rb.height}).`)
    }
    let failing = 0
    let first = -1
    let worst = 0
    for (let i = 0; i < actual.length; ++i) {
        const diff = Math.abs(actual[i] - expected[i])
        if (!(diff <= tolerance)) {
            if (first < 0) first = i
            failing++
        }
        if (diff > worst) worst = diff
    }
    if (failing > 0) {
        const px = first >>> 2
        throw new Error(
            `kernel-parity drift in ${name}: ${failing} value(s) exceed ±${tolerance} (worst ${worst}). ` +
            `First at pixel (${px % rb.width}, ${(px / rb.width) | 0}) channel ${"RGBA"[first & 3]}: ` +
            `baseline=${expected[first]} actual=${actual[first]}.`
        )
    }
}
