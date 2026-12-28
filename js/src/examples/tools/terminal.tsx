// Terminal example (#561 P1 checkpoint): a live shell in a window.
//
//   ./run.sh terminal
//
// Spawns the user's default login shell in a PTY, binds it to a
// <magerie-terminal> element, and keeps session cols/rows synced to the
// element size. Click the terminal to focus it; keys route NATIVELY to the
// PTY (never through JS). Try `htop`, `vim`, or `claude`.

import React, { useEffect, useRef, useState } from "react"
import { View, Text, createApp } from "magerie-react"

const PADDING = 6 // must match TerminalElement kPadding

function TerminalDemo() {
    const [sessionId, setSessionId] = useState<string>("")
    const [status, setStatus] = useState<string>("starting...")
    const sizeRef = useRef({ width: 0, height: 0 })
    const sessionRef = useRef("")

    // Create the session once, kill it on unmount.
    useEffect(() => {
        if (!magerie.terminal.isAvailable()) {
            setStatus("terminal engine unavailable on this platform")
            return
        }
        const id = magerie.terminal.createSession(80, 24)
        sessionRef.current = id
        setSessionId(id)
        setStatus(id ? "running - click the terminal, then type" : "failed to spawn shell")
        return () => {
            if (sessionRef.current) magerie.terminal.killSession(sessionRef.current)
        }
    }, [])

    // 5Hz status poll (video-session pattern): title + exit state only.
    useEffect(() => {
        if (!sessionId) return
        const timer = setInterval(() => {
            const s = magerie.terminal.getStatus(sessionId)
            if (!s) return
            if (!s.running) {
                setStatus(`shell exited (code ${s.exitCode})`)
            } else if (s.title) {
                setStatus(`${s.title} - ${s.cols}x${s.rows}`)
            }
        }, 200)
        return () => clearInterval(timer)
    }, [sessionId])

    const syncSize = (width: number, height: number) => {
        sizeRef.current = { width, height }
        const id = sessionRef.current
        if (!id) return
        const el = magerie.findElementByTestId("terminal-view") as unknown as
            | { getCellSize?: () => { width: number; height: number } | null }
            | undefined
        const cell = el?.getCellSize?.()
        if (!cell || cell.width <= 0 || cell.height <= 0) return
        const cols = Math.max(2, Math.floor((width - 2 * PADDING) / cell.width))
        const rows = Math.max(2, Math.floor((height - 2 * PADDING) / cell.height))
        magerie.terminal.resizeSession(id, cols, rows)
    }

    return (
        <View style={{ flex: 1, backgroundColor: "#0b0b0e", padding: 12, gap: 8 }}>
            <Text style={{ color: "#8a8a96", fontSize: 12 }}>{status}</Text>
            <View
                style={{ flex: 1, borderRadius: 6, overflow: "hidden", borderWidth: 1, borderColor: "#26262e" }}
                onLayout={(e) => syncSize(e.width, e.height)}
            >
                <magerie-terminal
                    testID="terminal-view"
                    sessionId={sessionId}
                    fontSize={13}
                    style={{ flex: 1 }}
                />
            </View>
        </View>
    )
}

createApp(<TerminalDemo />, { nativeTitlebar: true })
