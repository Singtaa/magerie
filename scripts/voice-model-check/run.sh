#!/bin/bash
# Voice Notes on a Mac without Apple's speech model, for real: a language this Mac has no model for is
# chosen for this process alone (-AppleLocale, no setting changes), its model is downloaded by macOS, and a
# made voice is heard in it. No mic, no sound, no window. Takes an Apple download (hundreds of MB), so it is
# run by hand, not by test.sh. Afterwards the language is let go of; macOS deletes the files when it likes.
#   scripts/voice-model-check/run.sh [folder with the speech sources]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
src=${1:-$here/../../src/platform/apple/speech}
# Older sources, to compare with, have no SpeechWait: this checkout's goes with them.
wait=
[ -e "$src/SpeechWait.swift" ] || wait=$here/../../src/platform/apple/speech/SpeechWait.swift
work=$(mktemp -d "${TMPDIR:-/tmp}/voice-model-check.XXXXXX")
trap 'rm -rf "$work"' EXIT
sdk=$(ls -d /Library/Developer/CommandLineTools/SDKs/MacOSX26*.sdk | tail -1)
DEVELOPER_DIR=/Library/Developer/CommandLineTools xcrun --sdk "$sdk" swiftc -O -parse-as-library -target "$(uname -m)-apple-macos26.0" "$src"/*.swift ${wait:+"$wait"} "$here/main.swift" -o "$work/built"
# In an app bundle with English words alone, as Magerie is: macOS then says en_FR for a French Mac.
mkdir -p "$work/Check.app/Contents/MacOS"
mv "$work/built" "$work/Check.app/Contents/MacOS/Check"
cat > "$work/Check.app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.magerie.voice-model-check</string>
<key>CFBundleExecutable</key><string>Check</string>
<key>CFBundleDevelopmentRegion</key><string>en</string>
</dict></plist>
PLIST
check=$work/Check.app/Contents/MacOS/Check

# The rule for a download that never ends, with stand-ins: no network needed.
"$check" waits

say -v Samantha --file-format=WAVE --data-format=LEI16@16000 -o "$work/en.wav" "Please paint the green square blue."
"$check" have "$work/en.wav" "green square" -AppleLanguages '(en-US)' -AppleLocale en_US

lang=$("$check" missing fr_FR,it_IT,de_DE,es_ES) || { echo "this Mac has the model of every language tried"; exit 2; }
case $lang in
    fr_FR) voice=Thomas; words="Rends le carré vert un peu plus sombre."; expect=sombre ;;
    it_IT) voice=Alice; words="Rendi il quadrato verde un po' più scuro."; expect=scuro ;;
    de_DE) voice=Anna; words="Mach das grüne Quadrat ein wenig dunkler."; expect=dunkler ;;
    es_ES) voice=Mónica; words="Haz el cuadrado verde un poco más oscuro."; expect=oscuro ;;
esac
say -v "$voice" --file-format=WAVE --data-format=LEI16@16000 -o "$work/said.wav" "$words"
ok=0
"$check" get "$work/said.wav" "$expect" -AppleLanguages "(${lang/_/-})" -AppleLocale "$lang" || ok=1
"$check" release "$lang"
# Asked for twice at once, in another language: what Try again does while the first download still runs.
if other=$("$check" missing es_ES,de_DE,it_IT,fr_FR); then
    "$check" again "$other" || ok=1
    "$check" release "$other"
else
    echo "asked for twice: not tried, no other language is missing"
fi
exit $ok
