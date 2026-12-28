# Magerie Terminal node, zsh (#1444): the bundle's bin goes first on PATH
# after the user's own start files run, so the `magerie` a shell finds is this
# app's, whatever an rc file puts in front. The app starts zsh with ZDOTDIR
# pointing here (MAGERIE_USER_ZDOTDIR holds the user's, when they had one).
# Each file here runs the user's file of the same name with ZDOTDIR theirs,
# at the top level (a function would make their typeset and local declarations
# its own), then points ZDOTDIR back here so zsh reads the next file of ours.
# The last file read (.zlogin for a login shell, .zshrc otherwise) puts the
# bin first and gives ZDOTDIR back to the user for good.
MAGERIE_SHELL_ZDOTDIR=$ZDOTDIR
if [[ -n ${MAGERIE_USER_ZDOTDIR+x} ]]; then ZDOTDIR=$MAGERIE_USER_ZDOTDIR; else unset ZDOTDIR; fi
if [[ -r ${ZDOTDIR:-$HOME}/.zshenv ]]; then source "${ZDOTDIR:-$HOME}/.zshenv"; fi
if [[ -n ${ZDOTDIR+x} ]]; then export MAGERIE_USER_ZDOTDIR=$ZDOTDIR; else unset MAGERIE_USER_ZDOTDIR; fi
ZDOTDIR=$MAGERIE_SHELL_ZDOTDIR
