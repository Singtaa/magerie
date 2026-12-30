# Taking part

**Bug reports and ideas:** open an issue. Say what you did, what you saw and what you expected, with your system and Magerie's version. A small `.mage` file that shows the problem helps most. Check it for anything private first, and a log too: both can hold file paths, names and addresses, and a board holds its pictures.

**Code is welcome.** Work on a branch off `origin/main`. If you branched from a different base, pass `--affected-base <ref>` or `-AffectedBase <ref>` when testing. A pull request that is easy to take:

- does one thing. For something big, open an issue first, so we can agree on the way before you spend your time.
- brings a test that fails without the change, in `js/tests/<name>.test.tsx`. Add `import "./<name>.test"` to `js/tests/index.tsx`, above `import "./bootstrap"`, or the run stops ([js/tests/README.md](js/tests/README.md)).
- passes `./test.sh --affected` (Windows `.\test.ps1 -Affected`). Run `./test.sh` or `.\test.ps1` if it ends with exit 3, which means the change needs every test, or if you changed `src/` and no tests ran. [BUILD.md](BUILD.md#test) has examples. If you have only one of the two systems, say which one and we’ll try the other.
- shows a picture or a short clip when something looks different.

Before you push, these are quick on their own:

```bash
cd js
npx tsc --noEmit    # types
npm run lint        # the rules below
```

What the lint and the [static checks](scripts/run-gates.mjs) hold you to:

- TypeScript: 4 spaces, double quotes, no semicolons. This one is by eye, no check does it.
- Colors come from the theme, never a raw hex value.
- A file stays under 1500 lines. A few older ones have their own limit.
- Import another module only through its entry file.
- No em dashes in Markdown or in the interface's text, no dates or history in comments, no links to missing files.

A failed check says how to fix it.

AI-written code is fine, if you have read it, tried it and can answer for it.

We read every line before we run it, so no robot answers your pull request, and it can take a few days.

**The terms:** your code stays yours, and it comes in under Magerie's own license: the GPL-3.0 with the [added permissions](LICENSE-EXCEPTION.md). Send only what you wrote or may pass on.

**Security problems:** "Report a vulnerability" under the Security tab, never an open issue or a pull request.
