// The Publish node's button: bake the cover (and the package when forking is
// allowed), upload, write `status` / `url` back onto the node. A button, not
// executor work: executors re-run on every upstream change, so an executor
// would publish on every slider drag.
//
// EVERY PRESS MUST WRITE SOMETHING, or the button reads as dead: the body runs
// in a try/catch that reports the throw, and every exit writes a status.

import { useCallback, useEffect, useMemo } from "react"
import type { MutableRefObject } from "react"
import type { Connection, GraphNode } from "../graph-model"
import type { NodeGraphAction } from "../node-graph"
import type { NodeOutput } from "../pipeline"
import { publish, resolvePublishTarget, setShareAuthToken, apiTargetLabel, nextAutofillTitle, isSharePaused, SHARE_PAUSED_MESSAGE, type PublishVisibility } from "../share"
import { bakeCover, bakeBundle } from "./publishBake"
import { makePipelineTextureIdGetter } from "./pipelineTextureId"
import { SITE_BASE } from "../api-target"
import type { BakeGPU } from "./types"

export interface UsePublishNodeOptions {
    graphRef: MutableRefObject<{ nodes: GraphNode[]; connections: Connection[] }>
    dispatchGraphActionRef: MutableRefObject<((action: NodeGraphAction) => void) | null>
    getNodeOutput: (nodeId: string, portId: string) => NodeOutput | null | undefined
    authState: { isAuthenticated: boolean; token?: string }
    /** Opens Settings on the Account section. */
    onRequestSignIn?: () => void
    /** Injected for tests; production uses magerie.shell.openUrl. */
    openUrlImpl?: (url: string) => void
}

export interface UsePublishNodeResult {
    handlePublishFromNode: (nodeId: string) => void
    /** Any node's param change; only a publish node's `source` matters: the
     *  Title follows the chosen asset. */
    handlePublishParamChange: (nodeId: string, paramKey: string, value: unknown) => void
    handlePublishSignIn: () => void
    /** Opens this item's page on the website. */
    handlePublishManage: (nodeId: string) => void
}

export function usePublishNode(opts: UsePublishNodeOptions): UsePublishNodeResult {
    const { graphRef, dispatchGraphActionRef, getNodeOutput, authState, onRequestSignIn, openUrlImpl } = opts

    const openUrl = useCallback((url: string) => {
        if (openUrlImpl) openUrlImpl(url)
        else magerie.shell.openUrl(url)
    }, [openUrlImpl])

    // Publishing runs outside React, so the token is pushed on every auth
    // change. Signed out, a publish says "Sign in to publish", not a 401 that
    // reads as a network error.
    useEffect(() => {
        setShareAuthToken(authState.isAuthenticated ? authState.token : undefined)
    }, [authState.isAuthenticated, authState.token])

    const getPipelineOutputTextureId = useMemo(
        () => makePipelineTextureIdGetter(getNodeOutput), [getNodeOutput])

    // Names the backend only when it is not production: annotating the
    // everyday case trains people to stop reading, and a local publish is the
    // one whose returned URL lies (always a magerie.com link).
    const withTarget = useCallback((message: string) => {
        const label = apiTargetLabel()
        return label ? `[${label}] ${message}` : message
    }, [])

    // interim:false is REQUIRED: a merge (interim) goes through
    // `commitRefOnly`, which skips the render until a pointer-up that a status
    // write never has, so every write after the first never reached the
    // screen. The cost is an undo entry per write, as for `export`'s filePath.
    const setParam = useCallback((nodeId: string, paramKey: string, value: unknown) => {
        dispatchGraphActionRef.current?.({
            type: "paramChange", nodeId, paramKey, value, interim: false,
        } as NodeGraphAction)
    }, [dispatchGraphActionRef])

    // The one place that shows or hides Sign in, so it never lingers.
    const report = useCallback((nodeId: string, message: string, code?: string) => {
        setParam(nodeId, "status", withTarget(message))
        setParam(nodeId, "needsSignIn", code === "NOT_AUTHED")
    }, [setParam, withTarget])

    const runPublish = useCallback(async (nodeId: string) => {
        // The button is hidden then; a script's press still lands here.
        if (isSharePaused()) {
            report(nodeId, SHARE_PAUSED_MESSAGE)
            return
        }
        const graph = graphRef.current
        const node = graph.nodes.find(n => n.id === nodeId)
        if (!node) {
            // The graph can lag the board (a stale ref, a subgraph).
            report(nodeId, "This Publish node is not on the current board")
            return
        }

        const params = (node.params ?? {}) as Record<string, unknown>
        const target = resolvePublishTarget(String(params.source ?? ""))
        if (!target.ready || !target.source) {
            report(nodeId, target.status)
            return
        }
        const source = target.source

        const deps = {
            gpu: (typeof magerie !== "undefined" ? magerie.gpu : undefined) as unknown as BakeGPU | undefined,
            nodes: graph.nodes,
            connections: graph.connections,
            getPipelineOutputTextureId,
        }

        const cover = bakeCover(source.kind, source.id, deps)
        if (!cover.ok) {
            report(nodeId, cover.error)
            return
        }

        // ONE picker for two values, as on the web edit page. Unlisted and
        // Private KEEP the retained presentation: otherwise making a Supplies
        // node Unlisted would quietly stop it being copyable.
        const retained = params.presentation === "supplies" ? "supplies"
            : params.presentation === "portfolio" ? "portfolio"
            // Documents from before Category: honour their Disable Copy.
            : (params.disableDownload === true ? "portfolio" : "supplies")

        const category = String(params.category ?? "portfolio")
        const presentation = category === "portfolio" || category === "supplies" ? category : retained
        const visibility: PublishVisibility =
            category === "supplies" || category === "portfolio" ? "public"
            : category === "private" ? "private"
            : "unlisted"
        const allowFork = presentation === "supplies"
        let bundle: Uint8Array | undefined
        if (allowFork) {
            // Baking UPLOADS the package's textures, which takes a moment.
            report(nodeId, "Packaging...")
            const baked = await bakeBundle(source.id, deps)
            if (!baked.ok) {
                report(nodeId, baked.error)
                return
            }
            bundle = baked.bundle
        }

        // The previous link visible during a publish reads as "already done".
        report(nodeId, "Publishing...")
        setParam(nodeId, "url", "")
        // Manage goes with the URL, or it opens the PREVIOUS item's page.
        setParam(nodeId, "published", false)
        setParam(nodeId, "manageSlug", "")
        setParam(nodeId, "manageShortId", "")

        void publish({
            kind: source.kind,
            // Rather than failing the server's validation.
            title: String(params.title ?? "").trim() || source.label,
            description: String(params.description ?? ""),
            tags: String(params.tags ?? ""),
            visibility,
            presentation,
            license: String(params.license ?? "") || undefined,
            allowFork,
            cover: cover.cover,
            bundle,
        }).then(result => {
            // Deleted mid-flight.
            if (!graphRef.current.nodes.some(n => n.id === nodeId)) return

            if (!result.ok) {
                report(nodeId, result.error, result.code)
                return
            }
            // Private is NOT "just you" yet: the api serves it to anyone with
            // the link, so the line promises only what it does today.
            const served = result.data.visibility
            report(nodeId, served === "public"
                ? "Published. Public, pending review for the index."
                : served === "private"
                ? "Published. Private, hidden from your portfolio."
                : "Published. Unlisted, reachable by link.")
            // Written, so a later Unlisted / Private press republishes the
            // same presentation (`retained` above).
            if (category === "portfolio" || category === "supplies") {
                setParam(nodeId, "presentation", presentation)
            }
            setParam(nodeId, "url", result.data.url)
            setParam(nodeId, "manageSlug", result.data.slug)
            // The owner page is /s/{shortId}/edit; the slug is a fallback for
            // rows from before short ids.
            setParam(nodeId, "manageShortId", result.data.shortId ?? "")
            setParam(nodeId, "published", true)
        }).catch((err: unknown) => {
            report(nodeId, `Publish failed: ${String(err)}`)
        })
    }, [graphRef, getPipelineOutputTextureId, setParam, report])

    const handlePublishFromNode = useCallback((nodeId: string) => {
        try {
            // A rejection would be unhandled and the press would look dead.
            void runPublish(nodeId).catch((err: unknown) => {
                report(nodeId, `Publish failed: ${String(err)}`)
            })
        } catch (err) {
            report(nodeId, `Publish failed: ${String(err)}`)
        }
    }, [runPublish, report])

    const handlePublishParamChange = useCallback((nodeId: string, paramKey: string, value: unknown) => {
        // Clearing the URL row clears Manage, which would still open a page.
        if (paramKey === "url" && String(value ?? "") === "") {
            setParam(nodeId, "published", false)
            setParam(nodeId, "manageSlug", "")
            setParam(nodeId, "manageShortId", "")
            return
        }
        if (paramKey !== "source") return
        const node = graphRef.current.nodes.find(n => n.id === nodeId)
        if (!node || node.type !== "publish") return

        const params = (node.params ?? {}) as Record<string, unknown>
        const title = nextAutofillTitle(String(params.title ?? ""), String(value ?? ""))
        if (title === null) return
        // In undo with the pick it follows.
        dispatchGraphActionRef.current?.({
            type: "paramChange", nodeId, paramKey: "title", value: title, interim: false,
        } as NodeGraphAction)
    }, [graphRef, dispatchGraphActionRef])

    const handlePublishSignIn = useCallback(() => {
        if (isSharePaused()) return
        onRequestSignIn?.()
    }, [onRequestSignIn])

    const handlePublishManage = useCallback((nodeId: string) => {
        const node = graphRef.current.nodes.find(n => n.id === nodeId)
        if (!node || node.type !== "publish" || isSharePaused()) return
        const params = node.params as Record<string, unknown> | undefined
        const shortId = String(params?.manageShortId ?? "")
        const slug = String(params?.manageSlug ?? "")
        // SITE_BASE: a build on the local api opens the local page. The slug
        // URL only 301s to the owner page, kept for rows without short ids.
        if (shortId) {
            openUrl(`${SITE_BASE}/s/${encodeURIComponent(shortId)}/edit`)
            return
        }
        if (!slug) return
        openUrl(`${SITE_BASE}/account/share/${encodeURIComponent(slug)}`)
    }, [graphRef, openUrl])

    return { handlePublishFromNode, handlePublishParamChange, handlePublishSignIn, handlePublishManage }
}
