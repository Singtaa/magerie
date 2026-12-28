// Animation Demo - CSS-like Transitions Example
import { useState } from "react"
import { createApp, View, Text, StyleSheet, useAnimation, springs } from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        flexDirection: "column",
        padding: 40,
        gap: 30,
    },
    title: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
        marginBottom: 20,
    },
    section: {
        flexDirection: "column",
        gap: 10,
    },
    sectionTitle: {
        fontSize: 14,
        fontWeight: "semibold",
        color: "#888888",
    },
    row: {
        flexDirection: "row",
        gap: 20,
    },
})

// Button that animates on hover/press with spring physics
function SpringButton({ label, onPress }: { label: string; onPress?: () => void }) {
    const [isHovered, setIsHovered] = useState(false)
    const [isPressed, setIsPressed] = useState(false)

    return (
        <View
            style={{
                backgroundColor: isPressed ? "#c73e54" : isHovered ? "#ff6b6b" : "#e94560",
                paddingHorizontal: 24,
                paddingVertical: 12,
                borderRadius: 8,
                transform: [{ scale: isPressed ? 0.95 : isHovered ? 1.05 : 1 }],
                transition: "spring",
            }}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => { setIsHovered(false); setIsPressed(false) }}
            onPointerDown={() => setIsPressed(true)}
            onPointerUp={() => setIsPressed(false)}
            onPress={onPress}
        >
            <Text style={{ fontSize: 14, fontWeight: "semibold", color: "#ffffff" }}>
                {label}
            </Text>
        </View>
    )
}

// Button with timing-based transitions
function TimingButton({ label, duration = 200 }: { label: string; duration?: number }) {
    const [isHovered, setIsHovered] = useState(false)
    const [isPressed, setIsPressed] = useState(false)

    return (
        <View
            style={{
                backgroundColor: isPressed ? "#1a5276" : isHovered ? "#2980b9" : "#3498db",
                paddingHorizontal: 24,
                paddingVertical: 12,
                borderRadius: 8,
                opacity: isHovered ? 1 : 0.85,
                transform: [{ scale: isPressed ? 0.97 : 1 }],
                transition: `backgroundColor ${duration}ms ease-out, opacity ${duration}ms ease-out, transform ${duration}ms ease-out`,
            }}
            onPointerEnter={() => setIsHovered(true)}
            onPointerLeave={() => { setIsHovered(false); setIsPressed(false) }}
            onPointerDown={() => setIsPressed(true)}
            onPointerUp={() => setIsPressed(false)}
        >
            <Text style={{ fontSize: 14, fontWeight: "semibold", color: "#ffffff" }}>
                {label}
            </Text>
        </View>
    )
}

// Card that expands on click (uses scale for smooth animation)
function ExpandableCard() {
    const [isExpanded, setIsExpanded] = useState(false)

    return (
        <View
            style={{
                backgroundColor: isExpanded ? "#27ae60" : "#2ecc71",
                width: 200,
                height: 80,
                borderRadius: isExpanded ? 16 : 8,
                padding: 16,
                justifyContent: "center",
                alignItems: "center",
                transform: [{ scale: isExpanded ? 1.3 : 1 }],
                transition: "spring",
            }}
            onPress={() => setIsExpanded(!isExpanded)}
        >
            <Text style={{ fontSize: 16, fontWeight: "bold", color: "#ffffff" }}>
                {isExpanded ? "Collapse" : "Expand"}
            </Text>
        </View>
    )
}

// Color cycling demo
function ColorCycler() {
    const [colorIndex, setColorIndex] = useState(0)
    const colors = ["#e74c3c", "#f39c12", "#27ae60", "#3498db", "#9b59b6"]

    return (
        <View
            style={{
                backgroundColor: colors[colorIndex],
                width: 120,
                height: 80,
                borderRadius: 12,
                justifyContent: "center",
                alignItems: "center",
                transition: "backgroundColor 400ms easeInOut",
            }}
            onPress={() => setColorIndex((colorIndex + 1) % colors.length)}
        >
            <Text style={{ fontSize: 12, fontWeight: "bold", color: "#ffffff" }}>
                Tap me!
            </Text>
        </View>
    )
}

function TransformDemo() {
    const [rotation, setRotation] = useState(0)

    return (
        <View
            style={{
                backgroundColor: "#9b59b6",
                width: 80,
                height: 80,
                borderRadius: 8,
                justifyContent: "center",
                alignItems: "center",
                transform: [{ rotate: `${rotation}deg` }],
                transition: "spring",
            }}
            onPress={() => setRotation(rotation + 90)}
        >
            <Text style={{ fontSize: 12, fontWeight: "bold", color: "#ffffff" }}>
                Rotate
            </Text>
        </View>
    )
}

// useAnimation hook demo
function UseAnimationDemo() {
    const [isActive, setIsActive] = useState(false)

    // Use the useAnimation hook for declarative animated styles
    const animStyle = useAnimation({
        opacity: isActive ? 1 : 0.6,
        scale: isActive ? 1.15 : 1,
        backgroundColor: isActive ? "#f1c40f" : "#f39c12",
        borderRadius: isActive ? 20 : 8,
    }, { type: 'spring', preset: 'bouncy' })

    return (
        <View
            style={[{
                width: 100,
                height: 80,
                justifyContent: "center",
                alignItems: "center",
            }, animStyle]}
            onPress={() => setIsActive(!isActive)}
        >
            <Text style={{ fontSize: 10, fontWeight: "bold", color: "#ffffff" }}>
                useAnimation
            </Text>
        </View>
    )
}

function AnimationDemo() {
    const [clickCount, setClickCount] = useState(0)

    return (
        <View style={styles.container}>
            <Text style={styles.title}>Animation & Transitions Demo</Text>

            {/* Spring Buttons */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Spring Physics (hover & press)</Text>
                <View style={styles.row}>
                    <SpringButton
                        label={`Clicked ${clickCount}x`}
                        onPress={() => setClickCount(c => c + 1)}
                    />
                    <SpringButton label="Spring Button" />
                </View>
            </View>

            {/* Timing Buttons */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Timing-based Transitions</Text>
                <View style={styles.row}>
                    <TimingButton label="200ms" duration={200} />
                    <TimingButton label="400ms" duration={400} />
                    <TimingButton label="600ms" duration={600} />
                </View>
            </View>

            {/* Interactive Demos */}
            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Interactive Demos</Text>
                <View style={styles.row}>
                    <ExpandableCard />
                    <ColorCycler />
                    <TransformDemo />
                    <UseAnimationDemo />
                </View>
            </View>
        </View>
    )
}

createApp(<AnimationDemo />, { nativeTitlebar: true })
