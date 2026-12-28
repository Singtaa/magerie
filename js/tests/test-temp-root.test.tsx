// #985: test.sh picks the temp root, not the launching session. The MCP path
// jail refuses a hidden path component, so a TMPDIR under a dot folder (an
// agent host's ~/.claude/...) failed MCP tests on some machines only.

import { describe, test, expect } from "./framework"

describe("test temp root (#985)", () => {
    test("magerie.fs.tempDir has no hidden path component", () => {
        const hidden = magerie.fs.tempDir.split(/[\\/]/).filter(p => p.startsWith(".") && p !== "." && p !== "..")
        expect(hidden).toEqual([])
    })
})
