// Noise Algorithm Demo - GPU-based procedural texture generation
// Run with: ./run.sh noise-demo

import React, { useState } from "react"
import { createApp, View, Text, Pressable, Image } from "magerie-react"
import type { NoiseParams } from "magerie-react"

type NoiseType = "perlin" | "simplex" | "voronoi" | "white"

function NoiseDemo() {
    const [noiseType, setNoiseType] = useState<NoiseType>("perlin")
    const [scale, setScale] = useState(4)
    const [octaves, setOctaves] = useState(4)
    const [seed, setSeed] = useState(42)

    const noiseParams: NoiseParams = {
        type: noiseType,
        width: 512,
        height: 512,
        scale,
        seed,
        octaves,
        persistence: 0.5,
    }

    const noiseTypes: NoiseType[] = ["perlin", "simplex", "voronoi", "white"]

    return (
        <View style={{ flex: 1, backgroundColor: "#1e1e2e", padding: 24 }}>
            <Text style={{ color: "#ffffff", fontSize: 20, marginBottom: 20 }}>
                GPU Noise Generation
            </Text>

            {/* Noise type selector */}
            <View style={{ flexDirection: "row", marginBottom: 20, gap: 8 }}>
                {noiseTypes.map((type) => (
                    <Pressable
                        key={type}
                        onPress={() => setNoiseType(type)}
                        style={{
                            paddingHorizontal: 16,
                            paddingVertical: 10,
                            backgroundColor: noiseType === type ? "#4a9eff" : "#3a3a5a",
                            borderRadius: 6,
                        }}
                    >
                        <Text style={{ color: "#ffffff", fontSize: 14 }}>
                            {type.charAt(0).toUpperCase() + type.slice(1)}
                        </Text>
                    </Pressable>
                ))}
            </View>

            {/* Parameters */}
            <View style={{ flexDirection: "row", marginBottom: 20, gap: 24 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ color: "#cccccc", fontSize: 13 }}>Scale:</Text>
                    <Pressable
                        onPress={() => setScale(Math.max(1, scale - 1))}
                        style={{ paddingHorizontal: 12, paddingVertical: 6, backgroundColor: "#3a3a5a", borderRadius: 4 }}
                    >
                        <Text style={{ color: "#ffffff" }}>-</Text>
                    </Pressable>
                    <Text style={{ color: "#ffffff", fontSize: 14, width: 24 }}>
                        {scale}
                    </Text>
                    <Pressable
                        onPress={() => setScale(scale + 1)}
                        style={{ paddingHorizontal: 12, paddingVertical: 6, backgroundColor: "#3a3a5a", borderRadius: 4 }}
                    >
                        <Text style={{ color: "#ffffff" }}>+</Text>
                    </Pressable>
                </View>

                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={{ color: "#cccccc", fontSize: 13 }}>Octaves:</Text>
                    <Pressable
                        onPress={() => setOctaves(Math.max(1, octaves - 1))}
                        style={{ paddingHorizontal: 12, paddingVertical: 6, backgroundColor: "#3a3a5a", borderRadius: 4 }}
                    >
                        <Text style={{ color: "#ffffff" }}>-</Text>
                    </Pressable>
                    <Text style={{ color: "#ffffff", fontSize: 14, width: 24 }}>
                        {octaves}
                    </Text>
                    <Pressable
                        onPress={() => setOctaves(Math.min(8, octaves + 1))}
                        style={{ paddingHorizontal: 12, paddingVertical: 6, backgroundColor: "#3a3a5a", borderRadius: 4 }}
                    >
                        <Text style={{ color: "#ffffff" }}>+</Text>
                    </Pressable>
                </View>

                <Pressable
                    onPress={() => setSeed(Math.floor(Math.random() * 10000))}
                    style={{
                        paddingHorizontal: 16,
                        paddingVertical: 10,
                        backgroundColor: "#3a3a5a",
                        borderRadius: 6,
                    }}
                >
                    <Text style={{ color: "#ffffff", fontSize: 13 }}>
                        New Seed ({seed})
                    </Text>
                </Pressable>
            </View>

            {/* GPU-generated noise texture */}
            <Image
                noise={noiseParams}
                style={{ width: 512, height: 512, borderRadius: 8 }}
                resizeMode="cover"
            />

            {/* Info */}
            <Text style={{ color: "#cccccc", marginTop: 16, fontSize: 13 }}>
                512x512 GPU texture • {noiseType} noise
                {noiseType !== "white" && ` • ${octaves} octave${octaves > 1 ? "s" : ""}`}
            </Text>

            <View style={{ marginTop: 24 }}>
                <Text style={{ color: "#ffffff", fontSize: 13, marginBottom: 8 }}>
                    Noise Types:
                </Text>
                <Text style={{ color: "#cccccc", fontSize: 12, marginBottom: 4 }}>
                    • Perlin - Smooth gradient noise, good for terrain/clouds
                </Text>
                <Text style={{ color: "#cccccc", fontSize: 12, marginBottom: 4 }}>
                    • Simplex - Improved Perlin, fewer directional artifacts
                </Text>
                <Text style={{ color: "#cccccc", fontSize: 12, marginBottom: 4 }}>
                    • Voronoi - Cell patterns, good for scales/cracks/stones
                </Text>
                <Text style={{ color: "#cccccc", fontSize: 12 }}>
                    • White - Pure random, good for grain/dithering
                </Text>
            </View>

            <Text style={{ color: "#88ff88", marginTop: 16, fontSize: 11 }}>
                Generated on GPU via Metal compute shaders
            </Text>
        </View>
    )
}

createApp(<NoiseDemo />, { nativeTitlebar: true })
