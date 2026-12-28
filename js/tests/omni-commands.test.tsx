// The Omni menu finds app commands: a typed search lists the commands its
// words name (label, keywords, category) beside the nodes, with the key
// that runs each; Enter or a click runs it as its menu item would, and one
// that cannot run now is greyed as the menus grey it (the UI stays hidden, but
// searching finds anything).

import React from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    mountTestHarness,
    elementExists,
    pressKey,
    type,
    click,
    flushAll,
    getText,
    getRect,
    getElement,
    moveTo,
    auditLayout,
    primaryModifier,
} from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"
import { CommandRegistry, findableCommands, registerAppCommands } from "../src/commands"
import type { AppCommandContext, CommandRegistration } from "../src/commands"
import type { Graph } from "../src/node-graph/types"
import { scoreWordsEntry } from "../src/node-graph/omniSearch"

const graph = (): Graph => ({
    nodes: [
        {
            id: "noise-1",
            type: "noise",
            x: 100,
            y: 100,
            label: "Noise",
            inputs: [],
            outputs: [{ id: "noise-1-out-image", name: "Image", type: "image" }],
        },
    ],
    connections: [],
})

/** A stand-in for Send Feedback… (not on this branch): the
 *  words a person reporting a bug types. */
function feedbackCommand(run: () => void): CommandRegistration<AppCommandContext> {
    return {
        type: "test.sendFeedback",
        label: "Send Feedback…",
        category: "Help",
        // The list for the real one.
        keywords: ["report a bug", "bug report", "feature request", "suggestion", "feedback", "contact", "support"],
        factory: (json) => ({
            id: json.id,
            type: json.type,
            label: json.label,
            execute: () => { run(); return { success: true } },
            undo: () => ({ success: false }),
        }),
    }
}

function openOmni() {
    magerie.setFocusByTestId("node-graph")
    pressKey("p", "KeyP", primaryModifier())
    expect(elementExists("omni-menu")).toBe(true)
}

/** The command rows on screen, top to bottom, as command types. */
function commandRows(): string[] {
    return (magerie.getRegisteredTestIds?.() ?? [])
        .filter(id => id.startsWith("omni-command-") && !/-(label|shortcut|category)$/.test(id) && elementExists(id))
        .sort((a, b) => getRect(a).y - getRect(b).y)
        .map(id => id.slice("omni-command-".length))
}

function opacityOf(testId: string): number {
    const value = getElement(testId).getStyle("opacity")
    return typeof value === "number" ? value : 1
}

describe("Omni menu: app commands", () => {
    test("'report a bug' lists Send Feedback…, first; Enter runs it and closes the menu", () => {
        let ran = 0
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph()} extraCommands={[feedbackCommand(() => ran++)]} />)
        openOmni()
        type("omni-search", "report a bug")
        expect(elementExists("omni-commands-header")).toBe(true)
        expect(elementExists("omni-command-test.sendFeedback")).toBe(true)
        expect(getText("omni-command-test.sendFeedback-label")).toBe("Send Feedback…")
        // Nothing but a keyword match: the group leads, its row highlighted.
        expect(getText("omni-debug-highlight")).toBe("0")
        expect(getText("omni-footer-text")).toBe("Help › Send Feedback…")
        pressKey("Enter", "Enter")
        flushAll()
        expect(ran).toBe(1)
        expect(elementExists("omni-menu")).toBe(false)
    })

    test("'preferences' finds Settings with its key; a click runs it", () => {
        let opened = 0
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph()} extraContext={{ openSettings: () => { opened++ } }} />)
        openOmni()
        type("omni-search", "preferences")
        expect(commandRows()).toContain("app.openSettings")
        expectElement("omni-command-app.openSettings").toBeVisible()
        expectElement("omni-command-app.openSettings").toBeInsideOf("omni-list")
        expectElement("omni-command-app.openSettings-label").toMeetWCAG("AA")
        expectElement("omni-command-app.openSettings-shortcut").toBeVisible()
        expectElement("omni-command-app.openSettings-shortcut").toBeInsideOf("omni-command-app.openSettings")
        expect(auditLayout("omni-menu").filter(i => i.severity === "error")).toHaveLength(0)
        click("omni-command-app.openSettings")
        flushAll()
        expect(opened).toBe(1)
        expect(elementExists("omni-menu")).toBe(false)
    })

    test("'version' finds About Magerie, which shows the About dialog", () => {
        let about = 0
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph()} extraContext={{ showAbout: () => { about++ } }} />)
        openOmni()
        type("omni-search", "version")
        expect(commandRows()[0]).toBe("app.about")
        // No key of its own: its category stands beside it.
        expect(getText("omni-command-app.about-category")).toBe("Help")
        pressKey("Enter", "Enter")
        flushAll()
        expect(about).toBe(1)
    })

    test("'export' lists Export Open Ports beside the Export node, greyed with nothing selected", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph()} />)
        openOmni()
        type("omni-search", "export")
        expect(elementExists("omni-item-export")).toBe(true)
        expect(commandRows()).toContain("graph.exportOpenPorts")
        expect(opacityOf("omni-command-graph.exportOpenPorts")).toBeLessThan(1)
        // A command that cannot run never leads: the nodes come first, so
        // the highlighted top row is a node Enter adds.
        expect(getRect("omni-commands-header").y).toBeGreaterThan(getRect("omni-item-export").y)
        // Hovered, it says why nothing happens; clicked, it does nothing and
        // the menu stays.
        const greyed = getRect("omni-command-graph.exportOpenPorts")
        moveTo(greyed.x + greyed.width / 2, greyed.y + greyed.height / 2)
        expect(getText("omni-footer-text")).toBe("Graph › Export Open Ports (not available right now)")
        click("omni-command-graph.exportOpenPorts")
        flushAll()
        expect(elementExists("omni-menu")).toBe(true)
    })

    test("with a node selected Export Open Ports runs", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph()} />)
        selectNode("noise-1")
        openOmni()
        type("omni-search", "export open ports")
        expect(commandRows()[0]).toBe("graph.exportOpenPorts")
        expect(opacityOf("omni-command-graph.exportOpenPorts")).toBe(1)
        expect(getText("omni-footer-text")).toBe("Graph › Export Open Ports")
    })

    test("'library' finds the Library, Shift+Tab beside it; Enter opens the Library panel, its search empty", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph()} />)
        openOmni()
        type("omni-search", "library")
        expect(commandRows()[0]).toBe("graph.openLibrary")
        expectElement("omni-command-graph.openLibrary-shortcut").toBeVisible()
        expect(getText("omni-footer-text")).toBe("Graph › Library")
        pressKey("Enter", "Enter")
        flushAll()
        expect(getText("omni-library-title")).toBe("Library")
        expect(elementExists("omni-kind-all")).toBe(true)
        expect(getText("omni-search")).toBe("")
    })

    test("an empty search lists nodes only", () => {
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph()} />)
        openOmni()
        // Liveness: the list is up with its node rows.
        expect(elementExists("omni-item-blur")).toBe(true)
        expect(commandRows()).toHaveLength(0)
        expect(elementExists("omni-commands-header")).toBe(false)
    })
})

describe("findableCommands", () => {
    test("lists labelled board and app commands, never Add Node or a hidden key", () => {
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        const types = findableCommands(registry, {}).map(c => c.type)
        // Liveness: the File group's commands are there.
        expect(types).toContain("app.newDocument")
        expect(types).toContain("app.importAsSubgraph")
        expect(types).not.toContain("graph.openOmniNodes")
        expect(types).not.toContain("graph.delete")
        expect(types).not.toContain("graph.cancel")
    })

    test("greys as the OS menu does: Undo with nothing to undo", () => {
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        const undo = (canUndo: boolean) => findableCommands(registry, { graphUndoState: () => ({ canUndo, canRedo: false }) })
            .find(c => c.type === "graph.undo")
        expect(undo(false)?.enabled).toBe(false)
        expect(undo(true)?.enabled).toBe(true)
    })
})

describe("scoreWordsEntry (the commands' rule)", () => {
    test("each typed word must start a word: no letters picked across a label", () => {
        // Fuzzy finds v-e-r-s-i-o-n in "Invert Selection"; commands never do.
        expect(scoreWordsEntry("version", { displayName: "Invert Selection" })).toBe(null)
        expect(scoreWordsEntry("sel", { displayName: "Invert Selection" })?.nameIndices).toEqual([7, 8, 9])
    })

    test("a label hit outranks the same words in a keyword", () => {
        const label = scoreWordsEntry("export", { displayName: "Export Open Ports" })!.score
        const keyword = scoreWordsEntry("export", { displayName: "Save As…", searchAliases: ["export copy"] })!.score
        expect(label).toBeGreaterThan(keyword)
        expect(keyword).toBeGreaterThan(0)
    })

    test("every word of a phrase must hit the same keyword", () => {
        expect(scoreWordsEntry("report a bug", { displayName: "Send Feedback…", searchAliases: ["report a bug"] })).not.toBe(null)
        expect(scoreWordsEntry("report a bug", { displayName: "Send Feedback…", searchAliases: ["report", "bug"] })).toBe(null)
    })
})
