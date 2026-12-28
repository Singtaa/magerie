// Native element map release on unmount. Regression for #287 item 16.
//
// Every React mount creates a native element whose shared_ptr lives in the
// per-App ElementBindingState::elements map. Before the fix, the ONLY
// removal was the full clear at app shutdown - every unmounted popover,
// dialog, panel, or test tree permanently retained its Elements, Yoga
// nodes, and dup'd JS event-handler closures. The fix releases the entry
// in UnregisterElementAndDescendants (the removeChild/removeAllChildren
// unmount path); `magerie._elementCountForTests()` exposes the live map
// size so this can be asserted instead of trusted.

import React from "react"
import { View, Text, Pressable } from "../src/components"
import { describe, test, expect, mountTestHarness } from "./framework"

function BulkTree({ tag }: { tag: string }) {
    return (
        <View testID={`bulk-${tag}`}>
            {Array.from({ length: 40 }, (_, i) => (
                <View key={i}>
                    <Text>row {i}</Text>
                    <Pressable onPress={() => {}}>
                        <Text>btn {i}</Text>
                    </Pressable>
                </View>
            ))}
        </View>
    )
}

describe("element map release on unmount (#287 item 16)", () => {
    test("mount/unmount cycles return the native element map to baseline", () => {
        // Settle to a baseline with a minimal tree mounted (framework
        // chrome + the probe itself stay alive and are not leaks).
        mountTestHarness(<View testID="probe-a" />)
        const baseline = magerie._elementCountForTests()

        // Each cycle mounts ~120 elements (40 rows x View+Text+Pressable+Text)
        // and the next mount unmounts them through the production
        // removeChild/removeAllChildren path.
        for (let i = 0; i < 3; i++) {
            mountTestHarness(<BulkTree tag={String(i)} />)
        }
        mountTestHarness(<View testID="probe-b" />)

        const after = magerie._elementCountForTests()
        const growth = after - baseline
        // Pre-fix this grew by ~360 (3 cycles x ~120 retained elements).
        // A small allowance covers incidental framework-retained nodes.
        if (growth >= 40) {
            throw new Error(
                `native element map leaked across unmounts: baseline=${baseline}, after=${after} (+${growth})`
            )
        }
        expect(growth < 40).toBe(true)
    })

    test("unmounted elements release even when nested under a removed subtree root", () => {
        mountTestHarness(<View testID="probe-c" />)
        const baseline = magerie._elementCountForTests()

        mountTestHarness(
            <View testID="outer">
                <View>
                    <View>
                        <Text>deeply nested</Text>
                    </View>
                </View>
            </View>
        )
        mountTestHarness(<View testID="probe-d" />)

        const after = magerie._elementCountForTests()
        expect(after - baseline < 10).toBe(true)
    })
})
