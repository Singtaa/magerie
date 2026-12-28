// A handler may change its own element's handlers, or unmount it, while it
// runs (#1182, the follow-up to #1176).
//
// Element calls each stored handler through its slot (_onClick,
// _onPointerDown, _onKeyDown, _onScroll, _onMagnify, the hover pair). An input
// dispatch batches its renders to its end (#784), but a handler that calls
// flushSync commits inside its own call, and that commit's setOn* replaces or
// clears the slot that is running. The binding lambda's captures are then
// freed under it. Each case below runs one handler kind in one shape: the
// handler drops its own prop, replaces itself with a fresh closure, or
// unmounts its element, all under flushSync. A freed capture shows as a crash
// or an AddressSanitizer report, not as a failed expect.

import React, { useState } from "react"
import { View, flushSync } from "magerie-react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, click, rightClick, hover, scroll, pressKey } from "./framework"

type Kind = "click" | "pointerDown" | "key" | "scroll" | "magnify" | "enter" | "leave"
type Shape = "drop" | "replace" | "unmount"

const PROP: Record<Kind, string> = {
    click: "onPress",
    pointerDown: "onPointerDown",
    key: "onKeyDown",
    scroll: "onScroll",
    magnify: "onMagnify",
    enter: "onPointerEnter",
    leave: "onPointerLeave",
}

let calls = 0
let ranToEnd = 0

function Subject({ kind, shape }: { kind: Kind; shape: Shape }) {
    const [armed, setArmed] = useState(true)
    // A fresh closure every render: under "replace" the commit installs a new
    // one while this one runs.
    const handler = (): boolean => {
        calls++
        flushSync(() => setArmed(false))
        ranToEnd++
        return true
    }
    const mounted = shape !== "unmount" || armed
    const hasProp = shape !== "drop" || armed
    const props = hasProp ? { [PROP[kind]]: handler } : {}
    return (
        <View testID="hs-root" style={{ width: 400, height: 400 }}>
            {mounted && <View testID="hs-subject" focusable={true} style={{ width: 100, height: 100 }} {...props} />}
            <View testID="hs-elsewhere" style={{ width: 50, height: 50 }} />
        </View>
    )
}

function fire(kind: Kind): void {
    switch (kind) {
        case "click":
        case "pointerDown":
            click("hs-subject")
            break
        case "key":
            magerie.setFocusByTestId("hs-subject")
            pressKey("x", "KeyX")
            break
        case "scroll":
            scroll("hs-subject", 0, -10)
            break
        case "magnify":
            magerie.injectMagnifyOnElement("hs-subject", 0.1)
            flushAll()
            break
        case "enter":
            hover("hs-elsewhere", { allowMiss: true })
            hover("hs-subject")
            break
        case "leave":
            hover("hs-subject")
            hover("hs-elsewhere", { allowMiss: true })
            break
    }
}

const KINDS: Kind[] = ["click", "pointerDown", "key", "scroll", "magnify", "enter", "leave"]

describe("a handler that changes its own slot under flushSync (#1182)", () => {
    for (const kind of KINDS) {
        test(`${kind}: drops its own handler, runs to the end, and is not called again`, () => {
            calls = 0
            ranToEnd = 0
            mountTestHarness(<Subject kind={kind} shape="drop" />)
            fire(kind)
            advanceFrames(1)
            expect(calls).toBe(1)
            expect(ranToEnd).toBe(1)
            fire(kind)
            advanceFrames(1)
            expect(calls).toBe(1)
        })

        test(`${kind}: replaced by a fresh closure, runs to the end, and the new one answers`, () => {
            calls = 0
            ranToEnd = 0
            mountTestHarness(<Subject kind={kind} shape="replace" />)
            fire(kind)
            advanceFrames(1)
            expect(calls).toBe(1)
            expect(ranToEnd).toBe(1)
            fire(kind)
            advanceFrames(1)
            expect(calls).toBe(2)
        })

        test(`${kind}: unmounts its own element, runs to the end, the element is gone`, () => {
            calls = 0
            ranToEnd = 0
            mountTestHarness(<Subject kind={kind} shape="unmount" />)
            fire(kind)
            advanceFrames(2)
            expect(calls).toBe(1)
            expect(ranToEnd).toBe(1)
            expect(elementExists("hs-subject")).toBe(false)
            expect(elementExists("hs-elsewhere")).toBe(true)
        })
    }
})

// The handlers the element subclasses store themselves: a text input's change,
// focus and blur, a terminal's and a spreadsheet's focus and blur, and a mesh
// view's action. Each is called from its own slot, outside Element.cpp.
type OwnKind = "inputChange" | "inputFocus" | "inputBlur" | "terminalFocus" | "terminalBlur" | "sheetFocus" | "sheetBlur" | "meshAction"

const OWN: Record<OwnKind, { tag: string; prop: string }> = {
    inputChange: { tag: "magerie-text-input", prop: "onChange" },
    inputFocus: { tag: "magerie-text-input", prop: "onFocus" },
    inputBlur: { tag: "magerie-text-input", prop: "onBlur" },
    terminalFocus: { tag: "magerie-terminal", prop: "onFocus" },
    terminalBlur: { tag: "magerie-terminal", prop: "onBlur" },
    sheetFocus: { tag: "magerie-spreadsheet", prop: "onFocus" },
    sheetBlur: { tag: "magerie-spreadsheet", prop: "onBlur" },
    meshAction: { tag: "magerie-mesh-view", prop: "onAction" },
}

function OwnSubject({ kind, shape }: { kind: OwnKind; shape: Shape }) {
    const [armed, setArmed] = useState(true)
    const handler = (): void => {
        calls++
        flushSync(() => setArmed(false))
        ranToEnd++
    }
    const mounted = shape !== "unmount" || armed
    const hasProp = shape !== "drop" || armed
    const props = hasProp ? { [OWN[kind].prop]: handler } : {}
    return (
        <View testID="hs-root" style={{ width: 400, height: 400 }}>
            {mounted && React.createElement(OWN[kind].tag, { testID: "hs-subject", focusable: true, style: { width: 200, height: 100 }, ...props })}
            <View testID="hs-elsewhere" focusable={true} style={{ width: 50, height: 50 }} />
        </View>
    )
}

function fireOwn(kind: OwnKind): void {
    switch (kind) {
        case "inputChange":
            magerie.setFocusByTestId("hs-subject")
            magerie.injectType("a")
            break
        case "inputFocus":
        case "terminalFocus":
        case "sheetFocus":
            magerie.setFocusByTestId("hs-elsewhere")
            magerie.setFocusByTestId("hs-subject")
            break
        case "inputBlur":
        case "terminalBlur":
        case "sheetBlur":
            magerie.setFocusByTestId("hs-subject")
            magerie.setFocusByTestId("hs-elsewhere")
            break
        case "meshAction":
            // A right click with no fly: the context menu action.
            rightClick("hs-subject")
            break
    }
    flushAll()
}

const OWN_KINDS = Object.keys(OWN) as OwnKind[]

describe("a subclass handler that changes its own slot under flushSync (#1182)", () => {
    for (const kind of OWN_KINDS) {
        test(`${kind}: drops its own handler, runs to the end, and is not called again`, () => {
            calls = 0
            ranToEnd = 0
            mountTestHarness(<OwnSubject kind={kind} shape="drop" />)
            fireOwn(kind)
            advanceFrames(1)
            expect(calls).toBe(1)
            expect(ranToEnd).toBe(1)
            fireOwn(kind)
            advanceFrames(1)
            expect(calls).toBe(1)
        })

        test(`${kind}: replaced by a fresh closure, runs to the end, and the new one answers`, () => {
            calls = 0
            ranToEnd = 0
            mountTestHarness(<OwnSubject kind={kind} shape="replace" />)
            fireOwn(kind)
            advanceFrames(1)
            expect(calls).toBe(1)
            expect(ranToEnd).toBe(1)
            fireOwn(kind)
            advanceFrames(1)
            expect(calls).toBe(2)
        })

        test(`${kind}: unmounts its own element, runs to the end, the element is gone`, () => {
            calls = 0
            ranToEnd = 0
            mountTestHarness(<OwnSubject kind={kind} shape="unmount" />)
            fireOwn(kind)
            advanceFrames(2)
            expect(calls).toBe(1)
            expect(ranToEnd).toBe(1)
            expect(elementExists("hs-subject")).toBe(false)
            expect(elementExists("hs-elsewhere")).toBe(true)
        })
    }
})
