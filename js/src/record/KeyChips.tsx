// The keys pressed, in an export's frames (exportKeys.ts): a row of Keycap
// chips at the bottom middle of the window while an export with "Keys
// pressed" on plays the take. Each fades out KEY_SHOW_MS of take time after
// its last press; a key pressed again before then counts up on its chip.
// The dialogs the take answered show in the same row, in words ("Opened
// Portrait.png"), and in a replay's face (DialogChips): no dialog shows while
// a take plays.

import React, { useMemo } from "react"
import { View, GlassPill, Keycap } from "../components"
import { useSpacing } from "../theme"
import { keyChipsAt, dialogChipsAt } from "./exportKeys"
import type { TakeKey, TakeDialog, KeyChip } from "./exportKeys"

interface Chip extends KeyChip {
    testID: string
}

function ChipRow({ chips }: { chips: Chip[] }) {
    const spacing = useSpacing()
    return (
        <GlassPill style={{ flexDirection: "row", gap: spacing.xs, padding: spacing.sm }}>
            {chips.map((chip, i) => (
                <View key={`${chip.label}-${chip.lastMs}-${i}`} style={{ opacity: chip.opacity }}>
                    <Keycap
                        size="lg"
                        label={chip.count > 1 ? `${chip.label} ×${chip.count}` : chip.label}
                        testID={chip.testID}
                        textTestID={`${chip.testID}-text`}
                    />
                </View>
            ))}
        </GlassPill>
    )
}

// The take's dialog answers, read once a take (`take`: what changes when
// another loads, a punch-in's recording included).
function useTakeDialogs(take: unknown): TakeDialog[] {
    return useMemo<TakeDialog[]>(() => magerie.record?.playDialogs() ?? [], [take])
}

function dialogChips(dialogs: readonly TakeDialog[], nowMs: number): Chip[] {
    return dialogChipsAt(dialogs, nowMs).map((c, i) => ({ ...c, testID: `replay-dialog-chip-${i}` }))
}

export function KeyChips({ nowMs, bottomInset }: { nowMs: number; bottomInset: number }) {
    const keys = useMemo<TakeKey[]>(() => magerie.record?.playKeys() ?? [], [])
    // Once an export: the take does not change while it plays.
    const dialogs = useTakeDialogs(null)
    const chips: Chip[] = [
        ...keyChipsAt(keys, nowMs).map((c, i) => ({ ...c, testID: `replay-export-key-${i}` })),
        ...dialogChips(dialogs, nowMs),
    ].sort((a, b) => a.lastMs - b.lastMs)
    if (chips.length === 0) return null
    return (
        <View
            testID="replay-export-keys-overlay"
            style={{ position: "absolute", left: 0, right: 0, bottom: bottomInset, alignItems: "center", pointerEvents: "none" }}
        >
            <ChipRow chips={chips} />
        </View>
    )
}

/** In a replay's face, above its panel: the dialogs the take answered. */
export function DialogChips({ nowMs, take }: { nowMs: number; take: unknown }) {
    const dialogs = useTakeDialogs(take)
    const chips = dialogChips(dialogs, nowMs)
    if (chips.length === 0) return null
    return (
        <View testID="replay-dialog-chips" style={{ pointerEvents: "none" }}>
            <ChipRow chips={chips} />
        </View>
    )
}
