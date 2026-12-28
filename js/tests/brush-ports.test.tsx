// Brush Node Ports Tests
// Verifies brush node ports and execute behavior

import { describe, test, expect } from "./framework"
import { brushNode } from "../src/nodes/io/brush"
import { createMockContext } from "./test-helpers"

describe("brush node execute", () => {
    test("has shape + grain inputs and no output ports", () => {
        expect(brushNode.ports.inputs.length).toBe(2)
        expect(brushNode.ports.inputs[0].type).toBe("image")
        expect(brushNode.ports.inputs[1].type).toBe("image")
        expect(brushNode.ports.outputs.length).toBe(0)
    })

    test("returns empty array (no output ports)", async () => {
        const params = brushNode.getDefaultParams()
        const ctx = createMockContext()
        const result = await brushNode.execute(params, ctx)
        expect(result.length).toBe(0)
    })
})
