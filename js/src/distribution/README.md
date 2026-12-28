# js/src/distribution/

What this build offers, by how it was distributed (#922 M6): a direct build
(magerie.com, Sparkle / Velopack updates) or a Steam build
(`MAGERIE_STEAM_BUILD`, Steam owns updates and licenses).

- `offersUpdates()`: the app's own update controls (About's Check for Updates).
- `updatesItself()`: this very app installs updates: a build we released, not
  one made from source.
- `isEdgeBuild()`: a bleeding edge build, by its fourth version part (A.B.C.N).
- `offersPurchase()`: a path to buy on magerie.com (Account's Get Early Access).
- `accountLinksLicense()`: an account links the install to its license (the
  Account copy says so); on Steam an account is for publishing only.
- `offersSignInNudge()`: the sign-in-for-updates card.

This is the only module that reads `magerie.buildFlavor`: lint
(`no-restricted-properties`) bans it everywhere else, so a new surface asks
here instead of writing a fourth inline check.

Dependencies: the native contract (`magerie.buildFlavor`, `magerie.version`). Tests:
`js/tests/distribution-steam.test.tsx`, `js/tests/license-account.test.tsx`.
