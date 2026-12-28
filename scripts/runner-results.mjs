// runner-results.mjs: the runner's results blocks in a run's output (#1282).
//
// The runner (js/tests/framework/runner.ts) prints each process's results as
// one JSON line between __TEST_RESULTS_JSON__ and __END_TEST_RESULTS_JSON__;
// a sharded or repeated run's output holds one block per process. A test log
// carries stdout and stderr together, so a native stderr line can land between
// the marker and its JSON (18 Nov: a "[FRAME-STALL]" line dropped a whole
// shard, its 3 failed tests included). A block's JSON is therefore the first
// line in it that starts with "{". A block whose JSON never finished (a
// process that died writing it) is lost alone; the blocks after it still count.
//
// The one reader for run-verdict.mjs, skip-reasons.mjs, slow-tests.mjs,
// swept-textures.mjs and test-writes.mjs; check-runner-results.mjs holds each
// of them to it.

const START = "__TEST_RESULTS_JSON__"
const END = "__END_TEST_RESULTS_JSON__"

/** Every whole results block in runner output, parsed, in output order. */
export function runnerResults(text) {
    const lines = String(text ?? "").split(/\r?\n/)
    const blocks = []
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim() !== START) continue
        for (let j = i + 1; j < lines.length; j++) {
            const line = lines[j].trim()
            if (line === END || line === START) break
            if (!line.startsWith("{")) continue
            try { blocks.push(JSON.parse(line)) } catch { /* cut off: only this block's counts are lost */ }
            break
        }
    }
    return blocks
}
