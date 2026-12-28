import React, { createContext, useContext, useCallback, useRef, useSyncExternalStore } from "react"
import { CommandRegistry, getCommandRegistry } from "./CommandRegistry"
import { generateCommandId } from "./createCommand"
import type { Command, CommandContext, CommandResult, ExecuteOptions } from "./types"

/**
 * The provider dispatches shortcuts; undo/redo lives in
 * ActionLog (js/src/actions). `graph.undo` here only calls `ctx.graphUndo()`,
 * which the keybinding layer routes to `actionLog.undo()`.
 */
interface CommandContextValue<TContext extends CommandContext = CommandContext> {
    /** Runs `execute()` against the context. */
    execute: (command: Command<TContext>, options?: ExecuteOptions) => CommandResult

    registry: CommandRegistry<TContext>

    getContext: () => TContext
}

const CommandContext = createContext<CommandContextValue | null>(null)

interface CommandProviderProps<TContext extends CommandContext = CommandContext> {
    children: React.ReactNode
    /** Called on every execute. */
    getContext: () => TContext
    /** Defaults to the global registry. */
    registry?: CommandRegistry<TContext>
}

export function CommandProvider<TContext extends CommandContext = CommandContext>({
    children,
    getContext,
    registry,
}: CommandProviderProps<TContext>): React.ReactElement {
    const commandRegistry = useRef(registry ?? getCommandRegistry<TContext>())

    const execute = useCallback(
        (command: Command<TContext>): CommandResult => command.execute(getContext()),
        [getContext]
    )

    const value: CommandContextValue<TContext> = {
        execute,
        registry: commandRegistry.current,
        getContext,
    }

    return React.createElement(
        CommandContext.Provider,
        { value: value as unknown as CommandContextValue },
        children
    )
}

export function useCommands<TContext extends CommandContext = CommandContext>(): CommandContextValue<TContext> {
    const context = useContext(CommandContext)
    if (!context) {
        throw new Error("useCommands must be used within a CommandProvider")
    }
    return context as unknown as CommandContextValue<TContext>
}

/** Null outside a CommandProvider, for UI that works without one (context
 *  menus). */
export function useCommandsOptional<TContext extends CommandContext = CommandContext>(): CommandContextValue<TContext> | null {
    return useContext(CommandContext) as CommandContextValue<TContext> | null
}

/** Runs a registered command by its type, as its key would: false when
 *  there is no provider, no such command, or it is not enabled. A bound key's
 *  handler that stands for an app command (a Frame's P is the Pen tool)
 *  runs it this way. */
export function useRunCommand(): (type: string) => boolean {
    const commands = useCommandsOptional()
    const ref = useRef(commands)
    ref.current = commands
    return useCallback((type: string) => {
        const c = ref.current
        const reg = c?.registry.get(type)
        if (!c || !reg || !c.registry.isEnabled(type, c.getContext())) return false
        const cmd = reg.factory({ type, id: generateCommandId(), label: reg.label ?? type, payload: {}, timestamp: Date.now() })
        return c.execute(cmd).success
    }, [])
}

/** The registry's version, re-rendering on each command added or removed
 *  after mount: what a list of the commands (the Shortcuts page) or their
 *  chords (the KeybindingsProvider) memoizes on. */
export function useRegistryVersion(registry: CommandRegistry<any>): number {
    const subscribe = useCallback((listener: () => void) => registry.subscribe(listener), [registry])
    const read = useCallback(() => registry.getVersion(), [registry])
    return useSyncExternalStore(subscribe, read, read)
}
