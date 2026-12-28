// NodeInteractionStore semantics (#314): subscription granularity is the
// load-bearing contract — selection changes must notify exactly the affected
// node listeners (so a 100-node board re-renders 2 slots, not 100), slices
// must be referentially stable between changes (useSyncExternalStore
// contract), and the dragging/z-order surfaces must stay imperative.

import { describe, test, expect } from "./framework"
import { NodeInteractionStore } from "../src/node-graph"

describe("NodeInteractionStore — selection", () => {
    test("setSelection notifies only affected node listeners", () => {
        const store = new NodeInteractionStore()
        const fired: string[] = []
        store.subscribeNode("a", () => fired.push("a"))
        store.subscribeNode("b", () => fired.push("b"))
        store.subscribeNode("c", () => fired.push("c"))

        store.setSelection(new Set(["a"]))
        expect(fired.sort().join(",")).toBe("a")

        // a stays selected (count changes -> still notified), b added; c silent
        fired.length = 0
        store.setSelection(new Set(["a", "b"]))
        expect(fired.sort().join(",")).toBe("a,b")

        // replace with c: a+b removed, c added
        fired.length = 0
        store.setSelection(new Set(["c"]))
        expect(fired.sort().join(",")).toBe("a,b,c")
    })

    test("identical selection does not notify", () => {
        const store = new NodeInteractionStore()
        let nodeFires = 0
        let selFires = 0
        store.subscribeNode("a", () => nodeFires++)
        store.subscribeSelection(() => selFires++)

        store.setSelection(new Set(["a"]))
        store.setSelection(new Set(["a"]))
        expect(nodeFires).toBe(1)
        expect(selFires).toBe(1)
    })

    test("slice is referentially stable until its inputs change", () => {
        const store = new NodeInteractionStore()
        store.subscribeNode("a", () => {})
        store.setSelection(new Set(["a"]))
        const s1 = store.getSlice("a")
        const s2 = store.getSlice("a")
        expect(s1 === s2).toBe(true)
        expect(s1.isSelected).toBe(true)
        expect(s1.selectedCount).toBe(1)

        // Unrelated node's slice changing does not invalidate a's slice...
        store.setDragging(new Set(["b"]))
        expect(store.getSlice("a") === s1).toBe(true)

        // ...but a's own drag flag does.
        store.setDragging(new Set(["a"]))
        const s3 = store.getSlice("a")
        expect(s3 === s1).toBe(false)
        expect(s3.isDragging).toBe(true)
    })

    test("selectedCount is part of the slice (single-selection UI contract)", () => {
        const store = new NodeInteractionStore()
        store.setSelection(new Set(["a"]))
        expect(store.getSlice("a").selectedCount).toBe(1)
        store.setSelection(new Set(["a", "b"]))
        expect(store.getSlice("a").selectedCount).toBe(2)
        expect(store.getSlice("a").isSelected).toBe(true)
    })

    test("unsubscribe stops notifications", () => {
        const store = new NodeInteractionStore()
        let fires = 0
        const unsub = store.subscribeNode("a", () => fires++)
        store.setSelection(new Set(["a"]))
        unsub()
        store.setSelection(new Set())
        expect(fires).toBe(1)
    })
})

describe("NodeInteractionStore — hover (#326)", () => {
    test("setHovered notifies only the leaving + entering node (never the rest)", () => {
        const store = new NodeInteractionStore()
        const fired: string[] = []
        store.subscribeNode("a", () => fired.push("a"))
        store.subscribeNode("b", () => fired.push("b"))
        store.subscribeNode("c", () => fired.push("c"))

        store.setHovered("a")
        expect(fired.sort().join(",")).toBe("a")
        expect(store.isHovered("a")).toBe(true)

        // Move from a -> b: exactly a (leaving) and b (entering) notify; c silent.
        fired.length = 0
        store.setHovered("b")
        expect(fired.sort().join(",")).toBe("a,b")
        expect(store.isHovered("a")).toBe(false)
        expect(store.isHovered("b")).toBe(true)

        // Clear: only b (leaving) notifies.
        fired.length = 0
        store.setHovered(null)
        expect(fired.join(",")).toBe("b")
        expect(store.getHovered()).toBe(null)
    })

    test("setting the same hovered node does not notify", () => {
        const store = new NodeInteractionStore()
        let fires = 0
        store.subscribeNode("a", () => fires++)
        store.setHovered("a")
        store.setHovered("a")
        expect(fires).toBe(1)
    })

    test("isHovered is part of the slice and is referentially stable until it flips", () => {
        const store = new NodeInteractionStore()
        store.subscribeNode("a", () => {})
        const s1 = store.getSlice("a")
        expect(s1.isHovered).toBe(false)

        store.setHovered("a")
        const s2 = store.getSlice("a")
        expect(s2 === s1).toBe(false)
        expect(s2.isHovered).toBe(true)

        // An unrelated node's hover does not invalidate a's slice.
        store.setHovered("b")
        // a lost hover -> a's slice did change once (b became hovered, a cleared).
        const s3 = store.getSlice("a")
        expect(s3.isHovered).toBe(false)
        expect(store.getSlice("c").isHovered).toBe(false)
    })
})

describe("NodeInteractionStore — dragging + z-order", () => {
    test("setDragging notifies dragging listeners and affected nodes", () => {
        const store = new NodeInteractionStore()
        const fired: string[] = []
        let layerFires = 0
        store.subscribeNode("a", () => fired.push("a"))
        store.subscribeNode("b", () => fired.push("b"))
        store.subscribeDragging(() => layerFires++)

        store.setDragging(new Set(["a"]))
        expect(fired.join(",")).toBe("a")
        expect(layerFires).toBe(1)
        expect(store.isDragging("a")).toBe(true)

        store.setDragging(new Set())
        expect(fired.join(",")).toBe("a,a")
        expect(layerFires).toBe(2)
    })

    test("bumpZ assigns one shared monotonic value per call; removeZ clears", () => {
        const store = new NodeInteractionStore()
        store.bumpZ(["a"])
        store.bumpZ(["b", "c"])
        expect(store.zOrderOf("b")).toBe(store.zOrderOf("c"))
        expect(store.zOrderOf("b") > store.zOrderOf("a")).toBe(true)
        expect(store.zOrderOf("missing")).toBe(0)

        store.removeZ(["b", "c"])
        expect(store.zOrderOf("b")).toBe(0)

        store.bumpZ(["d"])
        expect(store.zOrderOf("d") > store.zOrderOf("a")).toBe(true)

        store.resetZOrder()
        expect(store.zOrderOf("a")).toBe(0)
        expect(store.zOrderOf("d")).toBe(0)
    })

    test("bumpZ notifies exactly the bumped node listeners (zIndex applies at promotion)", () => {
        const store = new NodeInteractionStore()
        let aFires = 0
        let bFires = 0
        store.subscribeNode("a", () => aFires++)
        store.subscribeNode("b", () => bFires++)

        store.bumpZ(["a"])
        expect(aFires).toBe(1)
        expect(bFires).toBe(0)

        // zOrder is part of the slice, so the notified slot re-renders with
        // the new stacking value.
        expect(store.getSlice("a").zOrder).toBe(store.zOrderOf("a"))

        // removeZ notifies too (surviving slot re-applies zIndex 0)...
        store.removeZ(["a"])
        expect(aFires).toBe(2)
        expect(store.getSlice("a").zOrder).toBe(0)

        // ...but only for ids that actually had a z value.
        store.removeZ(["b"])
        expect(bFires).toBe(0)
    })
})
