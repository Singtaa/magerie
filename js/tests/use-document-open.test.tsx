// Tests for useDocumentOpen's dirty-save gate on Open Recent.
//
// This commit made "Open Recent" load IN PLACE (it replaces the current
// document) instead of spawning a new window, so it must route through the
// unsaved-changes confirmation when the current doc is dirty, exactly like
// handleOpenDocument. These tests pin that gate decision: defer iff dirty.
//
// The dirty branch never touches the filesystem or dialogs (it only stashes a
// pending action), so it's asserted directly here. The clean branch is left to
// the existing open-path coverage (apply-opened-document.test.tsx + the io
// tests): driving it would call the real openDocumentForEdit + magerie.dialog,
// which presents a native alert that stalls the headless run loop at teardown.

import React, { useRef } from "react"
import { View, Pressable } from "magerie-react"
import { describe, test, expect } from "./framework"
import { mountTestHarness, click } from "./framework/utils"
import { useDocumentOpen } from "../src/app"
import type { DocumentHandle } from "../src/document"
import type { ApplyOpenedDocumentActions } from "../src/app"

function noopApplyActions(): ApplyOpenedDocumentActions {
    const noop = () => {}
    return {
        updateGraphRef: noop,
        setDocumentName: noop,
        setFilePath: noop,
        setIsDirty: noop,
        setInitialView: noop,
        openSubgraphPath: noop,
        bumpDocumentKey: noop,
        purgeRemovedInstanceStates: noop,
        setPipelineGraph: noop,
        restoreCanvasData: noop,
        addRecentDocument: noop,
        setInitialBrushSlotIds: noop,
        seedActionBar: noop,
    } as unknown as ApplyOpenedDocumentActions
}

interface Spies {
    pendingActions: Array<(() => void) | null>
    removed: string[]
    docHandleSets: number
}

function makeSpies(): Spies {
    return { pendingActions: [], removed: [], docHandleSets: 0 }
}

function Harness(props: { dirty: boolean; spies: Spies }) {
    const isDirtyRef = useRef(props.dirty)
    isDirtyRef.current = props.dirty
    const docHandleRef = useRef<DocumentHandle | null>(null)
    const { handleOpenRecent } = useDocumentOpen({
        applyActions: noopApplyActions(),
        setDocHandle: () => { props.spies.docHandleSets++ },
        docHandleRef,
        closeDocHandle: () => {},
        isDirtyRef,
        setPendingAction: (action) => { props.spies.pendingActions.push(action) },
        removeRecentDocument: (path) => { props.spies.removed.push(path) },
    })
    return (
        <Pressable
            testID="open-recent"
            style={{ width: 200, height: 80 }}
            onPress={() => { try { handleOpenRecent("/no/such/file.mage") } catch (e) {} }}
        >
            <View style={{ flex: 1 }} />
        </Pressable>
    )
}

describe("useDocumentOpen - Open Recent dirty gate", () => {
    test("defers through setPendingAction when the document is dirty", () => {
        const spies = makeSpies()
        mountTestHarness(<Harness dirty={true} spies={spies} />)
        click("open-recent")

        // Dirty -> the open is stashed as a pending action, NOT run yet.
        expect(spies.pendingActions.length).toBe(1)
        expect(typeof spies.pendingActions[0]).toBe("function")
        // Nothing opened: no handle swap, no recents pruning (open never ran).
        expect(spies.docHandleSets).toBe(0)
        expect(spies.removed.length).toBe(0)
    })
})
