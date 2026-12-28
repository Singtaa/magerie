// Command System Tests
// Tests for CommandRegistry and command utilities.
//
// CommandHistory was deleted in the unified-undo refactor (Phase 1).
// Undo/redo now lives in `ActionLog` (see js/tests/action-log.test.tsx).

import {
    describe,
    test,
    expect,
    beforeEach,
} from "./framework"

import {
    CommandRegistry,
    createCommand,
    createSimpleCommand,
    createNoOpCommand,
    generateCommandId,
    getCommandRegistry,
    defineCommand,
    CMD,
    registerAppCommands,
} from "../src/commands"

import type {
    Command,
    CommandContext,
    CommandResult,
    AppCommandContext,
} from "../src/commands"

// Test Context

interface TestContext extends CommandContext {
    value: number
    values: number[]
    name: string
}

function createTestContext(): TestContext {
    return {
        timestamp: Date.now(),
        value: 0,
        values: [],
        name: "initial",
    }
}

// Test Commands

function createAddCommand(amount: number, ctx: TestContext): Command<TestContext> {
    const prevValue = ctx.value
    return createCommand<TestContext, { amount: number; prevValue: number }>({
        type: "add",
        label: `Add ${amount}`,
        payload: { amount, prevValue },
        execute: (context, payload) => {
            context.value += payload.amount
        },
        undo: (context, payload) => {
            context.value = payload.prevValue
        },
    })
}


// CommandRegistry Tests

describe("CommandRegistry - Registration", () => {
    test("register and retrieve command", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "test.add",
            factory: (json) => createAddCommand(json.payload.amount as number, createTestContext()),
        })

        expect(registry.has("test.add")).toBe(true)
        expect(registry.get("test.add")).toBeTruthy()
    })

    test("unregister removes command", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "test.add",
            factory: () => createNoOpCommand() as Command<TestContext>,
        })

        const removed = registry.unregister("test.add")

        expect(removed).toBe(true)
        expect(registry.has("test.add")).toBe(false)
    })

    test("unregister returns false for non-existent", () => {
        const registry = new CommandRegistry<TestContext>()
        const removed = registry.unregister("nonexistent")
        expect(removed).toBe(false)
    })

    test("getAll returns all registered commands", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "test.one",
            factory: () => createNoOpCommand() as Command<TestContext>,
        })
        registry.register({
            type: "test.two",
            factory: () => createNoOpCommand() as Command<TestContext>,
        })

        const all = registry.getAll()
        expect(all.length).toBe(2)
    })

    test("clear removes all commands", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "test.one",
            factory: () => createNoOpCommand() as Command<TestContext>,
        })
        registry.register({
            type: "test.two",
            factory: () => createNoOpCommand() as Command<TestContext>,
        })

        registry.clear()

        expect(registry.getAll().length).toBe(0)
    })
})

describe("CommandRegistry - Shortcuts", () => {
    test("register command with shortcut", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "edit.undo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            shortcut: "Cmd+Z",
        })

        const type = registry.getByShortcut("Cmd+Z")
        expect(type).toBe("edit.undo")
    })

    test("shortcuts are normalized", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "edit.undo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            shortcut: "Cmd+Z",
        })

        // Different case and modifier name should still match
        expect(registry.getByShortcut("cmd+z")).toBe("edit.undo")
        expect(registry.getByShortcut("Meta+z")).toBe("edit.undo")
        expect(registry.getByShortcut("command+Z")).toBe("edit.undo")
    })

    test("hasShortcutConflict detects conflicts", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "edit.undo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            shortcut: "Cmd+Z",
        })

        expect(registry.hasShortcutConflict("Cmd+Z")).toBe(true)
        expect(registry.hasShortcutConflict("Cmd+Y")).toBe(false)
    })

    test("getShortcuts returns all shortcuts", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "edit.undo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            shortcut: "Cmd+Z",
        })
        registry.register({
            type: "edit.redo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            shortcut: "Cmd+Shift+Z",
        })

        const shortcuts = registry.getShortcuts()
        expect(shortcuts.size).toBe(2)
    })
})

describe("CommandRegistry - Categories", () => {
    test("getByCategory returns commands in category", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "edit.undo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            category: "Edit",
        })
        registry.register({
            type: "edit.redo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            category: "Edit",
        })
        registry.register({
            type: "file.save",
            factory: () => createNoOpCommand() as Command<TestContext>,
            category: "File",
        })

        const editCommands = registry.getByCategory("Edit")
        expect(editCommands.length).toBe(2)

        const fileCommands = registry.getByCategory("File")
        expect(fileCommands.length).toBe(1)
    })

    test("getCategories returns unique categories", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "edit.undo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            category: "Edit",
        })
        registry.register({
            type: "edit.redo",
            factory: () => createNoOpCommand() as Command<TestContext>,
            category: "Edit",
        })
        registry.register({
            type: "file.save",
            factory: () => createNoOpCommand() as Command<TestContext>,
            category: "File",
        })

        const categories = registry.getCategories()
        expect(categories.length).toBe(2)
        expect(categories).toContain("Edit")
        expect(categories).toContain("File")
    })
})

describe("CommandRegistry - Serialization", () => {
    test("deserialize creates command from JSON", () => {
        const registry = new CommandRegistry<TestContext>()

        registry.register({
            type: "test.add",
            factory: (json) => createCommand<TestContext, { amount: number }>({
                type: "test.add",
                label: json.label,
                payload: { amount: json.payload.amount as number },
                execute: (context, payload) => {
                    context.value += payload.amount
                },
                undo: (context, payload) => {
                    context.value -= payload.amount
                },
            }),
        })

        const cmd = registry.deserialize({
            type: "test.add",
            id: "test-123",
            label: "Add 10",
            payload: { amount: 10 },
            timestamp: Date.now(),
        })

        expect(cmd).toBeTruthy()
        expect(cmd!.type).toBe("test.add")
        expect(cmd!.label).toBe("Add 10")
    })

    test("deserialize returns null for unknown type", () => {
        const registry = new CommandRegistry<TestContext>()

        const cmd = registry.deserialize({
            type: "unknown",
            id: "test-123",
            label: "Unknown",
            payload: {},
            timestamp: Date.now(),
        })

        expect(cmd).toBe(null)
    })
})

// Command Utilities Tests

describe("createCommand", () => {
    test("creates working command", () => {
        const ctx = createTestContext()
        const cmd = createAddCommand(7, ctx)

        expect(cmd.type).toBe("add")
        expect(cmd.label).toBe("Add 7")

        cmd.execute(ctx)
        expect(ctx.value).toBe(7)

        cmd.undo(ctx)
        expect(ctx.value).toBe(0)
    })

    test("command has unique ID", () => {
        const ctx = createTestContext()
        const cmd1 = createAddCommand(1, ctx)
        const cmd2 = createAddCommand(2, ctx)

        expect(cmd1.id).not.toBe(cmd2.id)
    })

    test("command can be serialized", () => {
        const ctx = createTestContext()
        const cmd = createAddCommand(5, ctx)

        const json = cmd.toJSON!()

        expect(json.type).toBe("add")
        expect(json.label).toBe("Add 5")
        expect(json.payload).toEqual({ amount: 5, prevValue: 0 })
    })
})

describe("createSimpleCommand", () => {
    test("creates working simple command", () => {
        const ctx = createTestContext()
        ctx.name = "original"

        const cmd = createSimpleCommand<TestContext, { newName: string }, { oldName: string }>({
            type: "rename",
            label: "Rename",
            data: { newName: "updated" },
            apply: (context, data) => {
                const oldName = context.name
                context.name = data.newName
                return { oldName }
            },
            revert: (context, revertData) => {
                context.name = revertData.oldName
            },
        })

        cmd.execute(ctx)
        expect(ctx.name).toBe("updated")

        cmd.undo(ctx)
        expect(ctx.name).toBe("original")
    })
})

describe("createNoOpCommand", () => {
    test("creates no-op command", () => {
        const cmd = createNoOpCommand()

        expect(cmd.type).toBe("noop")

        const result = cmd.execute({ timestamp: Date.now() })
        expect(result.success).toBe(true)
    })

    test("accepts custom label", () => {
        const cmd = createNoOpCommand("Custom Label")
        expect(cmd.label).toBe("Custom Label")
    })
})

describe("generateCommandId", () => {
    test("generates unique IDs", () => {
        const ids = new Set<string>()
        for (let i = 0; i < 100; i++) {
            ids.add(generateCommandId())
        }
        expect(ids.size).toBe(100)
    })

    test("IDs have expected format", () => {
        const id = generateCommandId()
        expect(id.startsWith("cmd-")).toBe(true)
    })
})

describe("getCommandRegistry", () => {
    test("returns singleton registry", () => {
        const registry1 = getCommandRegistry()
        const registry2 = getCommandRegistry()
        expect(registry1).toBe(registry2)
    })
})

describe("defineCommand", () => {
    test("returns registration object unchanged", () => {
        const registration = defineCommand({
            type: "test",
            factory: () => createNoOpCommand(),
        })

        expect(registration.type).toBe("test")
        expect(typeof registration.factory).toBe("function")
    })
})

// A declined command (graph.cancel with nothing to cancel) is not a failure:
// its key passes on. A command that cannot run at all fails without declining.
// #1334: the platform's Settings chord, Cmd+, on the Mac and Ctrl+, on
// Windows, opened nothing: Settings had no command, only the title bar menu.
describe("app commands: Settings", () => {
    test("Cmd+, opens Settings: one command holds it, and running it asks the app to open the page", () => {
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        const holders = registry.getAll().filter(c => c.shortcut === "Cmd+,")
        expect(holders.map(c => c.label)).toEqual(["Settings"])
        let opened = 0
        const cmd = holders[0].factory({ type: holders[0].type, id: "settings-0", label: "Settings", payload: {}, timestamp: 0 })
        expect(cmd.execute({ timestamp: 0, openSettings: () => { opened++ } }).success).toBe(true)
        expect(opened).toBe(1)
    })
})

describe("app commands: a declined command", () => {
    function runCancel(ctx: AppCommandContext): CommandResult {
        const registry = new CommandRegistry<AppCommandContext>()
        registerAppCommands(registry)
        const cmd = registry.get(CMD.GRAPH_CANCEL)!.factory({ type: CMD.GRAPH_CANCEL, id: "cancel-0", label: "Cancel", payload: {}, timestamp: 0 })
        return cmd.execute(ctx)
    }

    test("an Escape with nothing to cancel declines", () => {
        const r = runCancel({ timestamp: 0, graphCancel: () => false })
        expect(r.success).toBe(false)
        expect(r.declined).toBe(true)
    })

    test("an Escape that cancels succeeds (control)", () => {
        expect(runCancel({ timestamp: 0, graphCancel: () => true }).success).toBe(true)
    })

    test("an Escape with no board to cancel on fails without declining (control)", () => {
        const r = runCancel({ timestamp: 0 })
        expect(r.success).toBe(false)
        expect(r.declined).not.toBe(true)
    })
})
