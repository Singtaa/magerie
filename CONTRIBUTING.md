# Taking part

**Bug reports and ideas:** open an issue. Say what you did, what you saw and what you expected, with your system and Magerie's version. A small `.mage` file that shows the problem helps most. Check it for anything private first, and a log too: both can hold file paths, names and addresses, and a board holds its pictures.

**Code is welcome.** A pull request that is easy to take:

- does one thing. For something big, open an issue first, so we can agree on the way before you spend your time.
- brings a test that fails without the change ([js/tests/README.md](js/tests/README.md)).
- passes `./test.sh --affected` (Windows: `.\test.ps1 -Affected`). When it says that a change needs all tests, run `./test.sh` (`.\test.ps1`). [BUILD.md](BUILD.md) has the setup. If you have only one of the two systems, say which: we try the other.
- shows a picture or a short clip when something looks different.

AI-written code is fine, if you have read it, tried it and can answer for it.

We read every line before we run it, so no robot answers your pull request, and it can take a few days.

**The terms:** your code stays yours, and it comes in under Magerie's own license: the GPL-3.0 with the [added permissions](LICENSE-EXCEPTION.md). Send only what you wrote or may pass on.

**Security problems:** "Report a vulnerability" under the Security tab, never an open issue or a pull request.
