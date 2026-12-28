// Text tool (#408) Phase 2: the tool pill slot + command + icon wiring.
// Verifies the "text" tool is registered in the pill model, maps to its
// command, and its icon exists in the UI icon bundle. Command-key + setter
// coverage rides the shared roster in tool-hotkeys.test.tsx.

import { describe, test, expect } from "./framework"
import { TOOL_DEFS, TOOL_COMMANDS, TOOL_SLOTS } from "../src/panels/toolSlots"
import { CMD } from "../src/commands"
import { registerUiIcons, hasIcon } from "magerie-react"

describe("Text tool - pill slot + icon", () => {
    test("TOOL_DEFS has a text entry with a label and icon", () => {
        expect(TOOL_DEFS.text).toBeDefined()
        expect(TOOL_DEFS.text.id).toBe("text")
        expect(TOOL_DEFS.text.label).toBe("Text")
        expect(TOOL_DEFS.text.icon).toBe("ui-text")
    })

    test("TOOL_COMMANDS maps text to its command", () => {
        expect(TOOL_COMMANDS.text).toBe(CMD.TOOL_TEXT)
    })

    test("TOOL_SLOTS includes a standalone text slot", () => {
        const found = TOOL_SLOTS.some(s => s.kind === "tool" && s.tool === "text")
        expect(found).toBe(true)
    })

    test("the ui-text icon is registered", () => {
        registerUiIcons()
        expect(hasIcon("ui-text")).toBe(true)
    })
})
