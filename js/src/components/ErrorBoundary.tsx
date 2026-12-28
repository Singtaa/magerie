import React from "react"
import { View, Text } from "../primitives"
import { Pressable } from "./Pressable"
// Static tokens, not the theme hooks: this renders when the tree under the
// providers has crashed.
import { carbonColors } from "../theme"

interface ErrorBoundaryState {
    hasError: boolean
    error: Error | null
}

export class ErrorBoundary extends React.Component<
    { children: React.ReactNode },
    ErrorBoundaryState
> {
    state: ErrorBoundaryState = { hasError: false, error: null }

    static getDerivedStateFromError(error: Error) {
        return { hasError: true, error }
    }

    componentDidCatch(error: Error, info: React.ErrorInfo) {
        console.error("ErrorBoundary caught:", error, info.componentStack)
    }

    handleReload = () => {
        if (typeof magerie !== "undefined" && (magerie as any).reload) {
            (magerie as any).reload()
        } else {
            this.setState({ hasError: false, error: null })
        }
    }

    render() {
        if (this.state.hasError) {
            return (
                <View testID="error-boundary-fallback" style={{
                    flex: 1,
                    justifyContent: "center",
                    alignItems: "center",
                    backgroundColor: "#1a1a2e",
                }}>
                    <View style={{
                        backgroundColor: "#2a2a3e",
                        borderRadius: 12,
                        padding: 32,
                        maxWidth: 480,
                        alignItems: "center",
                        borderWidth: 1,
                        borderColor: "#3a3a4e",
                    }}>
                        <Text testID="error-boundary-title" style={{
                            color: carbonColors.errorText,
                            fontSize: 18,
                            fontWeight: 600,
                            marginBottom: 12,
                        }}>
                            Something went wrong
                        </Text>
                        <Text testID="error-boundary-message" style={{
                            color: "#ccc",
                            fontSize: 13,
                            marginBottom: 20,
                        }}>
                            {this.state.error?.message ?? "An unexpected error occurred"}
                        </Text>
                        <Pressable
                            testID="error-boundary-reload"
                            onPress={this.handleReload}
                            style={({ hovered, pressed }) => ({
                                backgroundColor: pressed
                                    ? carbonColors.accentFillPressed
                                    : hovered
                                        ? carbonColors.accentFillHover
                                        : carbonColors.accentFill,
                                borderRadius: 6,
                                paddingHorizontal: 24,
                                paddingVertical: 10,
                            })}
                        >
                            <Text style={{
                                color: carbonColors.text,
                                fontSize: 14,
                                fontWeight: 600,
                            }}>
                                Reload App
                            </Text>
                        </Pressable>
                    </View>
                </View>
            )
        }
        return this.props.children
    }
}
