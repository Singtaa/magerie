# assets/check-body/

Check Body profiles (docs/design/check-body.md): a standard a body is measured
against, written as data. One file a profile; the app lists them in the Check
Body panel, and a studio's own profile is a file it keeps anywhere and opens.

| File | What |
|------|------|
| `example-humanoid.json` | A neutral example on the stock `humanoid` skeleton template, round numbers to change. It shows every group and one kind Magerie does not measure yet (`edgeRings`), which reports "not checked". |

A rule is `{ id, check, ..numbers }`: the `id`, group names and numbers belong
to the profile; `check` names one of Magerie's kinds. `template` names a
skeleton template by id (`assets/skeleton-templates`), and `templateFile` gives
one beside the profile.
