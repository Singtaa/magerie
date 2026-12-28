# license/ - Account Linking + License Status

The Settings "Account" section: magic-link sign-in (the app's only sign-in
surface) and live Early Access license status.

**There is deliberately no runtime gate.** Anyone may run the app, a build of
their own included, so first launch goes straight to the board. A license
covers our service: the finished installers need signed URLs and the update
feeds a session token. Signing in here is what links the install to the
buyer's account so automatic updates keep working. Both surfaces ask
`distribution` what the build offers (#922 M6): Steam builds update through Steam and must
not surface an off-Steam purchase path or an update prompt,
so `AccountSection` hides "Get Early Access", its Steam copy
offers sign-in for publishing to magerie.com/share only (no update promise,
no Early Access license or purchase, #617 and #555 track D), and
`SignInNudge` never publishes there (pinned in `license-account.test.tsx`
and `notifications.test.tsx`).

## Files

- `types.ts` - shape file (`EntitlementsResponse`, `FetchEntitlementsFn`)
- `service.ts` - `fetchEntitlements` (via `auth`'s `apiRequest`); `FetchEntitlementsFn` (`types.ts`) is the injectable type
- `AccountSection.tsx` - the Settings section (sign-in flow / account +
  license rows / the "Bleeding edge builds" switch, for an active license on a
  build that updates itself / on a bleeding edge build with it off, the download of
  the regular version / sign out). Mounted by `app/SettingsOverlay.tsx` via
  SettingsPage's `accountSection` prop (components/ cannot import license/ - module DAG).
- `accountPurpose.ts` - `accountHasPurpose()`: false on a Steam build while
  share is paused (`share/paused.ts`), when the account has nothing to do. Then
  `app/SettingsOverlay.tsx` passes no Account section and `useAuth` checks no
  stored token (`validateStoredToken`).
- `SignInNudge.tsx` - headless publisher (`return null`) of the
  "Automatic updates / Sign in" notification (`SIGNIN_NUDGE_NOTIFICATION_ID`,
  priority 0 so the update-ready card stacks above it). Shown once per
  install (`alreadyShown` / `onShown`, persisted by the host in
  AppSettings, #592); the action deep-links Settings to Account. Mounted via
  `app/AppBridges.tsx` (`SignInNudgeBridge`).

## Dependencies

`auth` (magic-link service + `AuthState`), `notifications`, `components`, `theme`.

## Testing

`js/tests/license-account.test.tsx`. All network is injectable
(`requestMagicLinkImpl`, `pollMagicLinkStatusImpl`, `fetchEntitlementsImpl`,
`openUrlImpl`).
