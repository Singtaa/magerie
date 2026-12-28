// Native stubs the runner takes back (audit M13). A hand-written restore
// after the stub never ran when the test threw first, and the stub answered
// for every later suite in the shard.

interface Restore { undo: () => void; done: boolean }

const restores: Restore[] = []
let scopes = 0

/** Replace `obj[key]` until the test ends, its afterEach included. Returns an
 *  early restore, for teardown that needs the real binding back first. */
export function stubNative<T extends object, K extends keyof T>(obj: T, key: K, value: T[K]): () => void {
    if (scopes === 0) throw new Error(`stubNative("${String(key)}") outside a test: nothing would take it back`)
    const own = Object.prototype.hasOwnProperty.call(obj, key)
    const original = obj[key]
    const entry: Restore = {
        undo: () => { if (own) obj[key] = original; else delete obj[key] },
        done: false,
    }
    obj[key] = value
    restores.push(entry)
    return () => {
        if (entry.done) return
        entry.done = true
        entry.undo()
    }
}

/** Run `undo` when the current test ends, with its stubs, for test state
 *  that is not a property (a module's _setXForTests override). */
export function restoreAtTestEnd(undo: () => void): void {
    if (scopes === 0) throw new Error("restoreAtTestEnd outside a test: nothing would run it")
    restores.push({ undo, done: false })
}

/** Runner only: opens a scope; closing it restores its stubs, newest first. */
export function openStubScope(): () => void {
    const depth = restores.length
    scopes++
    return () => {
        scopes--
        while (restores.length > depth) {
            const entry = restores.pop()!
            if (!entry.done) entry.undo()
        }
    }
}
