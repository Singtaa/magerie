// AI Agent Exploration Framework — scratch pad
//
// Usage:
//   ./test.sh --explore
//
// This file is your exploration workspace. Write a test,
// run ./test.sh --explore, read the output, iterate.
//
// Available tools:
//   describeUI()            — hierarchical tree of all testID elements
//   describeUI("panel")     — subtree rooted at a specific element
//   describeElement("id")   — deep inspection of one element
//   act("label", fn)        — interact and see what changed
//   screenshot("label")     — save screenshot, print path for AI to read
//   listInteractive()       — find clickable/interactive elements
//
// Available interactions (from framework):
//   click(id), doubleClick(id), rightClick(id)
//   drag(id, dx, dy), hover(id), scroll(id, dx, dy)
//   type(id, text), clearInput(id), pressKey(key, code, modifiers?)

import { describe, test, expect } from "./framework"
import { mountTestHarness } from "./framework"
import { describeUI, describeElement, act, screenshot, listInteractive } from "./framework/explore"
import { click, drag, type, hover, scroll, pressKey, doubleClick, rightClick } from "./framework"

describe("explore", () => {
    // Example: Describe a component
    //
    // test("describe my component", () => {
    //     mountTestHarness(<MyComponent />)
    //     describeUI()
    //     listInteractive()
    // })

    // Example: Interact and observe
    //
    // test("click around", () => {
    //     mountTestHarness(<MyComponent />)
    //     describeUI()
    //     act("click button", () => click("my-btn"))
    //     describeUI()
    //     screenshot("after-click")
    // })

    // Example: Deep inspect
    //
    // test("inspect element", () => {
    //     mountTestHarness(<MyComponent />)
    //     describeElement("toolbar")
    // })

    // Your exploration code below

    test("explore tooling is loaded", () => {
        // Sanity check that the explore primitives are wired up. Replace
        // with your exploration code; this test only exists so the suite
        // is never empty.
        expect(typeof describeUI).toBe("function")
        expect(typeof describeElement).toBe("function")
        expect(typeof act).toBe("function")
        expect(typeof screenshot).toBe("function")
        expect(typeof listInteractive).toBe("function")
    })
})
