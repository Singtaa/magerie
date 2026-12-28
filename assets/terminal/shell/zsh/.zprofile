# The user's .zprofile, with their ZDOTDIR (see .zshenv here).
if [[ -n ${MAGERIE_USER_ZDOTDIR+x} ]]; then ZDOTDIR=$MAGERIE_USER_ZDOTDIR; else unset ZDOTDIR; fi
if [[ -r ${ZDOTDIR:-$HOME}/.zprofile ]]; then source "${ZDOTDIR:-$HOME}/.zprofile"; fi
if [[ -n ${ZDOTDIR+x} ]]; then export MAGERIE_USER_ZDOTDIR=$ZDOTDIR; else unset MAGERIE_USER_ZDOTDIR; fi
ZDOTDIR=$MAGERIE_SHELL_ZDOTDIR
