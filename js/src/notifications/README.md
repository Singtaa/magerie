# js/src/notifications/

The app's notification area: a stack of passive, non-modal cards anchored
directly under the titlebar's top-right pill (which pill that is depends on
the platform - see Placement).

Before this module, the two things that needed to talk to the user from that
corner - `UpdateReadyBadge` and `SignInNudge` - each hardcoded
`position: absolute; top: 8; right: 8`. Both covered the titlebar's tool pill,
and when both were up they covered each other. `SignInNudge` "solved" the
collision by hiding itself whenever an update was ready. This module owns
placement, stacking and the fade lifecycle so publishers never have to.

## When to use this

| Need | Surface |
|------|---------|
| Passive message, user can ignore it | **this module** |
| Progress of a running operation | `js/src/progress` (bottom-right toasts) |
| Must be answered before continuing | `ConfirmDialog` |
| Explains a control under the cursor | `js/src/tooltip` |

## Usage

Mount the provider high (anything below it can publish) and the area low
(paint order matters - see below):

```tsx
<NotificationProvider>
    ...
    <NotificationArea />     {/* before <TitleBar /> */}
    <TitleBar ... />
    ...
</NotificationProvider>
```

Publish from an effect or an event handler:

```tsx
const { notify, dismiss } = useNotifications()

useEffect(() => {
    if (!exportFailed) { dismiss("export.failed"); return }
    notify({
        id: "export.failed",
        title: "Export failed",
        body: reason,
        tone: "error",
        action: { label: "Retry", onPress: retryExport },
    })
}, [exportFailed, reason, notify, dismiss, retryExport])
```

`notify` and `dismiss` both `setState`. **Never call them from a render body** -
same infinite-loop rule as any `useState` setter.

## Semantics worth knowing

- **`id` is identity.** Re-notifying an existing id replaces its content in
  place: same slot, no duplicate, no replayed enter animation. State-driven
  publishers rely on this.
- **Ordering is `priority` desc, then insertion order.** Insertion order rather
  than newest-first, because this area holds standing state - a new arrival
  shouldn't shuffle what the user is already reading. Priority is how the
  update-ready card stays above the sign-in nudge instead of suppressing it.
- **Dismissal is a lifecycle, not a delete.** `dismiss(id)` flips the card to
  `shown: false` and holds its slot for `NOTIFICATION_EXIT_MS` before removing
  the entry. An unmounted element cannot fade, so the provider has to outlive
  the card's visibility.
- **Enter needs two commits.** A card is inserted at `opacity: 0` and flipped
  visible one tick later (`NOTIFICATION_ENTER_DELAY_MS`); the transition needs
  a committed "before" value to interpolate from.
- **`durationMs` pauses on hover.** A notification that vanishes mid-read is
  worse than one that overstays. Each notify() of an id starts the countdown
  again at its full time: a card that replaces another does not inherit what
  was left of the last one's (a Disconnect card after a Connect one went
  in a fraction of a second). Omit it for sticky cards - both shipped
  publishers are sticky, because both are about state, not events.
- **`MAX_VISIBLE_NOTIFICATIONS` (4)** caps the stack. Well above the two real
  publishers; it exists so a runaway producer can't paper over the board.

## Placement

`top: sizing.titlebarHeight + spacing.sm` (64), so the stack hangs below the
titlebar. Mirrors the left rail's `titlebarHeight + 8` offset.

The right inset is **platform-dependent, and for different reasons** (#529).
`TitleBar` puts the tools pill top-right on macOS, so the stack lines up with
it. On Windows the caption buttons (min/max/close) own that corner and the
pills swap - tools go left, meta goes right - so there is no pill directly
above the stack to align to.

| Platform | Right inset | Rationale |
|----------|-------------|-----------|
| macOS | 12 | TitleBar's right spacer: shares one right edge with the tools pill above it |
| Windows | 16 | Hugs the window edge, corner-toast style |

Windows deliberately does **not** hang the stack under the meta pill (that
would be 122 in from the edge, and reads as floating mid-titlebar). Hugging
costs no reachability: the stack starts a full titlebar below the caption
column, so a card can never hide min/max/close. Both facts are pinned in the
anchoring tests.

The bug this replaced: the 16 was originally chosen for a "captionless" right
edge that does not exist, with a comment claiming it matched the tool pill's
gap. Right value, wrong reason - and the accompanying test asserted alignment
against a pill that is on the far side of the window on Windows.

**Mount `<NotificationArea />` before `<TitleBar />`.** The tool-group flyout
drops out of the titlebar into this same band; a flyout the user just opened
has to paint over a passive notification, not under it. Later siblings paint on
top, so the titlebar must come second.

**Tone stripes are clipped, not inset.** The card is `borderRadius: 10`; a
straight full-height 3px bar paints past the rounded corners into transparent
space and reads as a detached floating bar next to the card. `overflow: hidden`
on the pill clips it to the silhouette (verified at the framebuffer level -
`readPixel` inside the corner cut, which fails without the clip). Nothing else
in the card overflows, so the clip costs no layout. Tone `neutral` draws no
stripe at all: a grey bar on a near-black card reads as chrome damage rather
than as reassurance, and a quiet notification has nothing to flag.

The container is shrink-wrapped to the stack (absolute `top` / `right` only,
`alignItems: "flex-end"`), so it never covers the board beyond the cards
themselves. It sets `pointerEvents: "box-none"` (container click-through,
cards hittable; native since #630, before that it degraded to `"auto"` and
the 8px gaps between cards ate clicks). Exiting cards drop to
`pointerEvents: "none"` - they are visually gone and must not eat clicks
during the fade.

## Files

| File | Role |
|------|------|
| `types.ts` | Shape file: `NotificationSpec`, `NotificationAction`, `NotificationTone`, `NotificationsApi`, provider-internal `NotificationEntry` |
| `NotificationProvider.tsx` | State + enter/exit lifecycle + the imperative API: `useNotifications()` (throws outside the provider), `useNotificationsOptional()`, `useNotificationEntries()` (render records, for the area + tests), `NOTIFICATION_ENTER_DELAY_MS`, `NOTIFICATION_EXIT_MS` |
| `NotificationArea.tsx` | Anchored, sorted, capped stack (`MAX_VISIBLE_NOTIFICATIONS`) |
| `NotificationCard.tsx` | One card: glass chrome, tone stripe, action, dismiss (`NOTIFICATION_CARD_WIDTH`) |

Tests: `js/tests/notifications.test.tsx` - including the geometric pins that the
stack never overlaps the top-right pill and cards never overlap each other. The
anchoring tests resolve `TOP_RIGHT_PILL_ID` per platform; asserting against the
tools pill on both is what let the Windows mis-anchoring sit green (it measured
a left-hand pill there).

## Publishers

| Publisher | Card | Priority |
|-----------|------|----------|
| `updater/UpdateReadyNotifier` | "Update ready" + Restart | 10 |
| `license/SignInNudge` | "Automatic updates" + Sign in | 0 |

Both are headless (`return null`); they only call `notify` / `dismiss`.
