# The user's .zshrc, with their ZDOTDIR (see .zshenv here). The system zshrc
# ran before this with ZDOTDIR pointing here: macOS's sets HISTFILE from it,
# so a HISTFILE in this folder goes back to the user's.
if [[ -n ${MAGERIE_USER_ZDOTDIR+x} ]]; then ZDOTDIR=$MAGERIE_USER_ZDOTDIR; else unset ZDOTDIR; fi
if [[ $HISTFILE == "$MAGERIE_SHELL_ZDOTDIR"/* ]]; then HISTFILE=${ZDOTDIR:-$HOME}/${HISTFILE:t}; fi
if [[ -r ${ZDOTDIR:-$HOME}/.zshrc ]]; then source "${ZDOTDIR:-$HOME}/.zshrc"; fi
if [[ -n ${ZDOTDIR+x} ]]; then export MAGERIE_USER_ZDOTDIR=$ZDOTDIR; else unset MAGERIE_USER_ZDOTDIR; fi
ZDOTDIR=$MAGERIE_SHELL_ZDOTDIR
if [[ ! -o login ]]; then
    if [[ -n $MAGERIE_SHELL_BIN ]]; then path=("$MAGERIE_SHELL_BIN/agents" "$MAGERIE_SHELL_BIN" ${path:#(${(b)MAGERIE_SHELL_BIN}|${(b)MAGERIE_SHELL_BIN}/agents)}); fi
    if [[ -n ${MAGERIE_USER_ZDOTDIR+x} ]]; then ZDOTDIR=$MAGERIE_USER_ZDOTDIR; else unset ZDOTDIR; fi
    unset MAGERIE_USER_ZDOTDIR MAGERIE_SHELL_ZDOTDIR MAGERIE_SHELL_BIN
fi
