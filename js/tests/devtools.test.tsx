// Devtools Tests
// Tests fiber tree walker, value formatting, and tree operations

import React from "react"
import { View, Text } from "magerie-react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    getElement,
    flushAll,
} from "./framework"

import { walkFiberTree, filterTreeNodes, getVisibleNodes } from "../src/devtools/fiberWalker"
import { formatValueInline } from "../src/devtools/ValueDisplay"
import { FiberTag } from "../src/devtools/types"
import type { FiberNode, TreeNode } from "../src/devtools/types"
import { getFiberRoot } from "../src/reconciler"

// Value Display Formatting

describe("Devtools - formatValueInline", () => {
    test("formats primitives", () => {
        expect(formatValueInline(null)).toBe("null")
        expect(formatValueInline(undefined)).toBe("undefined")
        expect(formatValueInline(42)).toBe("42")
        expect(formatValueInline(true)).toBe("true")
        expect(formatValueInline(false)).toBe("false")
    })

    test("formats strings with quotes", () => {
        expect(formatValueInline("hello")).toBe('"hello"')
    })

    test("truncates long strings", () => {
        const long = "a".repeat(100)
        const result = formatValueInline(long)
        expect(result.length).toBeLessThan(100)
        expect(result.endsWith('..."')).toBe(true)
    })

    test("formats functions as f prefix", () => {
        function myFunc() {}
        const result = formatValueInline(myFunc)
        // Function names may be minified by esbuild, just check format
        expect(result.startsWith("f ")).toBe(true)
        expect(result.endsWith("()")).toBe(true)

        // Arrow functions have no name
        expect(formatValueInline(() => {})).toBe("f ()")
    })

    test("formats empty arrays and objects", () => {
        expect(formatValueInline([])).toBe("[]")
        expect(formatValueInline({})).toBe("{}")
    })

    test("formats small arrays inline", () => {
        expect(formatValueInline([1, 2, 3])).toBe("[1, 2, 3]")
    })

    test("formats large arrays with count", () => {
        const arr = Array.from({ length: 20 }, (_, i) => i)
        expect(formatValueInline(arr)).toContain("Array(20)")
    })

    test("formats small objects inline", () => {
        const result = formatValueInline({ x: 1, y: 2 })
        expect(result).toContain("x:")
        expect(result).toContain("y:")
    })
})

// Fiber Tree Walker

/** Helper to create a mock fiber node with displayName for stable names */
function mockFiber(overrides: Partial<FiberNode> = {}): FiberNode {
    return {
        tag: FiberTag.FunctionComponent,
        type: function TestComponent() {},
        key: null,
        memoizedProps: {},
        memoizedState: null,
        child: null,
        sibling: null,
        return: null,
        stateNode: null,
        ...overrides,
    }
}

/** Create a function type with a stable displayName */
function namedType(name: string): Function {
    const fn = function() {}
    ;(fn as any).displayName = name
    return fn
}

describe("Devtools - walkFiberTree", () => {
    test("walks a simple tree", () => {
        const child = mockFiber({
            tag: FiberTag.HostComponent,
            type: "magerie-box",
        })
        const root = mockFiber({
            tag: FiberTag.HostRoot,
            child: mockFiber({
                type: namedType("App"),
                child,
            }),
        })

        const nodes = walkFiberTree(root)
        expect(nodes.length).toBe(2)
        expect(nodes[0].name).toBe("App")
        expect(nodes[1].name).toBe("View")
    })

    test("handles siblings", () => {
        const child2 = mockFiber({
            tag: FiberTag.HostComponent,
            type: "magerie-label",
        })
        const child1 = mockFiber({
            tag: FiberTag.HostComponent,
            type: "magerie-box",
            sibling: child2,
        })
        const root = mockFiber({
            tag: FiberTag.HostRoot,
            child: child1,
        })

        const nodes = walkFiberTree(root)
        expect(nodes.length).toBe(2)
        expect(nodes[0].name).toBe("View")
        expect(nodes[1].name).toBe("Text")
    })

    test("maps host element types to friendly names", () => {
        const types: [string, string][] = [
            ["magerie-box", "View"],
            ["magerie-label", "Text"],
            ["magerie-text-input", "TextInput"],
            ["magerie-path", "Path"],
            ["magerie-image", "Image"],
            ["magerie-icon", "Icon"],
        ]

        for (const [hostType, expected] of types) {
            const root = mockFiber({
                tag: FiberTag.HostRoot,
                child: mockFiber({
                    tag: FiberTag.HostComponent,
                    type: hostType,
                }),
            })
            const nodes = walkFiberTree(root)
            expect(nodes[0].name).toBe(expected)
        }
    })

    test("skips devtools-marked components", () => {
        const devtoolsType = namedType("DevtoolsComp")
        ;(devtoolsType as any)._isDevtools = true

        const devtoolsChild = mockFiber({
            tag: FiberTag.HostComponent,
            type: "magerie-box",
        })
        const devtoolsFiber = mockFiber({
            type: devtoolsType,
            child: devtoolsChild,
        })
        const appFiber = mockFiber({
            type: namedType("App"),
            sibling: devtoolsFiber,
        })
        const root = mockFiber({
            tag: FiberTag.HostRoot,
            child: appFiber,
        })

        const nodes = walkFiberTree(root)
        // Only App should appear — DevtoolsComp and its child are skipped
        expect(nodes.length).toBe(1)
        expect(nodes[0].name).toBe("App")
    })

    test("extracts testID from host components", () => {
        const root = mockFiber({
            tag: FiberTag.HostRoot,
            child: mockFiber({
                tag: FiberTag.HostComponent,
                type: "magerie-box",
                memoizedProps: { testID: "my-view", style: {} },
            }),
        })

        const nodes = walkFiberTree(root)
        expect(nodes[0].testID).toBe("my-view")
    })

    test("extracts text content from HostText", () => {
        const root = mockFiber({
            tag: FiberTag.HostRoot,
            child: mockFiber({
                tag: FiberTag.HostText,
                type: null,
                memoizedProps: "Hello World" as any,
            }),
        })

        const nodes = walkFiberTree(root)
        expect(nodes[0].textContent).toBe("Hello World")
    })

    test("computes hasChildren correctly", () => {
        const grandchild = mockFiber({
            tag: FiberTag.HostComponent,
            type: "magerie-label",
        })
        const child = mockFiber({
            tag: FiberTag.HostComponent,
            type: "magerie-box",
            child: grandchild,
        })
        const root = mockFiber({
            tag: FiberTag.HostRoot,
            child: child,
        })

        const nodes = walkFiberTree(root)
        expect(nodes[0].hasChildren).toBe(true)
        expect(nodes[1].hasChildren).toBe(false)
    })
})

// Tree Filtering

describe("Devtools - filterTreeNodes", () => {
    const nodes: TreeNode[] = [
        { id: 0, name: "App", depth: 0, hasChildren: true, key: null, testID: null, textContent: null, props: {}, hooks: [], nativeElement: null, fiberTag: FiberTag.FunctionComponent, source: null },
        { id: 1, name: "Header", depth: 1, hasChildren: false, key: null, testID: "header", textContent: null, props: {}, hooks: [], nativeElement: null, fiberTag: FiberTag.FunctionComponent, source: null },
        { id: 2, name: "View", depth: 1, hasChildren: true, key: null, testID: null, textContent: null, props: {}, hooks: [], nativeElement: null, fiberTag: FiberTag.HostComponent, source: null },
        { id: 3, name: "#text", depth: 2, hasChildren: false, key: null, testID: null, textContent: "Hello", props: null, hooks: [], nativeElement: null, fiberTag: FiberTag.HostText, source: null },
    ]

    test("returns all nodes for empty query", () => {
        expect(filterTreeNodes(nodes, "")).toEqual(nodes)
        expect(filterTreeNodes(nodes, "  ")).toEqual(nodes)
    })

    test("filters by component name", () => {
        const result = filterTreeNodes(nodes, "Header")
        expect(result.some(n => n.name === "Header")).toBe(true)
        expect(result.some(n => n.name === "App")).toBe(true) // ancestor preserved
    })

    test("filters by testID", () => {
        const result = filterTreeNodes(nodes, "header")
        expect(result.some(n => n.testID === "header")).toBe(true)
    })

    test("filters by text content", () => {
        const result = filterTreeNodes(nodes, "Hello")
        expect(result.some(n => n.textContent === "Hello")).toBe(true)
    })

    test("is case insensitive", () => {
        const result = filterTreeNodes(nodes, "app")
        expect(result.some(n => n.name === "App")).toBe(true)
    })
})

// Visible Nodes (collapse/expand)

describe("Devtools - getVisibleNodes", () => {
    const nodes: TreeNode[] = [
        { id: 0, name: "Root", depth: 0, hasChildren: true, key: null, testID: null, textContent: null, props: {}, hooks: [], nativeElement: null, fiberTag: FiberTag.FunctionComponent, source: null },
        { id: 1, name: "Child1", depth: 1, hasChildren: true, key: null, testID: null, textContent: null, props: {}, hooks: [], nativeElement: null, fiberTag: FiberTag.FunctionComponent, source: null },
        { id: 2, name: "Grandchild", depth: 2, hasChildren: false, key: null, testID: null, textContent: null, props: {}, hooks: [], nativeElement: null, fiberTag: FiberTag.FunctionComponent, source: null },
        { id: 3, name: "Child2", depth: 1, hasChildren: false, key: null, testID: null, textContent: null, props: {}, hooks: [], nativeElement: null, fiberTag: FiberTag.FunctionComponent, source: null },
    ]

    test("shows all nodes when everything is expanded", () => {
        const expanded = new Set([0, 1])
        const visible = getVisibleNodes(nodes, expanded)
        expect(visible.length).toBe(4)
    })

    test("hides children of collapsed nodes", () => {
        const expanded = new Set([0])
        const visible = getVisibleNodes(nodes, expanded)
        expect(visible.length).toBe(3)
        expect(visible.map(n => n.name)).toEqual(["Root", "Child1", "Child2"])
    })

    test("hides entire subtree when root is collapsed", () => {
        const expanded = new Set<number>()
        const visible = getVisibleNodes(nodes, expanded)
        expect(visible.length).toBe(1)
        expect(visible[0].name).toBe("Root")
    })
})

// Fiber Root Access

describe("Devtools - getFiberRoot", () => {
    test("returns a fiber root after mounting", () => {
        mountTestHarness(
            <View testID="devtools-test-root">
                <Text>Hello</Text>
            </View>
        )

        const root = getFiberRoot() as FiberNode | null
        expect(root != null).toBe(true)
        expect(root!.tag).toBe(FiberTag.HostRoot)
    })

    test("walking the live fiber tree finds mounted elements by testID", () => {
        mountTestHarness(
            <View testID="live-root">
                <View testID="live-child">
                    <Text>Content</Text>
                </View>
            </View>
        )

        const root = getFiberRoot() as FiberNode | null
        expect(root != null).toBe(true)

        const nodes = walkFiberTree(root!)

        // Should find Views with testIDs
        const liveRoot = nodes.find(n => n.testID === "live-root")
        expect(liveRoot != null).toBe(true)
        expect(liveRoot!.name).toBe("View")

        const liveChild = nodes.find(n => n.testID === "live-child")
        expect(liveChild != null).toBe(true)

        // Text component passes text as a prop to magerie-label, not as React children.
        // So we find the Text host element (magerie-label) with text in its props.
        const textEl = nodes.find(n => n.name === "Text" && n.fiberTag === FiberTag.HostComponent)
        expect(textEl != null).toBe(true)
        expect((textEl!.props as any)?.text).toBe("Content")
    })
})

// Live Fiber Tree Integration

describe("Devtools - live fiber tree with hooks", () => {
    test("decodes useState hooks from live components", () => {
        function Counter() {
            const [count] = React.useState(42)
            return <View testID="counter"><Text>{String(count)}</Text></View>
        }
        ;(Counter as any).displayName = "Counter"
        mountTestHarness(<Counter />)

        const root = getFiberRoot() as FiberNode | null
        expect(root != null).toBe(true)

        const nodes = walkFiberTree(root!)
        const counter = nodes.find(n => n.name === "Counter")
        expect(counter != null).toBe(true)
        expect(counter!.hooks.length).toBeGreaterThan(0)
        expect(counter!.hooks[0].type).toBe("state")
        expect(counter!.hooks[0].value).toBe(42)
    })

    test("decodes useRef hooks from live components", () => {
        function RefComp() {
            const ref = React.useRef("hello")
            return <View testID="ref-comp"><Text>{ref.current}</Text></View>
        }
        ;(RefComp as any).displayName = "RefComp"
        mountTestHarness(<RefComp />)

        const root = getFiberRoot() as FiberNode | null
        const nodes = walkFiberTree(root!)
        const comp = nodes.find(n => n.name === "RefComp")
        expect(comp != null).toBe(true)

        const refHook = comp!.hooks.find(h => h.type === "ref")
        expect(refHook != null).toBe(true)
        expect(refHook!.value).toBe("hello")
    })

    test("tree depth reflects component nesting", () => {
        function Outer() {
            return <View testID="outer"><Inner /></View>
        }
        ;(Outer as any).displayName = "Outer"
        function Inner() {
            return <View testID="inner"><Text>Leaf</Text></View>
        }
        ;(Inner as any).displayName = "Inner"
        mountTestHarness(<Outer />)

        const root = getFiberRoot() as FiberNode | null
        const nodes = walkFiberTree(root!)

        const outer = nodes.find(n => n.name === "Outer")
        const inner = nodes.find(n => n.name === "Inner")
        expect(outer != null).toBe(true)
        expect(inner != null).toBe(true)
        expect(inner!.depth).toBeGreaterThan(outer!.depth)
    })
})
