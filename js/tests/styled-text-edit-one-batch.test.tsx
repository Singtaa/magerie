// StyledTextEdit's edit model inside one input batch (#807). Native runs each
// input dispatch as one React batch (#784), so nothing renders between two
// edits in it: the model's refs must move where its state is set, or the
// second edit builds on the first's stale lines and caret. One native key
// event reaches the model once today; these pins run two edits in one batch
// directly, as a multi-character key or an edit plus undo would.

import React, { useState } from "react"
import { Text } from "magerie-react"
import { describe, test, expect, mountTestHarness, getText, flushAll } from "./framework"
import { batchedUpdates } from "../src/reconciler"
import { useTextEditModel } from "../src/components/styled-text-edit/useTextEditModel"
import type { TextEditModel } from "../src/components/styled-text-edit/useTextEditModel"
import type { KeyboardEvent } from "../src/styles"

let model: TextEditModel | null = null

function ModelHost() {
    const [value, setValue] = useState("")
    model = useTextEditModel({
        value,
        gutterWidth: 0,
        defaultLineHeight: 16,
        onAction: (a) => { if (a.type === "change") setValue(a.text) },
    })
    return <Text testID="one-batch-value">{`[${value}]`}</Text>
}

function key(k: string, code: string): KeyboardEvent {
    return { key: k, code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false } as unknown as KeyboardEvent
}

function mount(): void {
    model = null
    mountTestHarness(<ModelHost />)
    flushAll()
}

/** Each call in `keys` is one handleKeyDown; all of them in one batch. */
function oneBatch(...keys: KeyboardEvent[]): void {
    batchedUpdates(() => { for (const k of keys) model!.handleKeyDown(k) })
    flushAll()
}

describe("StyledTextEdit: two edits in one input batch (#807)", () => {
    test("two characters typed in one batch both land, in order", () => {
        mount()
        // Liveness: one key alone reaches the value.
        oneBatch(key("a", "KeyA"))
        expect(getText("one-batch-value")).toBe("[a]")
        oneBatch(key("b", "KeyB"), key("c", "KeyC"))
        expect(getText("one-batch-value")).toBe("[abc]")
    })

    test("a character and a Backspace in one batch cancel out", () => {
        mount()
        oneBatch(key("a", "KeyA"))
        expect(getText("one-batch-value")).toBe("[a]")
        oneBatch(key("b", "KeyB"), key("Backspace", "Backspace"))
        expect(getText("one-batch-value")).toBe("[a]")
    })

    test("Enter then a character in one batch types on the new line", () => {
        mount()
        oneBatch(key("a", "KeyA"))
        oneBatch(key("Enter", "Enter"), key("b", "KeyB"))
        expect(getText("one-batch-value")).toBe("[a\nb]")
    })
})
