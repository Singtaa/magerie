// Records onAction calls (audit M13). ofType takes only a type the union has:
// a misspelt `.filter(a => a.type === "...")` matched nothing and an
// absence check passed.
//
//   const log = actionLog<TabsBarAction>()
//   mountTestHarness(<TabsBar onAction={log.push} ... />)
//   expect(log.ofType("close")).toHaveLength(1)

export interface ActionLog<A extends { type: string }> {
    /** Bound: pass as the callback. */
    push: (action: A) => void
    ofType<T extends A["type"]>(type: T): Extract<A, { type: T }>[]
    readonly all: readonly A[]
    clear(): void
}

export function actionLog<A extends { type: string }>(): ActionLog<A> {
    const all: A[] = []
    return {
        push: (action: A) => { all.push(action) },
        ofType<T extends A["type"]>(type: T) {
            return all.filter((a): a is Extract<A, { type: T }> => a.type === type)
        },
        get all() { return all },
        clear() { all.length = 0 },
    }
}
