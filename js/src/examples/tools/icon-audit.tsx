// Icon Audit — Visual comparison of all registered icons
// Run: ./run.sh icon-audit

import React from "react"
import { createApp, View, Text, ScrollView, Icon, registerAppIcons, registerUiIcons } from "magerie-react"

// Register all icon bundles
registerAppIcons()
registerUiIcons()

function IconCard({ name, label, size, color }: {
    name: string
    label?: string
    size?: number
    color?: string
}) {
    return (
        <View style={{
            alignItems: "center",
            gap: 6,
            padding: 10,
            backgroundColor: "rgba(255,255,255,0.05)",
            borderRadius: 8,
            width: 90,
        }}>
            <View style={{
                width: 40,
                height: 40,
                justifyContent: "center",
                alignItems: "center",
                backgroundColor: "rgba(255,255,255,0.03)",
                borderRadius: 6,
            }}>
                <Icon name={name} size={size ?? 24} color={color ?? "#ccc"} />
            </View>
            <Text style={{ color: "#888", fontSize: 9 }}>
                {label ?? name}
            </Text>
        </View>
    )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <View style={{ gap: 10 }}>
            <Text style={{ color: "#aaa", fontSize: 13, fontWeight: "semibold" }}>{title}</Text>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                {children}
            </View>
        </View>
    )
}

function App() {
    return (
        <ScrollView style={{ flex: 1, backgroundColor: "#1a1a2e" }}>
        <View style={{ padding: 40, gap: 28 }}>
            <Text style={{ color: "#fff", fontSize: 20, fontWeight: "bold" }}>
                Icon Audit - All Registered Icons
            </Text>
            <Text style={{ color: "#888", fontSize: 12 }}>
                Visual check: every icon should render clearly. Compare against the running app.
            </Text>

            <Section title="App Icons (activity bar)">
                <IconCard name="app-files" color="#e8a838" />
                <IconCard name="app-settings" color="#b8b8c8" />
                <IconCard name="app-keyboard" color="#b8b8c8" />
            </Section>

            <Section title="Explorer Icons">
                <IconCard name="explorer-file" color="#b8b8c8" />
                <IconCard name="explorer-file-image" color="#b8b8c8" />
                <IconCard name="explorer-folder" color="#e8a838" />
                <IconCard name="explorer-folder-open" color="#e8a838" />
                <IconCard name="explorer-chevron-right" label="chevron-right" color="#888" size={16} />
                <IconCard name="explorer-chevron-down" label="chevron-down" color="#888" size={16} />
            </Section>

            <Section title="UI Icons - Migrated from inline Path">
                <IconCard name="ui-sidebar" label="sidebar" color="#b8b8c8" size={16} />
                <IconCard name="ui-brush" label="brush" color="#b8b8c8" size={16} />
                <IconCard name="ui-playback" label="playback" color="#b8b8c8" size={16} />
                <IconCard name="ui-select" label="select" color="#b8b8c8" size={16} />
                <IconCard name="ui-play" label="play" color="#fff" size={16} />
                <IconCard name="ui-pause" label="pause" color="#fff" size={16} />
                <IconCard name="ui-skip-back" label="skip-back" color="#888" size={16} />
            </Section>

            <Section title="UI Icons - Image Node">
                <IconCard name="ui-flip-h" label="flip-h" color="#ccc" size={16} />
                <IconCard name="ui-flip-v" label="flip-v" color="#ccc" size={16} />
                <IconCard name="ui-rotate-cw" label="rotate-cw" color="#ccc" size={16} />
                <IconCard name="ui-lock" label="lock" color="#ccc" size={16} />
                <IconCard name="ui-unlock" label="unlock" color="#ccc" size={16} />
            </Section>

            <Section title="UI Icons - Misc">
                <IconCard name="ui-check" label="check" color="#fff" size={16} />
            </Section>

            <Section title="At actual usage sizes (14px - toolbar)">
                <IconCard name="ui-sidebar" label="sidebar 14" size={14} color="#b8b8c8" />
                <IconCard name="ui-brush" label="brush 14" size={14} color="#b8b8c8" />
                <IconCard name="ui-playback" label="playback 14" size={14} color="#b8b8c8" />
                <IconCard name="ui-select" label="select 14" size={14} color="#b8b8c8" />
                <IconCard name="ui-play" label="play 14" size={14} color="#fff" />
                <IconCard name="ui-pause" label="pause 14" size={14} color="#fff" />
                <IconCard name="ui-skip-back" label="skip-back 14" size={14} color="#888" />
            </Section>

            <Section title="At actual usage sizes (12px - control bar)">
                <IconCard name="ui-flip-h" label="flip-h 12" size={12} color="#ccc" />
                <IconCard name="ui-flip-v" label="flip-v 12" size={12} color="#ccc" />
                <IconCard name="ui-rotate-cw" label="rotate-cw 12" size={12} color="#ccc" />
                <IconCard name="ui-lock" label="lock 12" size={12} color="#ccc" />
                <IconCard name="ui-unlock" label="unlock 12" size={12} color="#ccc" />
            </Section>

            <Section title="At actual usage size (10px - checkbox)">
                <IconCard name="ui-check" label="check 10" size={10} color="#fff" />
            </Section>
        </View>
        </ScrollView>
    )
}

createApp(<App />, { nativeTitlebar: true })
