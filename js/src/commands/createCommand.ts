import type {
    Command,
    CommandContext,
    CommandId,
    CommandJSON,
    CommandResult,
} from "./types"

let commandCounter = 0

export function generateCommandId(): CommandId {
    return `cmd-${Date.now()}-${++commandCounter}`
}

interface CreateCommandOptions<TContext extends CommandContext, TPayload> {
    type: string

    label: string

    payload: TPayload

    /** Returning nothing counts as success, here and in undo / redo. */
    execute: (context: TContext, payload: TPayload) => CommandResult | void

    undo: (context: TContext, payload: TPayload) => CommandResult | void

    redo?: (context: TContext, payload: TPayload) => CommandResult | void

    canMerge?: (other: Command<TContext>, payload: TPayload) => boolean

    merge?: (other: Command<TContext>, payload: TPayload) => Command<TContext>
}

/**
 * @example
 * const moveNodeCmd = createCommand({
 *     type: "node.move",
 *     label: "Move Node",
 *     payload: { nodeId: "node-1", dx: 10, dy: 20, prevX: 0, prevY: 0 },
 *     execute: (ctx, { nodeId, dx, dy }) => {
 *         ctx.graph.moveNode(nodeId, dx, dy)
 *     },
 *     undo: (ctx, { nodeId, prevX, prevY }) => {
 *         ctx.graph.updateNode(nodeId, { x: prevX, y: prevY })
 *     },
 * })
 */
export function createCommand<TContext extends CommandContext, TPayload>(
    options: CreateCommandOptions<TContext, TPayload>
): Command<TContext> {
    const id = generateCommandId()

    const wrapResult = (result: CommandResult | void): CommandResult => {
        if (result === undefined) {
            return { success: true }
        }
        return result
    }

    const command: Command<TContext> = {
        id,
        type: options.type,
        label: options.label,

        execute(context: TContext): CommandResult {
            return wrapResult(options.execute(context, options.payload))
        },

        undo(context: TContext): CommandResult {
            return wrapResult(options.undo(context, options.payload))
        },

        toJSON(): CommandJSON {
            return {
                type: options.type,
                id,
                label: options.label,
                payload: options.payload as Record<string, unknown>,
                timestamp: Date.now(),
            }
        },
    }

    if (options.redo) {
        command.redo = (context: TContext): CommandResult => {
            return wrapResult(options.redo!(context, options.payload))
        }
    }

    if (options.canMerge) {
        command.canMerge = (other: Command<TContext>): boolean => {
            return options.canMerge!(other, options.payload)
        }
    }

    if (options.merge) {
        command.merge = (other: Command<TContext>): Command<TContext> => {
            return options.merge!(other, options.payload)
        }
    }

    return command
}

interface SimpleCommandOptions<TContext extends CommandContext, TApplyData, TRevertData> {
    type: string
    label: string
    data: TApplyData
    apply: (context: TContext, data: TApplyData) => TRevertData
    revert: (context: TContext, revertData: TRevertData) => void
}

/**
 * For a command whose undo puts back a previous value: whatever `apply`
 * returns is handed to `revert`.
 *
 * @example
 * const setNameCmd = createSimpleCommand({
 *     type: "node.setName",
 *     label: "Rename Node",
 *     data: { nodeId: "node-1", name: "Blur" },
 *     apply: (ctx, { nodeId, name }) => {
 *         const oldName = ctx.graph.getNode(nodeId).name
 *         ctx.graph.setNodeName(nodeId, name)
 *         return { nodeId, oldName }
 *     },
 *     revert: (ctx, { nodeId, oldName }) => {
 *         ctx.graph.setNodeName(nodeId, oldName)
 *     },
 * })
 */
export function createSimpleCommand<TContext extends CommandContext, TApplyData, TRevertData>(
    options: SimpleCommandOptions<TContext, TApplyData, TRevertData>
): Command<TContext> {
    const id = generateCommandId()
    let revertData: TRevertData | null = null

    return {
        id,
        type: options.type,
        label: options.label,

        execute(context: TContext): CommandResult {
            try {
                revertData = options.apply(context, options.data)
                return { success: true }
            } catch (e) {
                return { success: false, error: String(e) }
            }
        },

        undo(context: TContext): CommandResult {
            if (revertData === null) {
                return { success: false, error: "Command was never executed" }
            }
            try {
                options.revert(context, revertData)
                return { success: true }
            } catch (e) {
                return { success: false, error: String(e) }
            }
        },

        toJSON(): CommandJSON {
            return {
                type: options.type,
                id,
                label: options.label,
                payload: {
                    data: options.data as Record<string, unknown>,
                    revertData: revertData as Record<string, unknown> | null,
                },
                timestamp: Date.now(),
            }
        },
    }
}

/** For tests and placeholders. */
export function createNoOpCommand(label = "No Operation"): Command<CommandContext> {
    return createCommand({
        type: "noop",
        label,
        payload: {},
        execute: () => {},
        undo: () => {},
    })
}
