#!/usr/bin/env bash
# Installs the APK on the running emulator, connects to a local server and checks the page opens.
set -euo pipefail
APP=io.github.spawmking24.bookadarr
mkdir -p android-screens
adb install -r bookadarr-android.apk
adb shell am start -W -n "$APP/.MainActivity"
sleep 5
adb exec-out screencap -p > android-screens/1-connect.png

tap() { # tap the centre of the first view whose dump line matches $1
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null
  read -r x y < <(adb shell cat /sdcard/ui.xml | python3 -c '
import re, sys
for node in re.findall(r"<node [^>]*>", sys.stdin.read()):
    if sys.argv[1] in node:
        a, b, c, d = map(int, re.search(r"bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node).groups())
        print((a + c) // 2, (b + d) // 2)
        break
else:
    sys.exit("not on screen: " + sys.argv[1])' "$1")
  adb shell input tap "$x" "$y"
}

tap 'class="android.widget.EditText"'
adb shell input text "10.0.2.2:8000"
adb shell input keyevent 66
sleep 25
adb exec-out screencap -p > android-screens/2-connected.png
adb shell uiautomator dump /sdcard/ui.xml >/dev/null
adb shell cat /sdcard/ui.xml > android-screens/ui.xml
grep -q "Username" android-screens/ui.xml
adb shell pidof "$APP"
