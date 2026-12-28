#!/bin/bash
# prove-mic.sh <Magerie.app> <its commit> <wav> <new folder>: is the microphone let go? In the real app, with no
# window and no microphone: a copy of the app, its speech library built from the same commit's source over
# stand-in-mic.swift. Two cases, and the log of each:
#   close  the script is torn down while the talk key is held (App::TearDownJavaScript: a window's close and a reload
#          are that one path, and the app lives on after both). The mic and the transcriber must end.
#   late   Close comes while macOS still asks for the microphone, the yes after it. The mic must not open.
# Exit 0 when both hold.
set -u
HERE=$(cd "$(dirname "$0")" && pwd); APP=$1 REV=$2 WAV=$3 X=$4
mkdir "$X" || exit 2
mkdir -p "$X/home" "$X/t" "$X/lib"
cp -cR "$APP" "$X/Magerie.app"
for f in $(git -C "$HERE" ls-tree --full-tree --name-only "${REV}:src/platform/apple/speech" | grep "\.swift$"); do
    git -C "$HERE" show "${REV}:src/platform/apple/speech/$f" > "$X/lib/$f" || exit 2
done
node "$HERE/stand-in-source.mjs" "$X/lib" || exit 2
cp "$HERE/stand-in-mic.swift" "$X/lib/"
SDK=$(ls -d /Library/Developer/CommandLineTools/SDKs/MacOSX26*.sdk | tail -1)
DYLIB=$X/Magerie.app/Contents/Frameworks/libMagerieSpeech.dylib
DEVELOPER_DIR=/Library/Developer/CommandLineTools xcrun --sdk "$SDK" swiftc -O -emit-library -module-name MagerieSpeech \
    -target arm64-apple-macos26.0 -Xlinker -install_name -Xlinker @rpath/libMagerieSpeech.dylib \
    "$X"/lib/*.swift -o "$X/lib/new.dylib" 2> "$X/lib/build.log" || { tail "$X/lib/build.log"; exit 2; }
mv "$X/lib/new.dylib" "$DYLIB"
# Never the real one: the library in the copy must be the stand-in's.
grep -q StandInEngine "$DYLIB" && ! nm -u "$DYLIB" | grep -qE 'AVAudioEngine$|AVCaptureDevice$' || { echo "the library still has the real microphone"; exit 2; }

M=$X/Magerie.app/Contents/Resources/bin/magerie
unset MAGERIE_VOICE_WAV MAGERIE_VOICE_SCRIPT STANDIN_MIC_GRANT
mg() { HOME=$X/home TMPDIR=$X/t/ MAGERIE_DEV_UI=1 STANDIN_MIC_WAV=$WAV STANDIN_MIC_LOG=$LOG "$M" "$@"; }
ui() { mg --target prove ui "$@" > /dev/null; }
ms() { perl -MTime::HiRes=time -e 'print int(time * 1000)'; }
show() { awk -v z="$1" '{ t = $1 - z; $1 = ""; printf "%7d ms %s\n", t, $0 }' "$LOG" | awk '!/transcriber (volatile|revise)/'; }
trap 'mg -i prove stop --discard > /dev/null 2>&1' EXIT
BAD=0

LOG=$X/close.log
mg start --name prove > /dev/null || exit 2
sleep 2; ui click voice-notes-open; sleep 1; ui key Backquote down; sleep 10
grep -q "mic open" "$LOG" || { echo "close: the talk never began"; exit 2; }
AT=$(ms); ui reload; sleep 12
echo "== close: torn down with the talk key held, at 0 ms"; show "$AT"
LAST=$(awk -v z="$AT" '/mic on|transcriber (volatile|final)/ && $1 > z + 2000' "$LOG" | wc -l | tr -d ' ')
if grep -q "mic closed" "$LOG" && grep -q "transcriber ended" "$LOG" && [ "$LAST" = 0 ]; then echo "close: OK, both ended"
else echo "close: BAD, still listening"; BAD=1; fi
mg -i prove stop --discard > /dev/null 2>&1; sleep 2

LOG=$X/late.log; export STANDIN_MIC_GRANT=$X/yes
mg start --name prove > /dev/null || exit 2
sleep 2; ui click voice-notes-open; sleep 1; ui key Backquote down; sleep 2
grep -q "mic asked" "$LOG" || { echo "late: the microphone was never asked for"; exit 2; }
AT=$(ms); ui key Backquote up; ui click voice-notes-close; sleep 1.5; touch "$X/yes"; sleep 8
echo "== late: Close at 0 ms, the yes after it"; show "$AT"
grep -q "mic granted" "$LOG" || { echo "late: the yes never came"; exit 2; }
if grep -q "mic open" "$LOG"; then echo "late: BAD, the mic opened after Close"; BAD=1; else echo "late: OK, the mic never opened"; fi
exit $BAD
