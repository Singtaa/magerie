// TextInput Caret Test Example
// Tests caret positioning in TextInput across various scenarios:
// 1. Simple TextInput (no transforms)
// 2. TextInput inside a scaled container (simulating viewport zoom)
// 3. TextInput inside a translated + scaled container
// 4. TextInput with different font sizes
// 5. TextInput that appears dynamically (like SteppedControl edit mode)

import React, { useState, useCallback } from "react"
import { createApp, View, Text, Pressable, TextInput } from "magerie-react"
import { useColors } from "../../theme"

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    const colors = useColors()
    return (
        <View style={{ marginBottom: 20 }}>
            <Text style={{ color: colors.text, fontSize: 14, marginBottom: 8 }}>{title}</Text>
            {children}
        </View>
    )
}

function ClickToEditInput({ label, initialValue }: { label: string; initialValue: string }) {
    const colors = useColors()
    const [isEditing, setIsEditing] = useState(false)
    const [value, setValue] = useState(initialValue)
    const [editValue, setEditValue] = useState(initialValue)

    const handleClick = useCallback(() => {
        setEditValue(value)
        setIsEditing(true)
    }, [value])

    const handleSubmit = useCallback(() => {
        setValue(editValue)
        setIsEditing(false)
    }, [editValue])

    return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <Text style={{ color: colors.textMuted, fontSize: 12, width: 120 }}>{label}</Text>
            <View style={{
                width: 120,
                height: 24,
                backgroundColor: colors.background,
                borderRadius: 4,
                justifyContent: "center",
            }}>
                {isEditing ? (
                    <TextInput
                        testID={`edit-${label}`}
                        value={editValue}
                        onChangeText={setEditValue}
                        onBlur={handleSubmit}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") handleSubmit()
                            if (e.key === "Escape") setIsEditing(false)
                        }}
                        style={{
                            flex: 1,
                            height: 24,
                            backgroundColor: "transparent",
                            paddingHorizontal: 6,
                            color: colors.text,
                            fontSize: 12,
                            focusedBorderColor: "transparent",
                        }}
                        autoFocus
                    />
                ) : (
                    <Pressable
                        onPress={handleClick}
                        style={() => ({
                            flex: 1,
                            height: 24,
                            paddingHorizontal: 6,
                            justifyContent: "center",
                        })}
                    >
                        <Text style={{ color: colors.text, fontSize: 12 }}>{value}</Text>
                    </Pressable>
                )}
            </View>
        </View>
    )
}

function TextInputCaretTest() {
    const colors = useColors()
    const [values, setValues] = useState({
        simple: "Hello World",
        numbers: "1024",
        long: "The quick brown fox jumps over the lazy dog",
        scaled: "Scaled Text 2x",
        translated: "Translated + Scaled",
    })

    const handleChange = (key: string) => (text: string) => {
        setValues(prev => ({ ...prev, [key]: text }))
    }

    return (
        <View style={{ flex: 1, backgroundColor: colors.backgroundSecondary, padding: 20 }}>
            <Text style={{ color: colors.text, fontSize: 18, marginBottom: 16 }}>
                TextInput Caret Positioning Test
            </Text>
            <Text style={{ color: colors.textMuted, fontSize: 12, marginBottom: 16 }}>
                Click in the middle of text to test caret positioning.
                The caret should appear where you click, not at the start/end.
            </Text>

            <Section title="1. Simple TextInputs (no transforms)">
                <View style={{ gap: 4 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text style={{ color: colors.textMuted, fontSize: 12, width: 120 }}>Short text:</Text>
                        <TextInput
                            testID="input-simple"
                            value={values.simple}
                            onChangeText={handleChange("simple")}
                            style={{
                                width: 200,
                                height: 28,
                                backgroundColor: colors.background,
                                paddingHorizontal: 8,
                                color: colors.text,
                                fontSize: 14,
                                borderRadius: 4,
                            }}
                        />
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text style={{ color: colors.textMuted, fontSize: 12, width: 120 }}>Numbers:</Text>
                        <TextInput
                            testID="input-numbers"
                            value={values.numbers}
                            onChangeText={handleChange("numbers")}
                            style={{
                                width: 80,
                                height: 28,
                                backgroundColor: colors.background,
                                paddingHorizontal: 8,
                                color: colors.text,
                                fontSize: 14,
                                borderRadius: 4,
                            }}
                        />
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text style={{ color: colors.textMuted, fontSize: 12, width: 120 }}>Long text:</Text>
                        <TextInput
                            testID="input-long"
                            value={values.long}
                            onChangeText={handleChange("long")}
                            style={{
                                width: 300,
                                height: 28,
                                backgroundColor: colors.background,
                                paddingHorizontal: 8,
                                color: colors.text,
                                fontSize: 14,
                                borderRadius: 4,
                            }}
                        />
                    </View>
                </View>
            </Section>

            <Section title="2. Inside scaled container (2x zoom - simulates viewport)">
                <View style={{
                    width: 400,
                    height: 60,
                    backgroundColor: colors.backgroundTertiary,
                    borderRadius: 6,
                    padding: 10,
                    transform: [{ scale: 2 }],
                    transformOrigin: [0, 0],
                }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text style={{ color: colors.textMuted, fontSize: 10 }}>2x:</Text>
                        <TextInput
                            testID="input-scaled"
                            value={values.scaled}
                            onChangeText={handleChange("scaled")}
                            style={{
                                width: 120,
                                height: 20,
                                backgroundColor: colors.background,
                                paddingHorizontal: 6,
                                color: colors.text,
                                fontSize: 10,
                                borderRadius: 3,
                            }}
                        />
                    </View>
                </View>
            </Section>

            <Section title="3. Translated + Scaled container">
                <View style={{
                    width: 400,
                    height: 60,
                    backgroundColor: colors.backgroundTertiary,
                    borderRadius: 6,
                    padding: 10,
                    transform: [{ translateX: 50 }, { scale: 1.5 }],
                    transformOrigin: [0, 0],
                }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text style={{ color: colors.textMuted, fontSize: 10 }}>1.5x+tx:</Text>
                        <TextInput
                            testID="input-translated"
                            value={values.translated}
                            onChangeText={handleChange("translated")}
                            style={{
                                width: 140,
                                height: 20,
                                backgroundColor: colors.background,
                                paddingHorizontal: 6,
                                color: colors.text,
                                fontSize: 10,
                                borderRadius: 3,
                            }}
                        />
                    </View>
                </View>
            </Section>

            <Section title="4. Click-to-edit (like SteppedControl)">
                <ClickToEditInput label="Width (number):" initialValue="1024" />
                <ClickToEditInput label="Height (number):" initialValue="768" />
                <ClickToEditInput label="Name (text):" initialValue="Hello World" />
            </Section>

            <Section title="5. Various font sizes">
                <View style={{ gap: 4 }}>
                    {[8, 10, 12, 14, 16, 20].map(size => (
                        <View key={size} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Text style={{ color: colors.textMuted, fontSize: 12, width: 120 }}>
                                fontSize {size}:
                            </Text>
                            <TextInput
                                testID={`input-size-${size}`}
                                value="Click here to test"
                                style={{
                                    width: 200,
                                    height: size + 14,
                                    backgroundColor: colors.background,
                                    paddingHorizontal: 6,
                                    color: colors.text,
                                    fontSize: size,
                                    borderRadius: 3,
                                }}
                            />
                        </View>
                    ))}
                </View>
            </Section>
        </View>
    )
}

createApp(<TextInputCaretTest />, { nativeTitlebar: true })
