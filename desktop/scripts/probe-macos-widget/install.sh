#!/bin/bash
# 把 build.sh 的产物装到 ~/Library/Developer/ForsionWidgetProbe、注册、启动一次(写快照 + 刷新时间线);
# ./install.sh <输出目录> adhoc devid   装
# ./install.sh --clean                   卸:杀进程、注销、删包和快照、重新注册 /Applications/Forsion.app(防 scheme 被抢)
set -uo pipefail
LSR=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
D=$HOME/Library/Developer/ForsionWidgetProbe
if [ "${1:-}" = --clean ]; then
  pkill -f "ForsionWidgetProbe-.*/Contents/MacOS/Electron"
  for a in "$D"/ForsionWidgetProbe-*.app; do [ -d "$a" ] && $LSR -u "$a"; done
  rm -rf "$D" "$HOME/Library/Application Support/ForsionWidgetProbe"
  [ -d /Applications/Forsion.app ] && $LSR -f /Applications/Forsion.app
  echo cleaned; exit 0
fi
OUT=$1; shift; mkdir -p "$D"
for ARM in "$@"; do
  pkill -f "ForsionWidgetProbe-$ARM.app/Contents/MacOS/Electron"
  $LSR -u "$OUT/ForsionWidgetProbe-$ARM.app" 2>/dev/null
  rm -rf "$D/ForsionWidgetProbe-$ARM.app" && ditto "$OUT/ForsionWidgetProbe-$ARM.app" "$D/ForsionWidgetProbe-$ARM.app"
  $LSR -f "$D/ForsionWidgetProbe-$ARM.app" && open "$D/ForsionWidgetProbe-$ARM.app"
done
sleep 6
pluginkit -mAvvv -p com.apple.widgetkit-extension | grep -A1 widgetprobe
tail -12 "$HOME/Library/Logs/ForsionWidgetProbe.log"
