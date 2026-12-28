// A dev hot reload keeps the board (#1028). App::ReloadJavaScript tears the
// script down and boots the bundle again, so the board crosses over as the
// string the old script's onBeforeReload returns (a dirty board baked into an
// archive), and a clean one by its file: getInitialFilePath names the
// document open as the reload began, not the one the window launched with.
//
// The test runner cannot reload itself: _simulateReloadHandoffForTests runs
// the hook as ReloadJavaScript does and keeps its string. The whole reload,
// on the real app, is the golden path's 3c and 5a (`magerie ui reload`).

import { describe, test, expect, afterEach } from "./framework"

const doc = () => magerie.document!

describe("the reload hand-off (#1028)", () => {
    afterEach(() => {
        doc().onBeforeReload(null)
        doc().takeReloadHandoff()
    })

    test("the string the hook returns reaches the next script, once", () => {
        let calls = 0
        doc().onBeforeReload(() => { calls++; return "{\"v\":1,\"archivePath\":\"/tmp/board.mage\"}" })
        expect(doc().takeReloadHandoff()).toBe(null)
        doc()._simulateReloadHandoffForTests()
        // Liveness: the reload ran the hook.
        expect(calls).toBe(1)
        expect(doc().takeReloadHandoff()).toBe("{\"v\":1,\"archivePath\":\"/tmp/board.mage\"}")
        expect(doc().takeReloadHandoff()).toBe(null)
    })

    test("no hook, or one that returns no string, hands over nothing", () => {
        doc()._simulateReloadHandoffForTests()
        expect(doc().takeReloadHandoff()).toBe(null)
        let calls = 0
        doc().onBeforeReload(() => { calls++; return null })
        doc()._simulateReloadHandoffForTests()
        expect(calls).toBe(1)
        expect(doc().takeReloadHandoff()).toBe(null)
        // A cleared hook is not called.
        doc().onBeforeReload(null)
        doc()._simulateReloadHandoffForTests()
        expect(calls).toBe(1)
    })
})

describe("getInitialFilePath names the document open now (#1028)", () => {
    const launched = magerie.document?.getInitialFilePath() ?? null
    afterEach(() => doc().setFilePath(launched ?? ""))

    test("after a File > Open or a Save As, a reload reopens that file, not the launch file", () => {
        const opened = magerie.fs.join(magerie.fs.tempDir, `reload-reopens-${Date.now()}.mage`)
        expect(opened === launched).toBe(false)
        doc().setFilePath(opened)
        expect(doc().getInitialFilePath()).toBe(opened)
    })

    test("after File > New, the untitled board names no file", () => {
        doc().setFilePath(magerie.fs.join(magerie.fs.tempDir, `reload-before-new-${Date.now()}.mage`))
        // Liveness: a file was named first.
        expect(doc().getInitialFilePath() !== null).toBe(true)
        doc().setFilePath("")
        expect(doc().getInitialFilePath()).toBe(null)
    })
})
