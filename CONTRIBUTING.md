# Taking part

**Bug reports and ideas:** open an issue. Say what you did, what you saw and what you expected, with your system and Magerie's version. A small `.mage` file that shows the problem helps most. Check it for anything private first, and a log too: both can hold file paths, names and addresses, and a board holds its pictures.

**Code is welcome.** Work on a branch off `origin/main`. If you branched from a different base, pass `--affected-base <ref>` or `-AffectedBase <ref>` when testing. A pull request that is easy to take:

- does one thing. For something big, open an issue first, so we can agree on the way before you spend your time.
- brings a test that fails without the change ([js/tests/README.md](js/tests/README.md)).
- passes `./test.sh --affected` (Windows `.\test.ps1 -Affected`). Run `./test.sh` or `.\test.ps1` if asked or if you changed `src/` and no tests ran. [BUILD.md](BUILD.md#test) has examples. If you have only one of the two systems, say which one and we’ll try the other.
- shows a picture or a short clip when something looks different.

The [static checks](scripts/run-gates.mjs) enforce module boundaries, including imports through each module’s entry point. Avoid em dashes in Markdown, dates and history in comments, and links to missing files. Follow the instructions in any failed check.

AI-written code is fine, if you have read it, tried it and can answer for it.

We read every line before we run it, so no robot answers your pull request, and it can take a few days.

**The terms:** your code stays yours, and it comes in under Magerie's own license: the GPL-3.0 with the [added permissions](LICENSE-EXCEPTION.md). Send only what you wrote or may pass on.

**Security problems:** "Report a vulnerability" under the Security tab, never an open issue or a pull request.
