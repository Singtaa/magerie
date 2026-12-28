/**
 * Devtools Module - Type Definitions (Shape File)
 *
 * In-app React component tree inspector for debugging.
 * Walks the React fiber tree and displays component hierarchy,
 * props, and hooks state. Toggle with F12.
 */

// Fiber Internals (React 18.3.1)

/** Fiber tag constants from React internals */
export const FiberTag = {
    FunctionComponent: 0,
    ClassComponent: 1,
    IndeterminateComponent: 2,
    HostRoot: 3,
    HostPortal: 4,
    HostComponent: 5,
    HostText: 6,
    Fragment: 7,
    Mode: 8,
    ContextConsumer: 9,
    ContextProvider: 10,
    ForwardRef: 11,
    Profiler: 12,
    SuspenseComponent: 13,
    MemoComponent: 14,
    SimpleMemoComponent: 15,
    LazyComponent: 16,
} as const

/** Opaque reference to a React fiber node */
export interface FiberNode {
    tag: number
    type: unknown
    key: string | null
    memoizedProps: Record<string, unknown> | null
    memoizedState: unknown
    child: FiberNode | null
    sibling: FiberNode | null
    return: FiberNode | null
    stateNode: unknown
    _debugSource?: { fileName: string; lineNumber: number }
    _debugOwner?: FiberNode
    elementType?: unknown
    alternate?: FiberNode | null
}

// Display Types

/** A decoded React hook value */
export interface HookInfo {
    type: "state" | "ref" | "memo" | "callback" | "effect" | "layoutEffect" | "reducer" | "unknown"
    value: unknown
    index: number
}

/** A node in the flattened display tree */
export interface TreeNode {
    /** Sequential ID (stable within a single walk) */
    id: number
    /** Display name of the component */
    name: string
    /** Depth in the tree (for indentation) */
    depth: number
    /** Whether this node has children in the tree */
    hasChildren: boolean
    /** React key prop */
    key: string | null
    /** testID of the native element */
    testID: string | null
    /** Text content for HostText nodes */
    textContent: string | null
    /** Component props (null for fragments/text) */
    props: Record<string, unknown> | null
    /** Decoded hooks state (function components only) */
    hooks: HookInfo[]
    /** Native element reference (host components only) */
    nativeElement: unknown | null
    /** React fiber tag */
    fiberTag: number
    /** Source location if available */
    source: { fileName: string; lineNumber: number } | null
}
