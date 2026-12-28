// StyledTextEdit Demo — syntax highlighting and markdown WYSIWYG

import React, { useState } from "react"
import { View, Text, Pressable, createApp } from "magerie-react"
import { ThemeProvider, useColors } from "../../theme"
import { StyledTextEdit } from "../../components/styled-text-edit"
import { createCodeTokenizer, createMarkdownTokenizer, getLanguage } from "../../tokenizers"
import type { Tokenizer } from "../../tokenizers"

const JS_SAMPLE = `// JavaScript syntax highlighting
const greeting = "Hello, World!"
const numbers = [1, 2, 3, 4, 5]

/* Multi-line
   comment block */
function fibonacci(n) {
    if (n <= 1) return n
    return fibonacci(n - 1) + fibonacci(n - 2)
}

class Shape {
    constructor(name, sides) {
        this.name = name
        this.sides = sides
    }

    describe() {
        return \`\${this.name} has \${this.sides} sides\`
    }
}

const result = fibonacci(10)
console.log("Result:", result)
`

const SL_SAMPLE = `// SL, the OneJS shader language
uniform float speed = 1;
uniform float4 tint = #3399ff;
texture2D photo;

float4 main() {
    float wave = sin(uv.x * 12 + time * speed) * 0.5 + 0.5;
    float4 c = tex2D(photo, uv);
    return lerp(c, tint, wave * 0.3);
}
`

const MARKDOWN_SAMPLE = `# StyledTextEdit Demo

This is a **semi-WYSIWYG** markdown editor. Markers are *dimmed* and content is styled.

## Features

Here's some \`inline code\` within text. And **bold text** mixed with *italic*.

### Fenced Code Blocks

\`\`\`js
const x = 42
function hello(name) {
    return "Hello, " + name
}
\`\`\`

> Blockquotes are rendered in italic with a background tint.

Regular paragraph text continues here with ~~strikethrough~~ support.
`

const PYTHON_SAMPLE = `# Python syntax highlighting
import numpy as np
from typing import List, Optional

@property
def fibonacci(n: int) -> int:
    """Calculate fibonacci number."""
    if n <= 1:
        return n
    return fibonacci(n - 1) + fibonacci(n - 2)

class DataProcessor:
    def __init__(self, data: List[float]):
        self.data = data
        self.processed = None

    def normalize(self) -> None:
        arr = np.array(self.data)
        self.processed = (arr - arr.min()) / (arr.max() - arr.min())

result = fibonacci(10)
print(f"Result: {result}")
`

type Mode = "javascript" | "sl" | "python" | "markdown" | "plain"

const MODE_CONFIG: Record<Mode, { label: string; sample: string; tokenizer: Tokenizer | null }> = {
    javascript: {
        label: "JavaScript",
        sample: JS_SAMPLE,
        tokenizer: createCodeTokenizer(getLanguage("javascript")!),
    },
    sl: {
        label: "SL",
        sample: SL_SAMPLE,
        tokenizer: createCodeTokenizer(getLanguage("sl")!),
    },
    python: {
        label: "Python",
        sample: PYTHON_SAMPLE,
        tokenizer: createCodeTokenizer(getLanguage("python")!),
    },
    markdown: {
        label: "Markdown",
        sample: MARKDOWN_SAMPLE,
        tokenizer: createMarkdownTokenizer(),
    },
    plain: {
        label: "Plain Text",
        sample: "Hello, World!\n\nThis is plain text with no syntax highlighting.\nType here to test editing.",
        tokenizer: null,
    },
}

function ModeButton({ mode, active, onPress }: { mode: Mode; active: boolean; onPress: () => void }) {
    const colors = useColors()
    return (
        <Pressable
            onPress={onPress}
            style={{
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: 4,
                backgroundColor: active ? colors.accent : "rgba(255,255,255,0.08)",
                marginRight: 6,
            }}
        >
            <Text style={{
                color: active ? "#fff" : colors.textMuted,
                fontSize: 12,
                fontWeight: active ? "semibold" : "normal",
            }}>
                {MODE_CONFIG[mode].label}
            </Text>
        </Pressable>
    )
}

function Demo() {
    const colors = useColors()
    const [mode, setMode] = useState<Mode>("javascript")
    const [values, setValues] = useState<Record<Mode, string>>({
        javascript: JS_SAMPLE,
        sl: SL_SAMPLE,
        python: PYTHON_SAMPLE,
        markdown: MARKDOWN_SAMPLE,
        plain: "Hello, World!\n\nPlain text editor.\nType here.",
    })

    const config = MODE_CONFIG[mode]

    return (
        <View style={{ flex: 1, backgroundColor: colors.background }}>
            {/* Toolbar */}
            <View style={{
                flexDirection: "row",
                alignItems: "center",
                padding: 8,
                paddingHorizontal: 12,
                backgroundColor: "rgba(255,255,255,0.04)",
            }}>
                <Text style={{ color: colors.text, fontSize: 13, fontWeight: "semibold", marginRight: 16 }}>
                    StyledTextEdit
                </Text>
                {(Object.keys(MODE_CONFIG) as Mode[]).map(m => (
                    <ModeButton key={m} mode={m} active={m === mode} onPress={() => setMode(m)} />
                ))}
            </View>

            {/* Editor */}
            <StyledTextEdit
                value={values[mode]}
                tokenizer={config.tokenizer}
                onAction={(action) => {
                    if (action.type === "change") {
                        setValues(prev => ({ ...prev, [mode]: action.text }))
                    }
                }}
                testID="demo-editor"
            />
        </View>
    )
}

createApp(
    <ThemeProvider>
        <Demo />
    </ThemeProvider>,
    { nativeTitlebar: true }
)
