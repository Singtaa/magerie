// MarkdownRenderer Tests
// Parses a subset of Markdown (headings, paragraphs, code blocks, lists,
// blockquotes, rules, inline bold/italic/code/links) into React elements.

import React from "react"
import {
    describe,
    test,
    expect,
    expectElement,
    mountTestHarness,
    elementExists,
} from "./framework"
import { MarkdownRenderer } from "../src/components"

// Helper: walk the element tree under a root testID and return the
// concatenated text content from every Text node. Lets us verify that
// parsed markdown content actually made it into the render output even
// though the component doesn't set per-block testIDs.
function textContentOf(rootTestId: string): string {
    type Snapshot = { type?: string; text?: string; children?: Snapshot[] }
    const root = magerie.findElementByTestId(rootTestId) as unknown as { getComputedLayout?: unknown }
    if (!root) return ""
    const tree = magerie.snapshotElementTree() as Snapshot

    function findNode(n: Snapshot, tid: string): Snapshot | null {
        if ((n as { testId?: string }).testId === tid) return n
        for (const c of n.children ?? []) {
            const f = findNode(c, tid)
            if (f) return f
        }
        return null
    }
    function collectText(n: Snapshot, out: string[]): void {
        if (n.text) out.push(n.text)
        for (const c of n.children ?? []) collectText(c, out)
    }

    const node = findNode(tree, rootTestId)
    if (!node) return ""
    const out: string[] = []
    collectText(node, out)
    return out.join(" ")
}

describe("MarkdownRenderer: basic blocks", () => {
    test("renders plain paragraph text", () => {
        mountTestHarness(
            <MarkdownRenderer testID="md" markdown="Hello world" />
        )
        expectElement("md").toBeVisible()
        expect(textContentOf("md")).toContain("Hello world")
    })

    test("renders multiple headings at different levels", () => {
        const md = "# H1 Title\n\n## H2 Subtitle\n\n### H3 Section"
        mountTestHarness(<MarkdownRenderer testID="md-headings" markdown={md} />)
        const text = textContentOf("md-headings")
        expect(text).toContain("H1 Title")
        expect(text).toContain("H2 Subtitle")
        expect(text).toContain("H3 Section")
    })

    test("renders a fenced code block", () => {
        const md = "```javascript\nconst x = 42\n```"
        mountTestHarness(<MarkdownRenderer testID="md-code" markdown={md} />)
        expect(textContentOf("md-code")).toContain("const x = 42")
    })

    test("renders a bullet list with all items", () => {
        const md = "- apple\n- banana\n- cherry"
        mountTestHarness(<MarkdownRenderer testID="md-bullets" markdown={md} />)
        const text = textContentOf("md-bullets")
        expect(text).toContain("apple")
        expect(text).toContain("banana")
        expect(text).toContain("cherry")
    })

    test("renders an ordered list with all items", () => {
        const md = "1. first\n2. second\n3. third"
        mountTestHarness(<MarkdownRenderer testID="md-ordered" markdown={md} />)
        const text = textContentOf("md-ordered")
        expect(text).toContain("first")
        expect(text).toContain("second")
        expect(text).toContain("third")
    })

    test("renders a blockquote", () => {
        mountTestHarness(
            <MarkdownRenderer testID="md-quote" markdown="> a quoted sentence" />
        )
        expect(textContentOf("md-quote")).toContain("a quoted sentence")
    })
})

describe("MarkdownRenderer: inline formatting", () => {
    test("bold text appears in output", () => {
        mountTestHarness(
            <MarkdownRenderer testID="md-bold" markdown="This is **bold**." />
        )
        expect(textContentOf("md-bold")).toContain("bold")
    })

    test("italic text appears in output", () => {
        mountTestHarness(
            <MarkdownRenderer testID="md-italic" markdown="This is *italic*." />
        )
        expect(textContentOf("md-italic")).toContain("italic")
    })

    test("inline code appears in output", () => {
        mountTestHarness(
            <MarkdownRenderer testID="md-inline-code" markdown="Use `const` for constants." />
        )
        expect(textContentOf("md-inline-code")).toContain("const")
    })
})

describe("MarkdownRenderer: edge cases", () => {
    test("empty markdown renders without error", () => {
        mountTestHarness(<MarkdownRenderer testID="md-empty" markdown="" />)
        // Empty input collapses to zero-size — just verify the element exists
        // and didn't throw during parse.
        expect(elementExists("md-empty")).toBe(true)
    })

    test("horizontal rule does not crash", () => {
        mountTestHarness(
            <MarkdownRenderer testID="md-hr" markdown="above\n\n---\n\nbelow" />
        )
        const text = textContentOf("md-hr")
        expect(text).toContain("above")
        expect(text).toContain("below")
    })

    test("mixed block types in one document", () => {
        const md = [
            "# Title",
            "",
            "paragraph one",
            "",
            "- item a",
            "- item b",
            "",
            "> quote",
            "",
            "```",
            "code",
            "```",
        ].join("\n")
        mountTestHarness(<MarkdownRenderer testID="md-mixed" markdown={md} />)
        const text = textContentOf("md-mixed")
        expect(text).toContain("Title")
        expect(text).toContain("paragraph one")
        expect(text).toContain("item a")
        expect(text).toContain("quote")
        expect(text).toContain("code")
    })

    test("very long markdown does not crash rendering", () => {
        const md = Array.from({ length: 50 }, (_, i) => `- item ${i}`).join("\n")
        mountTestHarness(<MarkdownRenderer testID="md-long" markdown={md} />)
        expectElement("md-long").toBeVisible()
    })
})
