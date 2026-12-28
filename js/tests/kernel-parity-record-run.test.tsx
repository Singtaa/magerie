// A kernel-parity record run (the .record marker present) rewrote baselines
// and passed, and nothing in the output said so: a marker left behind turned
// `--repeat 3` into three green re-records that also rewrote 11 unrelated
// baselines (#974). The runner now fails every test that recorded, naming
// the baselines it wrote.

import { describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { assertKernelOutput, kernelParityRecordedAtTestEnd, _setKernelParityFixturesDirForTests } from "./framework/kernel-parity"

// CWD-relative: test.sh runs the binary in build/.
const DIR = "_kernel-parity-record-test"

describeIf(isGPUAvailable(), "kernel-parity: a record run names what it wrote (#974)", () => {
    test("the baselines a test recorded are reported at its end, once", () => {
        const fs = magerie.fs!
        const gpu = createGPUContext()!
        fs.deleteRecursive(DIR)
        expect(fs.mkdir(DIR, true).ok).toBe(true)
        _setKernelParityFixturesDirForTests(DIR)
        const tex = gpu.createTextureFromRGBA(new Uint8Array(4 * 4 * 4).fill(200), 4, 4)
        try {
            expect(fs.writeFile(`${DIR}/.record`, "").ok).toBe(true)
            assertKernelOutput(tex, "record-test/a")
            assertKernelOutput(tex, "record-test/b")
            // Liveness: the run did record.
            expect(fs.exists(`${DIR}/record-test/a.bin`) && fs.exists(`${DIR}/record-test/b.bin`)).toBe(true)
            const report = kernelParityRecordedAtTestEnd() ?? ""
            expect(report.includes("record-test/a") && report.includes("record-test/b")).toBe(true)
            // Drained: the runner's own end check finds nothing left.
            expect(kernelParityRecordedAtTestEnd()).toBe(null)
        } finally {
            gpu.releaseTexture(tex)
            _setKernelParityFixturesDirForTests(null)
            fs.deleteRecursive(DIR)
        }
    })
})
