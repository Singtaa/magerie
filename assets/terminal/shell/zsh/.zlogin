# The user's .zlogin, with their ZDOTDIR (see .zshenv here); the last start
# file of a login shell, so the bundle's bin goes first here, and ZDOTDIR
# is the user's from now on (their .zlogout, a zsh started inside this one).
if [[ -n ${MAGERIE_USER_ZDOTDIR+x} ]]; then ZDOTDIR=$MAGERIE_USER_ZDOTDIR; else unset ZDOTDIR; fi
if [[ -r ${ZDOTDIR:-$HOME}/.zlogin ]]; then source "${ZDOTDIR:-$HOME}/.zlogin"; fi
if [[ -n $MAGERIE_SHELL_BIN ]]; then path=("$MAGERIE_SHELL_BIN/agents" "$MAGERIE_SHELL_BIN" ${path:#(${(b)MAGERIE_SHELL_BIN}|${(b)MAGERIE_SHELL_BIN}/agents)}); fi
unset MAGERIE_USER_ZDOTDIR MAGERIE_SHELL_ZDOTDIR MAGERIE_SHELL_BIN
