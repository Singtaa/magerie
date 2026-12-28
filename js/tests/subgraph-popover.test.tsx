// Renaming a subgraph from its breadcrumb (#922 M11), in the production App:
// the last crumb opens SubgraphPopover, Enter renames the wrapper node in the
// parent level, Escape closes without renaming. Before this no test mounted
// the popover; main-board-popover.test.tsx covers the root-level twin.

import { describe, test, expect, expectElement, auditLayout, click, doubleClick, pressKey, getText, elementExists, settle, primaryModifier } from "./framework"
import { mountProductionApp, addNoiseNode } from "./test-helpers"

const selectedNodes = (): string[] => JSON.parse(getText("debug-selected-nodes") || "[]")

/** A Noise node wrapped with Cmd+G and entered by a double-click; the wrapper's id and label. */
async function enterNewSubgraph(): Promise<{ wrapperId: string; label: string }> {
    mountProductionApp()
    await settle("the board", () => elementExists("node-graph"))
    const noiseId = await addNoiseNode()
    magerie.setFocusByTestId("node-graph")
    pressKey("g", "KeyG", primaryModifier())
    await settle("the wrapper selected", () => selectedNodes().length === 1 && selectedNodes()[0] !== noiseId)
    const wrapperId = selectedNodes()[0]
    await settle("the wrapper on the board", () => elementExists(`node-title-${wrapperId}`))
    const label = getText(`node-title-${wrapperId}`)
    expect(doubleClick(`node-${wrapperId}`)).toBe(true)
    await settle("the subgraph breadcrumb", () => elementExists("titlebar-breadcrumb-1"))
    return { wrapperId, label }
}

async function openPopover(): Promise<void> {
    expect(elementExists("subgraph-popover")).toBe(false)
    expect(click("titlebar-breadcrumb-1")).toBe(true)
    await settle("the subgraph popover", () => elementExists("subgraph-name-input"))
    // What a person types into: the popover hands focus to its input.
    await settle("the name input focused", () => magerie.getFocusedTestId() === "subgraph-name-input",
        { diagnose: () => `focused: ${magerie.getFocusedTestId() ?? "nothing"}` })
}

/** Replaces the focused name input's text, as a person retypes it. */
function retype(text: string): void {
    magerie.flushLayout()
    magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
    magerie.injectKey("Backspace", "Backspace")
    magerie.injectType(text)
    magerie.flushLayout()
}

describe("the subgraph breadcrumb renames the subgraph (#922 M11)", () => {
    test("the last crumb opens the popover on the subgraph's name, laid out inside the App", async () => {
        const { label } = await enterNewSubgraph()
        await openPopover()
        expectElement("subgraph-popover").toBeVisible()
        expectElement("subgraph-name-input").toBeVisible()
        expectElement("subgraph-name-input").toBeInsideOf("subgraph-popover")
        expectElement("subgraph-popover").toBeInsideOf("app-root")
        expect(getText("subgraph-name-input")).toBe(label)
        expect(auditLayout("subgraph-popover").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Enter renames the wrapper, and the parent level keeps the name after exit", async () => {
        const { wrapperId, label } = await enterNewSubgraph()
        expect(label).not.toBe("Lights")
        await openPopover()
        retype("Lights")
        pressKey("Enter", "Enter")
        await settle("the popover closed", () => !elementExists("subgraph-popover"))

        // The crumb's frame label fed the popover: a reopen shows the new name.
        await openPopover()
        expect(getText("subgraph-name-input")).toBe("Lights")
        pressKey("Escape", "Escape")
        await settle("the popover closed", () => !elementExists("subgraph-popover"))

        expect(click("titlebar-breadcrumb-0")).toBe(true)
        await settle("the parent level", () => !elementExists("titlebar-breadcrumb-1") && elementExists(`node-title-${wrapperId}`))
        expect(getText(`node-title-${wrapperId}`)).toBe("Lights")
    })

    test("Escape closes the popover without renaming", async () => {
        const { wrapperId, label } = await enterNewSubgraph()
        await openPopover()
        retype("Discarded")
        // Liveness: the input took the typing, so the Escape is what drops it.
        expect(getText("subgraph-name-input")).toBe("Discarded")
        pressKey("Escape", "Escape")
        await settle("the popover closed", () => !elementExists("subgraph-popover"))

        await openPopover()
        expect(getText("subgraph-name-input")).toBe(label)
        pressKey("Escape", "Escape")
        await settle("the popover closed", () => !elementExists("subgraph-popover"))

        expect(click("titlebar-breadcrumb-0")).toBe(true)
        await settle("the parent level", () => !elementExists("titlebar-breadcrumb-1") && elementExists(`node-title-${wrapperId}`))
        expect(getText(`node-title-${wrapperId}`)).toBe(label)
    })
})
