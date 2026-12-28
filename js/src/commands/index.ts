// Commands: shortcut-bound actions, the registry behind the keybindings page.
// Undo/redo is not here: it lives in ActionLog (js/src/actions), and `graph.undo` only calls a context callback.

export type { Command, CommandContext, CommandFactory, CommandId, CommandJSON, CommandRegistration, CommandResult, CommandScope, ExecuteOptions, KeyDeclaration, KeyTable, AppCommandContext, CommandType, FindableCommand } from "./types"

export { CommandRegistry, getCommandRegistry, defineCommand, commandScopes } from "./CommandRegistry"

export {
    CommandProvider,
    useCommands,
    useCommandsOptional,
    useRunCommand,
    useRegistryVersion,
} from "./hooks"

export { createCommand, createSimpleCommand, createNoOpCommand, generateCommandId } from "./createCommand"

export { CMD, registerAppCommands, SEND_FEEDBACK_COMMAND } from "./app-commands"

export { findableCommands } from "./findable"
