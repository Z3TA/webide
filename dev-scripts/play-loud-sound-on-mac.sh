#!/bin/bash
# Chimes loudly on the Mac's internal speakers, even if the default output is something else.
# Stops after 10 seconds, or as soon as the laptop lid is closed. Stays silent if it's already closed.
# Usage: dev-scripts/play-loud-sound-on-mac.sh
#
# To make Claude Code chime when it's done (open the lid when you walk away), add this hook to
# .claude/settings.local.json in the project, then type /hooks in Claude Code or restart it. Requires jq.
# It stays quiet while background tasks are still running.
#
#   {
#     "hooks": {
#       "Stop": [{ "hooks": [{
#         "type": "command",
#         "command": "if jq -e '(.background_tasks // []) | length == 0' >/dev/null; then \"$CLAUDE_PROJECT_DIR\"/dev-scripts/play-loud-sound-on-mac.sh; fi",
#         "async": true,
#         "timeout": 30
#       }] }]
#     }
#   }

max_seconds=10

function lid_is_closed() {
	ioreg -r -k AppleClamshellState -d 4 | grep -q '"AppleClamshellState" = Yes'
}

if lid_is_closed; then
	echo "Not playing: the lid is closed"
	exit 0
fi

work_dir="$(mktemp -d)"
player_pid=""

function clean_up() {
	if [ -n "$player_pid" ]; then kill "$player_pid" 2>/dev/null; fi
	rm -rf "$work_dir"
}
trap clean_up EXIT
trap 'exit 130' INT TERM HUP

afconvert -f WAVE -d LEI16 /System/Library/Sounds/Glass.aiff "$work_dir/chime.wav" || exit 1

# The system sound is quiet, so amplify it (the peaks clip on purpose)
python3 -I - "$work_dir/chime.wav" "$work_dir/chime-loud.wav" <<'PYTHON' || exit 1
import array, sys, wave
source = wave.open(sys.argv[1], 'rb')
params = source.getparams()
samples = array.array('h', source.readframes(params.nframes))
gain = 6 * 32767.0 / max(abs(s) for s in samples)
loud = array.array('h', (max(-32768, min(32767, int(s * gain))) for s in samples))
target = wave.open(sys.argv[2], 'wb')
target.setparams(params)
target.writeframes(loud.tobytes())
PYTHON

# Repeats the chime until the time is up. Killing the process silences it immediately
osascript -l JavaScript - "$work_dir/chime-loud.wav" "$max_seconds" <<'JXA' &
ObjC.import('AppKit');
function run(argv) {
  var sound = $.NSSound.alloc.initWithContentsOfFileByReference(argv[0], true);
  sound.setPlaybackDeviceIdentifier($('AppleHDAEngineOutput:1B,0,1,1:0'));
  var stopAt = Date.now() + Number(argv[1]) * 1000;
  while (Date.now() < stopAt) {
    sound.stop;
    if (!sound.play) throw new Error('Could not play on the internal speakers');
    delay(Math.min(2, (stopAt - Date.now()) / 1000));
  }
  sound.stop;
}
JXA
player_pid=$!

while kill -0 "$player_pid" 2>/dev/null; do
	if lid_is_closed; then
		echo "Stopped: the lid was closed"
		exit 0
	fi
	sleep 0.1
done

wait "$player_pid"
status=$?
player_pid=""
exit $status
