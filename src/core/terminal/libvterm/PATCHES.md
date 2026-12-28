# Vendored libvterm — provenance + local patches

**Upstream:** libvterm 0.3.3 (Paul "LeoNerd" Evans, MIT license — see LICENSE).
Fetched from the archived mirror `github.com/neovim/libvterm`, tag `v0.3.3`.
`src/encoding/*.inc` were generated once at vendor time with the upstream
`tbl2inc_c.pl` script from the checked-in `.tbl` sources; `fullwidth.inc` ships
pre-generated upstream.

Vendored 2026-08-18 for the Terminal node (#561 P1). Do NOT reformat or
"clean up" these files — keep the diff against upstream minimal so patches stay
auditable. Every local change is marked `MAGERIE PATCH` in-source and listed
here.

## Patch 1: DEC private mode 2026 — synchronized output

Upstream 0.3.3 silently drops `DECSET/DECRST ?2026` and DECRQM-replies "not
recognized". The unrecognised-CSI fallback API can NOT intercept it (unknown
DEC modes die inside `set_dec_mode` before fallbacks fire), so this must be a
source patch. Modeled on Neovim's vendored-vterm implementation
(neovim/neovim#38284).

- `include/vterm.h`: new `VTERM_PROP_SYNCOUTPUT` (bool) appended to `VTermProp`.
- `src/vterm_internal.h`: `syncoutput:1` bit in the state mode struct.
- `src/state.c`:
  - `set_dec_mode`: `case 2026` sets the bit and fires the termprop.
  - `request_dec_mode`: `case 2026` replies with the live value (so DECRQM
    probes — Claude Code's detection path — see "supported").
  - `vterm_state_reset`: clears the bit.

The embedder consumes `VTERM_PROP_SYNCOUTPUT` in its `settermprop` callback:
true = hold screen updates; false = flush a full repaint immediately
(Neovim's terminal.c is the reference consumer).

## Why upstream 0.3.3 and not Neovim's fork

Neovim's fork (src/nvim/vterm) is more current (kitty keyboard, utf8proc
widths) but is entangled with nvim internals (schar_T, utf_ptr2cells_len,
termkey) and is not liftable. Upstream is standalone, and also keeps
`vterm_state_send_selection` (OSC 52 reply direction) which the fork removed.
Candidates for future patches, in order of likely need: refreshed wcwidth /
fullwidth tables (upstream's are ~Unicode 9, emoji widths drift), kitty
keyboard protocol. The emulation core is wrapped behind TerminalEngine so
libghostty-vt can replace the whole directory when it stabilizes cross-platform.
