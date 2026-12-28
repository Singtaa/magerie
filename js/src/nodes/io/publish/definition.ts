// Publishes one of the document's EXPORTED assets to magerie.com/share
// (docs/archive/design/sharing-space-design.md). The source is a select, not a
// wire: a brush node is a sink, so no wire can carry it (js/src/share/README.md).
// Auto-generated param UI, an action button via nodeButtonPress, and read-only
// result rows; no custom TSX.
//
// NO PORTS, deliberately: an `in-image` input reads as "wire what you
// publish here", which is what the Image Exporter's `in-image` means. The
// dropdown is the one way to choose what ships.
//
// The item kind is DERIVED from the asset's type, so the select shows it:
// "Dry Chalk (brush)", plus "Missing asset" / "Nothing exported yet"
// (share/buildSourceOptions).
//
// `status` reports the RESULT of the last press, written by the action as
// `export` writes `filePath`. Deriving it would need an effect writing params
// on every document change, polluting undo with rows the user never typed.

import type { NodeDefinition } from "../../types"
import type { PortOutput } from "../../../pipeline"
import type { PublishParams } from "../../../node-types"
import {
    NO_SOURCE,
    PUBLISH_LICENSES,
    SHARE_PAUSED_MESSAGE,
    buildSourceOptions,
    isSharePaused,
    listPublishSources,
    subscribePublishSources,
} from "../../../share"

export const publishNode: NodeDefinition<"publish"> = {
    type: "publish",
    displayName: "Publish",
    searchAliases: ["share", "publish", "upload", "gallery", "community"],
    description: "Shares an exported asset on magerie.com/share",
    category: "OUTPUT",
    paramsVersion: 1,

    // While share is paused (share/paused.ts): out of the Omni menu and wire
    // search, and a saved one says why it has no Publish button.
    get internal() { return isSharePaused() },
    get bodyHint() { return isSharePaused() ? SHARE_PAUSED_MESSAGE : undefined },

    // Mostly text entry plus a wrapping status and a URL row, which read badly at
    // the 220 default tuned for slider rows.
    width: 308,

    // The `source` param names what is published; the cover is that asset's
    // own preview.
    ports: {
        inputs: [],
        outputs: [],
    },

    parameters: {
        source: {
            type: "select",
            label: "Asset",
            description: "Which exported asset to publish. Mark an asset for export to list it here.",
            default: NO_SOURCE,
            // Replaced by the resolver once a document provider registers.
            options: [{ label: "Nothing exported yet", value: NO_SOURCE }],
            resolveOptions: (current: string) => buildSourceOptions(listPublishSources(), current),
            subscribeOptions: subscribePublishSources,
        },
        title: {
            type: "text",
            label: "Title",
            description: "Shown on the item page. Defaults to the asset's own name.",
            default: "",
            placeholder: "Asset name",
        },
        description: {
            type: "text",
            label: "Description",
            description: "Optional blurb for the item page.",
            default: "",
            multiline: true,
            placeholder: "What is it, how to use it...",
            group: "Details",
        },
        tags: {
            type: "text",
            label: "Tags",
            description: "Comma-separated. Lowercase letters, digits, and hyphens.",
            default: "",
            placeholder: "charcoal, dry-media",
            group: "Details",
        },
        license: {
            type: "select",
            label: "License",
            description: "How others may use it.",
            default: "all-rights-reserved",
            options: PUBLISH_LICENSES.map(l => ({ label: l.label, value: l.value })),
            group: "Details",
        },
        // ONE picker for four states, so one concept is one control everywhere.
        // Purpose and visibility stay two independent params underneath; the mapping
        // matches the web edit page:
        //
        //   Portfolio -> visibility public,   presentation portfolio
        //   Supplies  -> visibility public,   presentation supplies
        //   Unlisted  -> visibility unlisted, presentation UNCHANGED
        //   Private   -> visibility private,  presentation UNCHANGED
        //
        // Unlisted and Private leave `presentation` alone, so Supplies then Unlisted
        // still publishes something copyable.
        category: {
            type: "select",
            label: "Category",
            // The api still serves a private item to anyone holding its link, so this
            // must not promise "just you".
            description: "Portfolio and Supplies are public. Unlisted and Private are hidden from your portfolio and search; the link still opens. Both keep whichever of the two you last chose.",
            default: "portfolio",
            options: [
                { label: "Portfolio", value: "portfolio" },
                { label: "Supplies", value: "supplies" },
                { label: "Unlisted", value: "unlisted" },
                { label: "Private", value: "private" },
            ],
            group: "Details",
        },
        // Never rendered: the publish handler writes it back after a Portfolio or
        // Supplies publish (app/usePublishNode.ts). It makes the mapping above
        // lossless.
        presentation: {
            type: "select",
            label: "Presentation",
            description: "Retired as a control. Set by Category.",
            default: "portfolio",
            options: [
                { label: "Portfolio", value: "portfolio" },
                { label: "Supplies", value: "supplies" },
            ],
            deprecated: true,
            group: "Details",
        },
        // Retired: Category says this now.
        visibility: {
            type: "select",
            label: "Visibility",
            description: "Retired as a control. Set by Category.",
            default: "unlisted",
            options: [
                { label: "Unlisted", value: "unlisted" },
                { label: "Public", value: "public" },
                { label: "Private", value: "private" },
            ],
            deprecated: true,
            group: "Details",
        },
        // Retired but kept: saved documents carry these keys and the script API
        // validates names against this table, so deleting them would make existing
        // scripts throw. Their meaning lives in Category.
        disableDownload: {
            type: "checkbox",
            label: "Disable Copy",
            description: "Retired. Use Category: Portfolio is display-only, Supplies is copyable.",
            default: false,
            deprecated: true,
            group: "Details",
        },
        allowFork: {
            type: "checkbox",
            label: "Allow fork",
            description: "Retired. Copying follows from Category.",
            default: false,
            deprecated: true,
            group: "Details",
        },
        publishButton: {
            type: "button",
            label: "Publish",
            description: "Publish to magerie.com/share",
            buttonLabel: "Publish",
            get hidden() { return isSharePaused() },
        },
        // Prose, not a boxed row: status sentences carry their meaning in the FIRST
        // words, which a boxed row scrolls away. No clear button: the next press
        // replaces a result.
        status: {
            type: "text",
            label: "Status",
            hideLabel: true,
            description: "Result of the last publish.",
            default: "",
            readOnly: true,
            plainMessage: true,
            hideWhenEmpty: true,
        },
        // Only after a publish that failed for want of a session; deep-links to
        // Settings > Account.
        signInButton: {
            type: "button",
            label: "Sign in",
            description: "Open Settings to sign in",
            buttonLabel: "Sign in",
            visibleWhen: { param: "needsSignIn", values: [true] },
            get hidden() { return isSharePaused() },
        },
        // The URL row hands out the PUBLIC page; this opens the OWNER page (title,
        // visibility, deletion), the route back from "I published the wrong thing".
        manageButton: {
            type: "button",
            label: "Manage",
            description: "Open this item's page on magerie.com to edit or delete it",
            buttonLabel: "Manage on the web",
            visibleWhen: { param: "published", values: [true] },
            get hidden() { return isSharePaused() },
        },
        url: {
            type: "text",
            label: "URL",
            hideLabel: true,
            description: "Live page for this item. Click the row to copy, or × to clear.",
            default: "",
            readOnly: true,
            clearable: true,
            hideWhenEmpty: true,
            copyOnClick: true,
            // A share URL is wider than the node; hover reads the whole link.
            valueTooltip: true,
            // Its page answers 404 while share is paused.
            get hidden() { return isSharePaused() },
        },
    },

    parameterGroups: {
        Details: { collapsed: true },
    },

    getDefaultParams(): PublishParams {
        return {
            source: NO_SOURCE,
            status: "",
            title: "",
            description: "",
            tags: "",
            visibility: "unlisted",
            license: "all-rights-reserved",
            allowFork: false,
            disableDownload: false,
            url: "",
            needsSignIn: false,
            manageSlug: "",
            manageShortId: "",
            published: false,
            presentation: "portfolio",
            category: "portfolio",
        }
    },

    // Publishing is a button action (nodeButtonPress in
    // app/useGraphPipelineSync). Executors run on every upstream change, so one
    // that uploaded would publish on every slider drag.
    async execute(): Promise<PortOutput[]> {
        return []
    },
}
