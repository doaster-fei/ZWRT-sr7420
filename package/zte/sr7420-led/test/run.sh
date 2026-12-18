#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
#
# Host-side functional test for /usr/sbin/sr7420-led and the rpcd plugin.
#
# It fakes the LED sysfs tree, the i2c frame attribute and the "uci" and
# "jsonfilter" command line tools, then exercises the real scripts.  This runs
# on a development host (no target hardware needed):
#
#   ./test/run.sh
#
# The frame traces are checked byte for byte against the vendor protocol
# implemented in files/sr7420-led.

set -u

TESTDIR=$(cd "$(dirname "$0")" && pwd)
PKGDIR=$(dirname "$TESTDIR")
FILES=$PKGDIR/files
LIVE=$FILES/sr7420-led
RPCD=$FILES/luci.sr7420-led
CONFIG=$FILES/sr7420-led.config

TMP=$(mktemp -d /tmp/sr7420-led-test.XXXXXX) || exit 1
trap 'rm -rf "$TMP"' EXIT INT TERM

BIN=$TMP/bin
mkdir -p "$BIN"

# ---------------------------------------------------------------------------
# fake uci / jsonfilter / logger
# ---------------------------------------------------------------------------

cat > "$BIN/uci" <<'UCIEOF'
#!/bin/sh
# Minimal fake of the OpenWrt uci CLI used by the sr7420-led test harness.
DB=$SR7420_TEST_UCI_DB
[ "$1" = "-q" ] && shift
cmd=$1
[ $# -gt 0 ] && shift

case "$cmd" in
get)
	[ $# -ge 1 ] || exit 1
	line=$(grep -m1 -F "$1=" "$DB" 2>/dev/null) || exit 1
	[ -n "$line" ] || exit 1
	printf '%s\n' "${line#*=}"
	;;
set)
	[ $# -ge 1 ] || exit 1
	key=${1%%=*}
	grep -v -F "$key=" "$DB" > "$DB.new" 2>/dev/null
	printf '%s\n' "$1" >> "$DB.new"
	sort -o "$DB" "$DB.new"
	rm -f "$DB.new"
	;;
commit)
	exit 0
	;;
show)
	[ $# -ge 1 ] || exit 1
	prefix=$1.
	while IFS= read -r line; do
		case "$line" in
		"$prefix"*)
			rest=${line#"$prefix"}
			case "$rest" in
			*.*) ;;
			*=scene) printf '%s\n' "$line" ;;
			esac
			;;
		esac
	done < "$DB"
	;;
*)
	exit 1
	;;
esac
UCIEOF

cat > "$BIN/jsonfilter" <<'PYEOF'
#!/usr/bin/env python3
import json, sys

data = None
expr = None
args = sys.argv[1:]
i = 0
while i < len(args):
    if args[i] == '-s':
        data = args[i + 1]
        i += 2
    elif args[i] == '-e':
        expr = args[i + 1]
        i += 2
    else:
        i += 1

if data is None or expr is None:
    sys.exit(1)

try:
    obj = json.loads(data)
except Exception:
    sys.exit(1)

path = expr
if path.startswith('@.'):
    path = path[2:]
elif path.startswith('@'):
    path = path[1:]

value = obj
for key in [part for part in path.split('.') if part]:
    if not isinstance(value, dict) or key not in value:
        sys.exit(1)
    value = value[key]

if isinstance(value, bool):
    print('true' if value else 'false')
elif isinstance(value, (dict, list)):
    print(json.dumps(value))
else:
    print(value)
PYEOF

cat > "$BIN/logger" <<'EOF'
#!/bin/sh
[ -n "${SR7420_TEST_LOG:-}" ] && printf '%s\n' "$*" >> "$SR7420_TEST_LOG"
exit 0
EOF

chmod +x "$BIN/uci" "$BIN/jsonfilter" "$BIN/logger"

# ---------------------------------------------------------------------------
# fake sysfs tree
# ---------------------------------------------------------------------------

LEDS=$TMP/sys/class/leds
I2C=$TMP/sys/bus/i2c/devices
STATE=$TMP/run
TRACE=$TMP/frames.trace
UCI_DB=$TMP/uci.db
: > "$TRACE"

mkdir -p "$LEDS/sr7420::rgb" "$LEDS/sr7420:red:status" "$LEDS/sr7420:white:status" "$I2C/0-0038" "$STATE"
echo 0 > "$LEDS/sr7420::rgb/brightness"
echo 255 > "$LEDS/sr7420::rgb/max_brightness"
echo 'none timer [heartbeat] default-on' > "$LEDS/sr7420::rgb/trigger"
echo 'red green blue' > "$LEDS/sr7420::rgb/multi_index"
echo '255 255 255' > "$LEDS/sr7420::rgb/multi_intensity"
for led in red white; do
	echo 0 > "$LEDS/sr7420:$led:status/brightness"
	echo 'none [timer] heartbeat default-on' > "$LEDS/sr7420:$led:status/trigger"
	echo 500 > "$LEDS/sr7420:$led:status/delay_on"
	echo 500 > "$LEDS/sr7420:$led:status/delay_off"
done
: > "$I2C/0-0038/frame"

# Convert the real package seed config into the fake uci database.
python3 - "$CONFIG" "$UCI_DB" <<'PYEOF'
import sys

src, dst = sys.argv[1], sys.argv[2]
prefix = 'sr7420-led'
section = None
lines = []

with open(src) as fh:
    for raw in fh:
        line = raw.rstrip('\n')
        stripped = line.strip()
        if not stripped or stripped.startswith('#'):
            continue
        parts = stripped.split()
        if parts[0] == 'config':
            section = parts[2].strip("'")
            lines.append('%s.%s=%s' % (prefix, section, parts[1]))
        elif parts[0] == 'option':
            key = parts[1]
            value = stripped.split(None, 2)[2].strip("'")
            lines.append('%s.%s.%s=%s' % (prefix, section, key, value))
        elif parts[0] == 'list':
            key = parts[1]
            value = stripped.split(None, 2)[2].strip("'")
            lines.append('%s.%s.%s=%s' % (prefix, section, key, value))

with open(dst, 'w') as fh:
    fh.write('\n'.join(sorted(lines)) + '\n')
PYEOF

env_common() {
	PATH="$BIN:$PATH" \
	SR7420_LED_ROOT="$LEDS" \
	SR7420_LED_FRAME_GLOB="$I2C/*-0038/frame" \
	SR7420_LED_STATE_DIR="$STATE" \
	SR7420_LED_TRACE="$TRACE" \
	SR7420_TEST_UCI_DB="$UCI_DB" \
	SR7420_TEST_LOG="$TMP/syslog" \
	SR7420_LED="$LIVE" \
	"$@"
}

led() { env_common sh "$LIVE" "$@"; }
rpcd() { env_common sh "$RPCD" "$@"; }

PASS=0
FAIL=0

check() {
	if [ "$2" = "$3" ]; then
		PASS=$((PASS + 1))
		printf 'PASS  %s\n' "$1"
	else
		FAIL=$((FAIL + 1))
		printf 'FAIL  %s\n        expected: %s\n        actual:   %s\n' "$1" "$2" "$3"
	fi
}

frame_bytes() { cat "$I2C/0-0038/frame"; }

json_ok() {
	python3 -c 'import json,sys; json.load(sys.stdin)' 2>/dev/null
}

# ---------------------------------------------------------------------------
# tests
# ---------------------------------------------------------------------------

echo '== scene / frame encoding =='
led scene startup
check 'STARTUP frame = flow white 100% slow' '04ffffff64050000' "$(frame_bytes)"

led preview 1 255 0 0 50 3
check 'preview breathe red, 50%, speed 3' '01ff000032030000' "$(frame_bytes)"

led color 0 255 0 30
check 'solid green, brightness 30' '0000ff001e050000' "$(frame_bytes)"

led frame 12abcdef64050000
check 'raw frame pass-through' '12abcdef64050000' "$(frame_bytes)"

led off
check 'vendor all-off frame' 'fe00000000040000' "$(frame_bytes)"

led scene offline
check 'OFFLINE scene = breathe red' '01ff000064050000' "$(frame_bytes)"

led scene nobreak
check 'NOBREAK scene = off' 'fe00000000040000' "$(frame_bytes)"

echo '== modes / brightness / speed keep the other fields =='
led scene startup >/dev/null 2>&1
led mode 3
check 'mode change keeps colour/brightness' '03ffffff64050000' "$(frame_bytes)"
led bright 20
check 'brightness change keeps mode/colour' '03ffffff14050000' "$(frame_bytes)"
led speed 1
check 'speed change keeps mode/colour/brightness' '03ffffff14010000' "$(frame_bytes)"

echo '== blink twice restores the scene =='
led scene startup >/dev/null 2>&1
: > "$TRACE"
led blink 2 20 20
check 'blink sends 2x (on,off) and restores' '5' "$(wc -l < "$TRACE" | tr -d ' ')"
check 'last traced frame is the restored scene' '04ffffff64050000' "$(tail -n 1 "$TRACE")"

echo '== status / config JSON =='
if led status json | json_ok; then
	check 'status JSON is valid' 0 0
else
	check 'status JSON is valid' 0 1
fi
check 'status reports the MCU online' '1' "$(led status json | python3 -c 'import json,sys; print(json.load(sys.stdin)["mcu"])')"
check 'status reports the applied scene' 'startup' "$(led status json | python3 -c 'import json,sys; print(json.load(sys.stdin)["scene"])')"

if led config | json_ok; then
	check 'config JSON is valid' 0 0
else
	check 'config JSON is valid' 0 1
fi
check 'config has 9 vendor scenes' '9' \
	"$(led config | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["scenes"]))')"
check 'config scene count includes the extra scene' '10' \
	"$(led set-scene testscene 2 10 20 30 40 2 1 >/dev/null 2>&1; led config | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["scenes"]))')"

echo '== configuration writes =='
led set-global night_start 22:30
check 'set-global night_start' '22:30' \
	"$(led config | python3 -c 'import json,sys; print(json.load(sys.stdin)["global"]["night_start"])')"
led set-global ready_delay 12
check 'set-global ready_delay' '12' \
	"$(led config | python3 -c 'import json,sys; print(json.load(sys.stdin)["global"]["ready_delay"])')"
led set-global boot_scene night
check 'set-global boot_scene' 'night' \
	"$(led config | python3 -c 'import json,sys; print(json.load(sys.stdin)["global"]["boot_scene"])')"

echo '== validation =='
led preview 9 0 0 0 0 0 >/dev/null 2>"$TMP/err"; rc=$?
check 'undefined LedMode 9 rejected' '2' "$rc"
led preview 0 256 0 0 0 0 >/dev/null 2>&1; rc=$?
check 'red > 255 rejected' '2' "$rc"
led bright 101 >/dev/null 2>&1; rc=$?
check 'brightness > 100 rejected' '2' "$rc"
led speed 6 >/dev/null 2>&1; rc=$?
check 'speed 6 rejected' '2' "$rc"
led set-global night_start 25:00 >/dev/null 2>&1; rc=$?
check 'invalid HH:MM rejected' '2' "$rc"
led set-global boot_scene nosuchscene >/dev/null 2>&1; rc=$?
check 'unknown scene reference rejected' '2' "$rc"
led scene nosuchscene >/dev/null 2>&1; rc=$?
check 'unknown scene rejected' '2' "$rc"
led set-scene main 0 1 2 3 40 2 1 >/dev/null 2>&1; rc=$?
check 'reserved scene name main rejected' '2' "$rc"

echo '== GPIO status LEDs =='
led gpio red on
check 'red on -> brightness 1' '1' "$(cat "$LEDS/sr7420:red:status/brightness")"
led gpio red off
check 'red off -> brightness 0' '0' "$(cat "$LEDS/sr7420:red:status/brightness")"
led gpio red timer 300 700
check 'red timer trigger' 'timer' "$(cat "$LEDS/sr7420:red:status/trigger")"
check 'red timer delay_on' '300' "$(cat "$LEDS/sr7420:red:status/delay_on")"
check 'red timer delay_off' '700' "$(cat "$LEDS/sr7420:red:status/delay_off")"
led gpio red on
led gpio white blink 2 20 20
check 'white blink restores brightness' '0' "$(cat "$LEDS/sr7420:white:status/brightness")"

echo '== disabled scene / missing MCU / empty config =='
led set-scene disabled 0 255 0 0 100 5 0 >/dev/null 2>&1
led scene disabled
check 'scene with enable=0 sends the off frame' 'fe00000000040000' "$(frame_bytes)"

mv "$I2C/0-0038/frame" "$TMP/frame.saved"
led off >/dev/null 2>&1; rc=$?
check 'off without MCU exits non-zero' '1' "$rc"
check 'status reports mcu=0 without the frame node' '0' \
	"$(led status json | python3 -c 'import json,sys; print(json.load(sys.stdin)["mcu"])')"
mv "$TMP/frame.saved" "$I2C/0-0038/frame"

: > "$TMP/empty.db"
check 'config JSON valid without uci config' '0' \
	"$(env PATH="$BIN:$PATH" SR7420_LED_ROOT="$LEDS" SR7420_LED_FRAME_GLOB="$I2C/*-0038/frame" SR7420_LED_STATE_DIR="$STATE" SR7420_TEST_UCI_DB="$TMP/empty.db" SR7420_LED="$LIVE" sh "$LIVE" config | json_ok; echo $?)"

echo '== events =='
led scene startup >/dev/null 2>&1
led event offline
check 'event offline -> OFFLINE frame' '01ff000064050000' "$(frame_bytes)"
check 'event offline -> red LED on' '1' "$(cat "$LEDS/sr7420:red:status/brightness")"
led event ready
check 'event ready -> STARTUP frame' '04ffffff64050000' "$(frame_bytes)"
check 'event ready -> white LED on' '1' "$(cat "$LEDS/sr7420:white:status/brightness")"

echo '== rpcd plugin =='
if rpcd list | json_ok; then
	check 'rpcd list JSON is valid' 0 0
else
	check 'rpcd list JSON is valid' 0 1
fi
check 'rpcd list has status' '1' \
	"$(rpcd list | python3 -c 'import json,sys; print(int("status" in json.load(sys.stdin)))')"
if printf '' | rpcd call status | json_ok; then
	check 'rpcd call status JSON is valid' 0 0
else
	check 'rpcd call status JSON is valid' 0 1
fi
printf '{"mode":2,"red":1,"green":2,"blue":3,"bright":40,"speed":2}' |
	rpcd call preview | grep -q '"ok":1'
check 'rpcd preview ok' 0 $?

printf '{"name":"startup","mode":4,"red":0,"green":248,"blue":248,"bright":90,"speed":3,"enable":1}' |
	rpcd call set_scene | grep -q '"ok":1'
check 'rpcd set_scene ok' 0 $?
check 'rpcd set_scene updated uci' '4' "$(led config | python3 -c 'import json,sys; print([s for s in json.load(sys.stdin)["scenes"] if s["name"]=="startup"][0]["mode"])')"

printf '{"key":"enabled","value":"0"}' | rpcd call set_global | grep -q '"ok":1'
check 'rpcd set_global ok' 0 $?
printf '{"key":"enabled","value":"1"}' | rpcd call set_global >/dev/null

printf '{"led":"red","state":"on","count":2,"on_ms":20,"off_ms":20}' |
	rpcd call set_gpio | grep -q '"ok":1'
check 'rpcd set_gpio on ok' 0 $?

printf '{}' | rpcd call nosuchmethod | grep -q '"ok":0'
check 'rpcd unknown method reports an error' 0 $?

echo '== dump for the LuCI render check =='
led config > "$TMP/config.json" 2>/dev/null
led status json > "$TMP/status.json" 2>/dev/null
if [ -n "${SR7420_TEST_DUMP:-}" ]; then
	mkdir -p "$SR7420_TEST_DUMP"
	cp "$TMP/config.json" "$TMP/status.json" "$SR7420_TEST_DUMP/"
fi

echo
printf '== %d passed, %d failed ==\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
