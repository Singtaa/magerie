// Native Icon System Example
// Tests the new native IconRegistry and IconElement

import React from "react"
import { createApp, View, Text, Icon, registerIcons } from "magerie-react"

// Register some test icons at startup
registerIcons({
    // Simple chevron icon
    "chevron-right": `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M9 18l6-6-6-6"/>
    </svg>`,

    // Folder icon
    "folder": `<svg viewBox="0 0 24 24" fill="currentColor">
        <path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/>
    </svg>`,

    // File icon
    "file": `<svg viewBox="0 0 24 24" fill="currentColor">
        <path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/>
    </svg>`,

    // TypeScript icon (simplified)
    "file-ts": `<svg viewBox="0 0 24 24">
        <rect x="2" y="2" width="20" height="20" rx="2" fill="#3178c6"/>
        <path d="M15 8h-3v8h-2V8H7V6h8v2z" fill="white"/>
    </svg>`,

    // Plus icon
    "plus": `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 5v14M5 12h14"/>
    </svg>`,
})

function App() {
    return (
        <View style={{
            flex: 1,
            backgroundColor: "#1a1a2e",
            padding: 40,
            gap: 30,
        }}>
            <Text style={{ color: "#fff", fontSize: 24, fontWeight: 700 }}>
                Native Icon System
            </Text>

            <Text style={{ color: "#aaa", fontSize: 14 }}>
                Icons are registered once at startup and rendered natively via IconElement.
                No JS parsing overhead at render time.
            </Text>

            {/* Basic icons */}
            <View style={{ gap: 20 }}>
                <Text style={{ color: "#888", fontSize: 12 }}>Basic Icons (24px default)</Text>
                <View style={{ flexDirection: "row", gap: 16 }}>
                    <Icon name="chevron-right" color="#fff" />
                    <Icon name="folder" color="#f1c40f" />
                    <Icon name="file" color="#ecf0f1" />
                    <Icon name="file-ts" />
                    <Icon name="plus" color="#2ecc71" />
                </View>
            </View>

            {/* Different sizes */}
            <View style={{ gap: 20 }}>
                <Text style={{ color: "#888", fontSize: 12 }}>Different Sizes</Text>
                <View style={{ flexDirection: "row", gap: 16, alignItems: "center" }}>
                    <Icon name="folder" size={12} color="#f1c40f" />
                    <Icon name="folder" size={16} color="#f1c40f" />
                    <Icon name="folder" size={24} color="#f1c40f" />
                    <Icon name="folder" size={32} color="#f1c40f" />
                    <Icon name="folder" size={48} color="#f1c40f" />
                    <Icon name="folder" size={64} color="#f1c40f" />
                </View>
            </View>

            {/* Color variations */}
            <View style={{ gap: 20 }}>
                <Text style={{ color: "#888", fontSize: 12 }}>Color Variations (currentColor support)</Text>
                <View style={{ flexDirection: "row", gap: 16 }}>
                    <Icon name="plus" size={32} color="#e74c3c" />
                    <Icon name="plus" size={32} color="#f1c40f" />
                    <Icon name="plus" size={32} color="#2ecc71" />
                    <Icon name="plus" size={32} color="#3498db" />
                    <Icon name="plus" size={32} color="#9b59b6" />
                </View>
            </View>

            {/* File tree simulation */}
            <View style={{ gap: 20 }}>
                <Text style={{ color: "#888", fontSize: 12 }}>File Tree Example</Text>
                <View style={{ gap: 4, paddingLeft: 8 }}>
                    <FileItem name="src" isFolder />
                    <FileItem name="index.tsx" indent={1} iconColor="#3178c6" />
                    <FileItem name="App.tsx" indent={1} iconColor="#3178c6" />
                    <FileItem name="components" isFolder indent={1} />
                    <FileItem name="Button.tsx" indent={2} iconColor="#3178c6" />
                    <FileItem name="package.json" iconColor="#8bc34a" />
                    <FileItem name="README.md" iconColor="#ecf0f1" />
                </View>
            </View>
        </View>
    )
}

function FileItem({
    name,
    isFolder = false,
    indent = 0,
    iconColor = "#ecf0f1"
}: {
    name: string
    isFolder?: boolean
    indent?: number
    iconColor?: string
}) {
    return (
        <View style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: indent * 16
        }}>
            <Icon
                name={isFolder ? "folder" : "file"}
                size={16}
                color={isFolder ? "#f1c40f" : iconColor}
            />
            <Text style={{ color: "#fff", fontSize: 13 }}>{name}</Text>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
