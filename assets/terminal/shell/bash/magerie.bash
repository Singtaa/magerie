# Magerie Terminal node, bash (#1444): the bundle's bin goes first on PATH
# after the user's own start files run, so the `magerie` a shell finds is this
# app's, whatever a profile puts in front. A login bash takes no start file of
# ours, so the app starts bash interactive with --init-file this file, which
# reads what a login bash reads: /etc/profile, then the first of
# ~/.bash_profile, ~/.bash_login and ~/.profile. Sourced at the top level.
if [ -r /etc/profile ]; then . /etc/profile; fi
if [ -r ~/.bash_profile ]; then . ~/.bash_profile
elif [ -r ~/.bash_login ]; then . ~/.bash_login
elif [ -r ~/.profile ]; then . ~/.profile
fi
if [ -n "$MAGERIE_SHELL_BIN" ]; then
    # bin/agents (the claude / codex shims), then bin.
    __magerie_path=":$PATH:"
    for __magerie_dir in "$MAGERIE_SHELL_BIN/agents" "$MAGERIE_SHELL_BIN"; do
        while [ "${__magerie_path#*:"$__magerie_dir":}" != "$__magerie_path" ]; do
            __magerie_path="${__magerie_path%%:"$__magerie_dir":*}:${__magerie_path#*:"$__magerie_dir":}"
        done
    done
    __magerie_path="${__magerie_path#:}"
    PATH="$MAGERIE_SHELL_BIN/agents:$MAGERIE_SHELL_BIN:${__magerie_path%:}"
    PATH="${PATH%:}"
    export PATH
    unset __magerie_path __magerie_dir
fi
unset MAGERIE_SHELL_BIN
