// A cross-doc instance (`instanceOf: "mal:<id>"`) whose source the library no
// longer holds renders empty with nothing saying why; the link badge reads
// this. Reactive to the library change signal, so the badge clears when the
// source returns. Local instances are handled by validateInstanceOfReferences.

import { useEffect, useMemo, useState } from "react"
import { isCrossDocRef } from "../../graph-model"
import { resolveInstanceSource, subscribeToLibraries } from "../../library"

export function useInstanceSourceMissing(instanceOf: string | undefined): boolean {
    const crossDoc = !!instanceOf && isCrossDocRef(instanceOf)
    const [libraryVersion, setLibraryVersion] = useState(0)
    useEffect(() => {
        if (!crossDoc) return undefined
        return subscribeToLibraries(() => setLibraryVersion(v => v + 1))
    }, [crossDoc])
    return useMemo(
        () => crossDoc && resolveInstanceSource(instanceOf!) === null,
        // libraryVersion: re-resolve when a library changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [crossDoc, instanceOf, libraryVersion],
    )
}
