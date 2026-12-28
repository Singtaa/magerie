// The undo/redo history: one log over the native ledger.

export { ActionLog, sameLevel, runAsOneStep, runAsOneStepOrNone, runAsOneStepOrNoneMade, appendedBy } from "./ActionLog"
export { ACTION_KINDS } from "./kinds"
export type {
    Action,
    ActionKind,
    ActionLogConfig,
    ActionLogEvent,
    ActionLogListener,
    ActionLogState,
    AppendOptions,
    EvictReason,
    Scope,
} from "./types"
