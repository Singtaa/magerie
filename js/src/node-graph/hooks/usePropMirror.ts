// usePropMirror: one PropMirror (propMirror.ts) owned by the calling
// component. NodeGraph's graph mirrors.

import { useMemo } from "react"
import type { Dispatch, SetStateAction } from "react"
import { createPropMirror, useMirroredProp } from "./propMirror"
import type { PropMirror } from "./types"

/** `propKey`: what counts as a new prop (NodeGraph: the whole graph, so any
 *  change to it, back to an earlier one too, resets every mirror, as the effect did). `hold` is read at render and
 *  at each write. */
export function usePropMirror<T>(propKey: object, prop: T, hold: () => boolean): [T, Dispatch<SetStateAction<T>>, PropMirror<T>] {
    const mirror = useMemo(() => createPropMirror<T>(), [])
    return [useMirroredProp(mirror, propKey, prop, hold), mirror.set, mirror]
}
