// Minimal scroll stress test - isolate crash cause
// Tests: many children + scroll callback + forceUpdate

import { useState, useCallback, useRef } from "react"
import { createApp, View, Text, StyleSheet } from "magerie-react"
import type { ScrollEvent } from "magerie-react"

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: "#1a1a2e",
        padding: 20,
    },
    header: {
        marginBottom: 20,
    },
    title: {
        fontSize: 24,
        fontWeight: "bold",
        color: "#ffffff",
    },
    scrollArea: {
        flex: 1,
        backgroundColor: "#16213e",
        borderRadius: 12,
        overflow: "hidden",
    },
    content: {
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
    },
    item: {
        height: 50,
        paddingHorizontal: 16,
        justifyContent: "center",
        borderColor: "#2a2a4a",
    },
    itemText: {
        fontSize: 14,
        color: "#ffffff",
    },
    stats: {
        fontSize: 12,
        color: "#4ecdc4",
        marginTop: 8,
    },
})

// Generate N items
const ITEM_COUNT = 100
const ITEM_HEIGHT = 50

function ScrollStressTest() {
    const scrollYRef = useRef(0)
    const [renderCount, setRenderCount] = useState(0)

    const handleScroll = useCallback((event: ScrollEvent) => {
        // Update scroll position
        scrollYRef.current = Math.max(0, scrollYRef.current - event.deltaY)
        const maxScroll = ITEM_COUNT * ITEM_HEIGHT - 400 // approx viewport
        scrollYRef.current = Math.min(scrollYRef.current, maxScroll)

        // Trigger re-render
        setRenderCount(n => n + 1)
    }, [])

    // Create items array once (stable reference)
    const items = Array.from({ length: ITEM_COUNT }, (_, i) => i)

    return (
        <View style={styles.container}>
            <View style={styles.header}>
                <Text style={styles.title}>Scroll Stress Test</Text>
                <Text style={styles.stats}>
                    Renders: {renderCount} | Scroll: {Math.round(scrollYRef.current)}
                </Text>
            </View>

            <View style={styles.scrollArea} onScroll={handleScroll}>
                <View style={[
                    styles.content,
                    {
                        height: ITEM_COUNT * ITEM_HEIGHT,
                        transform: [{ translateY: -scrollYRef.current }],
                    }
                ]}>
                    {items.map(i => (
                        <View key={i} style={styles.item}>
                            <Text style={styles.itemText}>Item {i + 1}</Text>
                        </View>
                    ))}
                </View>
            </View>
        </View>
    )
}

createApp(<ScrollStressTest />, { nativeTitlebar: true })
