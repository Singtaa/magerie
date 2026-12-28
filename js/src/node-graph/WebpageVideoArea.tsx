// The Webpage node's body in video mode (docs/proposals/webpage-video.md):
// a YouTube or Vimeo link plays in the platform's official player, loaded
// live each time the node mounts. The player is a native view over the host
// View below (magerie.webVideo follows the host's on-screen rect), so this
// body only lays out that rect, opens and closes the player, and draws the
// card the player covers, edge to edge: the node is the video. Why its out
// port is empty is the port's own note (the Webpage definition). The card's
// title and thumbnail come from the host's oEmbed, fetched live and held for
// the session (webvideo's fetchPoster); a replay's are the take's, with no
// network. The node keeps the last one it fetched (`poster`, its thumbnail
// embedded), so an offline open shows it; a live fetch replaces it. Offline
// with none kept, the card is the host's name and the link.

import React, { memo, useEffect, useRef, useState } from "react"
import { View, Text, Image } from "../components"
import { useColors, useSpacing, useTypography } from "../theme"
import { useDocumentOptional } from "../context"
import { openWebVideoPlayer, closeWebVideoPlayer, hasWebVideoPlayer, setWebVideoControlsLive, fetchPoster, sessionPoster, postersFromTake, posterKeyOf, type SessionPoster, type VideoLink } from "../webvideo"
import type { WebpagePoster } from "../node-types"


const HOST_NAMES: Record<VideoLink["host"], string> = { youtube: "YouTube", vimeo: "Vimeo" }

/** Where the player is: "none" (no player on this platform), "refused"
 *  (it could not open on this node), then the player's own states. Past
 *  the cap of live players, or covered, a player waits unloaded and the
 *  card shows with no note. */
type PlayerStatus = "none" | "refused" | "loading" | "ready" | "playing" | "paused" | "ended" | "error"

/** The host View the native player follows. */
export function webVideoHostTestId(nodeId: string): string {
    return `webvideo-host-${nodeId}`
}

function linkKey(link: VideoLink): string {
    return `${link.host}:${link.id}:${link.startSec}:${link.hash ?? ""}`
}

/** One live player while mounted: opened after the host View is committed,
 *  closed on unmount, on a new link and on a reload (Refresh). */
function useLivePlayer(nodeId: string, link: VideoLink, reload: number): { status: PlayerStatus; message: string; id: number } {
    const [state, setState] = useState<{ status: PlayerStatus; message: string; id: number }>({ status: "loading", message: "", id: 0 })
    const key = linkKey(link)
    useEffect(() => {
        if (!hasWebVideoPlayer()) {
            setState({ status: "none", message: "", id: 0 })
            return
        }
        let live = true
        const id = openWebVideoPlayer(link, webVideoHostTestId(nodeId), "", event => {
            if (!live) return
            if (event.type === "frameReport") return
            if (event.type === "openExternal") magerie.shell.openUrl(event.url)
            else if (event.type === "error") setState({ status: "error", message: event.message, id })
            else setState({ status: event.type, message: "", id })
            // The node owns the player: its own handles and selection ring
            // over the corners do not count as covering it.
        }, `node-${nodeId}`)
        setState({ status: id > 0 ? "loading" : "refused", message: "", id })
        return () => {
            live = false
            closeWebVideoPlayer(id)
        }
        // The key stands for the link: a re-parse of the same address keeps the player.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nodeId, key, reload])
    return state
}

type ReadAsset = (ref: string) => ArrayBuffer | null
type EmbedBuffer = (data: ArrayBuffer, extension: string) => string | null

/** The node's kept poster as the card draws it, when it is this video's. */
function keptAsSession(kept: WebpagePoster | undefined, link: VideoLink, readAsset: ReadAsset | undefined): SessionPoster | null {
    if (!kept || kept.key !== posterKeyOf(link)) return null
    const { key: _key, thumbnail, ...poster } = kept
    return { poster, thumbnail: thumbnail && readAsset ? readAsset(thumbnail) : null }
}

/** A thumbnail's file extension, from its bytes. */
function imageExtension(bytes: ArrayBuffer): string {
    const b = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength))
    if (b[0] === 0x89 && b[1] === 0x50) return "png"
    if (b[0] === 0xff && b[1] === 0xd8) return "jpg"
    if (b[0] === 0x52 && b[1] === 0x49) return "webp"
    return "jpg"
}

/** What the node should keep for a fetched poster, or null when it keeps it
 *  already. The kept thumbnail stays while the URL is the same (a fetch
 *  whose image failed does not drop it). */
function nextKept(key: string, got: SessionPoster, kept: WebpagePoster | undefined, embed: EmbedBuffer | undefined): WebpagePoster | null {
    const p = got.poster
    const sameImage = !!kept && kept.key === key && kept.thumbnailUrl === p.thumbnailUrl && kept.thumbnail !== ""
    const sameWords = !!kept && kept.key === key && kept.title === p.title && kept.author === p.author
        && kept.width === p.width && kept.height === p.height && kept.durationSec === p.durationSec
    if (sameWords && (sameImage || !got.thumbnail)) return null
    const thumbnail = sameImage ? kept!.thumbnail
        : got.thumbnail ? (embed?.(got.thumbnail, imageExtension(got.thumbnail)) ?? "") : ""
    return { key, ...p, thumbnail }
}

/** The card's poster: the session's, else the node's kept one, at once; then
 *  the live fetch's, which the node keeps (`onKeep`). Offline the kept one
 *  stays; null with none kept, or for a private video. A Refresh (`reload`
 *  bumped) asks the host again. */
function usePoster(link: VideoLink, reload: number, kept: WebpagePoster | undefined, onKeep: ((next: WebpagePoster) => void) | undefined): SessionPoster | null {
    const doc = useDocumentOptional()
    const key = linkKey(link)
    const keptRef = useRef(kept)
    keptRef.current = kept
    const keepRef = useRef(onKeep)
    keepRef.current = onKeep
    const docRef = useRef(doc)
    docRef.current = doc
    const [shown, setShown] = useState<{ key: string; poster: SessionPoster | null }>(() =>
        ({ key, poster: sessionPoster(link) ?? keptAsSession(kept, link, doc?.readAsset) }))
    const lastReload = useRef(reload)
    useEffect(() => {
        let live = true
        const fresh = reload !== lastReload.current
        lastReload.current = reload
        setShown(prev => prev.key === key ? prev : { key, poster: sessionPoster(link) ?? keptAsSession(keptRef.current, link, docRef.current?.readAsset) })
        fetchPoster(link, got => {
            // Offline (or refused), what shows already stays.
            if (!live || !got) return
            setShown({ key, poster: got })
            // A replay draws the take's posters; the board keeps none of them.
            if (postersFromTake()) return
            const next = nextKept(posterKeyOf(link), got, keptRef.current, docRef.current?.embedBuffer)
            if (next) keepRef.current?.(next)
        }, fresh)
        return () => { live = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, reload])
    return shown.key === key ? shown.poster : null
}

/** The thumbnail as a texture while the card shows it; released with it. */
function useThumbnail(bytes: ArrayBuffer | null): string | null {
    const [texture, setTexture] = useState<string | null>(null)
    useEffect(() => {
        const gpu = magerie.gpu
        const loaded = bytes && gpu ? gpu.loadImageFromBytes(bytes) : undefined
        if (!gpu || !loaded) {
            setTexture(null)
            return
        }
        setTexture(loaded.textureId)
        return () => {
            setTexture(null)
            gpu.releaseTexture(loaded.textureId)
        }
    }, [bytes])
    return texture
}

function cardStatus(status: PlayerStatus, message: string): string {
    switch (status) {
        case "none": return "Video can't play here. Open the link in your browser."
        case "refused": return "The player could not open here. Open the link in your browser."
        case "error": return message || "The player could not load this video."
        default: return ""
    }
}

interface WebpageVideoAreaProps {
    nodeId: string
    link: VideoLink
    /** Bumped by Refresh: the player loads again, and the poster is asked for again. */
    reload: number
    /** The poster the node keeps (`params.poster`). */
    keptPoster?: WebpagePoster
    /** Keeps a newly fetched poster on the node: a quiet write. */
    onKeepPoster?: (next: WebpagePoster) => void
    /** The node alone is selected: the player's control strip takes presses. */
    soleSelected: boolean
    /** Where the open player's id is kept, for the node's click hand-on. */
    playerIdRef: React.MutableRefObject<number>
}

export const WebpageVideoArea = memo(function WebpageVideoArea({ nodeId, link, reload, keptPoster, onKeepPoster, soleSelected, playerIdRef }: WebpageVideoAreaProps) {
    const colors = useColors()
    const sp = useSpacing()
    const type = useTypography()
    const { status, message, id: playerId } = useLivePlayer(nodeId, link, reload)
    playerIdRef.current = playerId
    // Selected alone, the player takes presses on its control strip
    // (scrubbing, volume); otherwise every press is the board's.
    useEffect(() => { setWebVideoControlsLive(playerId, soleSelected) }, [playerId, soleSelected])
    const note = cardStatus(status, message)
    const poster = usePoster(link, reload, keptPoster, onKeepPoster)
    const thumbnail = useThumbnail(poster?.thumbnail ?? null)
    const noteText = note ? (
        <Text testID={`webvideo-status-${nodeId}`} style={{ color: status === "error" ? colors.errorText : colors.textSecondary, fontSize: type.fontSizeXs, textBoxTrim: "none" }}>
            {note}
        </Text>
    ) : null
    return (
        <View style={{ flex: 1 }}>
            {/* The card: what shows where the live player is not. The host is
                the whole node, so the player is edge to edge. */}
            <View
                testID={webVideoHostTestId(nodeId)}
                style={{ flex: 1, backgroundColor: colors.nodeBackground, overflow: "hidden" }}
            >
                {thumbnail ? (
                    <Image
                        testID={`webvideo-thumb-${nodeId}`}
                        textureId={thumbnail}
                        resizeMode="cover"
                        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, pointerEvents: "none" }}
                    />
                ) : null}
                {poster ? (
                    // The poster's title on a band of the node's own ground, so it reads over any thumbnail.
                    <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: colors.nodeBackground, paddingLeft: sp.sm, paddingRight: sp.sm, paddingTop: sp.xs, paddingBottom: sp.xs, gap: 2 }}>
                        <Text testID={`webvideo-card-title-${nodeId}`} numberOfLines={1} style={{ color: colors.text, fontSize: type.fontSizeBase, fontWeight: "semibold", textBoxTrim: "none" }}>
                            {poster.poster.title}
                        </Text>
                        <Text testID={`webvideo-card-host-${nodeId}`} numberOfLines={1} style={{ color: colors.textSecondary, fontSize: type.fontSizeXs, textBoxTrim: "none" }}>
                            {poster.poster.author ? `${poster.poster.author} · ${HOST_NAMES[link.host]}` : HOST_NAMES[link.host]}
                        </Text>
                        {noteText}
                    </View>
                ) : (
                    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: sp.md, gap: sp.xs }}>
                        <Text testID={`webvideo-card-host-${nodeId}`} style={{ color: colors.text, fontSize: type.fontSizeLg, fontWeight: "semibold" }}>
                            {HOST_NAMES[link.host]}
                        </Text>
                        <Text testID={`webvideo-card-url-${nodeId}`} numberOfLines={1} style={{ color: colors.textSecondary, fontSize: type.fontSizeXs, textBoxTrim: "none" }}>
                            {link.watchUrl}
                        </Text>
                        {noteText}
                    </View>
                )}
            </View>
        </View>
    )
})
