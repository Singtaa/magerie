import React from "react"
import { createApp, View, Text, Icon, registerIcons } from "magerie-react"

// These now work natively — no manual path conversion needed!
registerIcons({
    "search": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    "eye": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
    "square": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>',
    "activity": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22,12 18,12 15,21 9,3 6,12 2,12"/></svg>',
    "star": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>',
    "target": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>',
    "heart": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
    "alert-circle": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
    "check-square": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9,11 12,14 22,4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
    "crosshair": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="22" y1="12" x2="18" y2="12"/><line x1="6" y1="12" x2="2" y2="12"/><line x1="12" y1="6" x2="12" y2="2"/><line x1="12" y1="22" x2="12" y2="18"/></svg>',
    "layers": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12,2 2,7 12,12 22,7"/><polyline points="2,17 12,22 22,17"/><polyline points="2,12 12,17 22,12"/></svg>',
    "mixed-colors": '<svg viewBox="0 0 24 24"><circle cx="8" cy="12" r="5" fill="currentColor"/><circle cx="16" cy="12" r="5" fill="#e74c3c"/></svg>',
})

function IconCard({ name, color }: { name: string; color: string }) {
    return (
        <View style={{
            alignItems: "center",
            gap: 6,
            padding: 12,
            backgroundColor: "rgba(255,255,255,0.05)",
            borderRadius: 8,
            width: 80,
        }}>
            <Icon name={name} size={28} color={color} />
            <Text style={{ color: "#999", fontSize: 10 }}>{name}</Text>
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
        <View style={{ padding: 40, gap: 24, backgroundColor: "#1a1a2e" }}>
            <Text style={{ color: "#fff", fontSize: 20, fontWeight: "bold" }}>
                SVG Primitives Test
            </Text>
            <Text style={{ color: "#888", fontSize: 12 }}>
                All icons below use native circle, rect, line, polyline, polygon elements
            </Text>

            <Section title="Shape Primitives">
                <IconCard name="search" color="#e8a838" />
                <IconCard name="target" color="#3498db" />
                <IconCard name="square" color="#2ecc71" />
                <IconCard name="activity" color="#e74c3c" />
                <IconCard name="star" color="#f1c40f" />
            </Section>

            <Section title="Mixed Elements (path + shapes)">
                <IconCard name="eye" color="#9b59b6" />
                <IconCard name="alert-circle" color="#e67e22" />
                <IconCard name="check-square" color="#2ecc71" />
                <IconCard name="crosshair" color="#1abc9c" />
                <IconCard name="layers" color="#3498db" />
            </Section>

            <Section title="Other">
                <IconCard name="heart" color="#e74c3c" />
                <IconCard name="mixed-colors" color="#3498db" />
            </Section>
        </View>
    )
}

createApp(<App />, { nativeTitlebar: true })
