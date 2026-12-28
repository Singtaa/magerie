// Mirrors src/core/actions/ActionLog.h. Native owns records, cursor,
// retention caps and the merge slot; the JS ActionLog keeps the apply /
// revert / onEvict / canMerge / merge callbacks by action id.

export interface NativeActionRecord {
    id: string;
    scope: string;        // "graph" | "node:<id>"
    kind: string;
    label: string;
    timestamp: number;
    oneShot: boolean;
}

export interface NativeActionLogState {
    canUndo: boolean;
    canRedo: boolean;
    undoLabel: string;   // empty when canUndo === false
    redoLabel: string;   // empty when canRedo === false
    undoCount: number;
    redoCount: number;
}

export interface NativeAppendOptions {
    merge?: boolean;
    /** Required with `merge`: replaces the previous slot. */
    mergedRecord?: NativeActionRecord;
}

export type NativeActionLogEvent =
    | { kind: "appended";     actionId: string }
    | { kind: "undone";       actionId: string }
    | { kind: "redone";       actionId: string }
    | { kind: "evicted";      actionId: string; evictReason: NativeEvictReason }
    | { kind: "merged";       actionId: string; mergedFromId: string }
    | { kind: "stateChanged" }
    | { kind: "cleared" };

export type NativeEvictReason =
    | "capacity"
    | "truncate"
    | "dropScope"
    | "clear"
    | "redoDiscard"
    | "oneShot";

export interface ActionLogHandle {
    readonly id: string;

    append(record: NativeActionRecord, options?: NativeAppendOptions): boolean;
    undo(): string | null;
    redo(): string | null;
    canUndo(): boolean;
    canRedo(): boolean;
    cursor(): number;
    size(): number;

    get(actionId: string): NativeActionRecord | null;
    undoTop(): NativeActionRecord | null;
    redoTop(): NativeActionRecord | null;

    listIds(): string[];
    listIdsByScope(scope: string): string[];
    cursorByScope(scope: string): number;
    getState(): NativeActionLogState;

    truncate(ids: string[]): string[];
    truncateScopeAfter(scope: string, fromLocalIndex: number, skipEvictEvents?: boolean): string[];
    dropScope(scope: string): string[];
    clear(): void;

    setScopeCap(scope: string, cap: number): void;
    getScopeCap(scope: string): number;
    setDefaultScopeCap(cap: number): void;
    getDefaultScopeCap(): number;

    onChange(callback: ((event: NativeActionLogEvent) => void) | null): void;

    release(): void;
}

declare module "./magerie" {
  interface MagerieGlobal {
    // Mounted at app init: null-check.
    actionLog?: {
      /** @owns release(); dropping the handle frees nothing */
      create(): ActionLogHandle | null;
      /** @borrowed the log the id names; release() here destroys it for every holder */
      get(logId: string): ActionLogHandle | null;
      list(): string[];
      release(logId: string): void;
    };
  }
}

export {}
