#!/bin/bash
# macOS 系统桌面小组件 0 号探针打包。用法:./build.sh adhoc|devid <输出目录>
# adhoc = codesign -s -(没 Team ID);devid = 钥匙串里的 Developer ID Application(只本机签,不公证、不带配置文件)。
# 产物 <输出目录>/ForsionWidgetProbe-<arm>.app:Electron 宿主 + PlugIns/ProbeWidget.appex + MacOS/widget-reload。
set -euo pipefail
ARM=${1:?adhoc|devid}; OUT=${2:?out dir}
HERE=$(cd "$(dirname "$0")" && pwd)
ELECTRON=${ELECTRON_APP:-$HERE/../../node_modules/electron/dist/Electron.app}
[ -d "$ELECTRON" ] || ELECTRON=/Users/$USER/Documents/Project/Forsion/Forsion-Genesis/desktop/node_modules/electron/dist/Electron.app
TEAM=F3DBC75233
HOST_ID=com.forsion.widgetprobe.$ARM; EXT_ID=$HOST_ID.widget
GROUP=${PROBE_GROUP:-$TEAM.com.forsion.widgetprobe.$ARM}
SCHEME=forsion-widget-probe-$ARM
if [ "$ARM" = devid ]; then
  SIGN=$(security find-identity -v -p codesigning | awk -F'"' '/Developer ID Application/{print $2; exit}')
  RT=(--options runtime --timestamp=none)
else SIGN=-; RT=(); fi
SDK=$(xcrun --sdk macosx --show-sdk-path)
APP=$OUT/ForsionWidgetProbe-$ARM.app; W=$OUT/work-$ARM
rm -rf "$APP" "$W"; mkdir -p "$W"
ditto "$ELECTRON" "$APP"
PB=/usr/libexec/PlistBuddy; HP=$APP/Contents/Info.plist
$PB -c "Set :CFBundleIdentifier $HOST_ID" -c "Set :CFBundleName ForsionWidgetProbe-$ARM" -c "Set :CFBundleDisplayName ForsionWidgetProbe-$ARM" "$HP"
$PB -c "Delete :CFBundleURLTypes" "$HP" 2>/dev/null || true
$PB -c "Add :CFBundleURLTypes array" -c "Add :CFBundleURLTypes:0 dict" -c "Add :CFBundleURLTypes:0:CFBundleURLName string probe" \
    -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string $SCHEME" "$HP"
mkdir -p "$APP/Contents/Resources/app"
cp "$HERE/host-main.js" "$APP/Contents/Resources/app/main.js"
echo '{"name":"forsion-widget-probe","main":"main.js"}' > "$APP/Contents/Resources/app/package.json"
printf '{"arm":"%s","extId":"%s","group":"%s","scheme":"%s"}\n' "$ARM" "$EXT_ID" "$GROUP" "$SCHEME" > "$APP/Contents/Resources/app/probe.json"
# 先把 Electron 本体按同一身份签好(不含扩展),再放扩展,最后由内向外签扩展 / 助手 / 宿主 —— 不能对整个包 --deep,
# 那会把扩展按宿主的参数重签、丢掉扩展自己的沙盒 entitlements(正式包 afterPack 用的就是 --deep)。
codesign --force --deep --sign "$SIGN" ${RT[@]+"${RT[@]}"} --entitlements "$HERE/../../build/entitlements.mac.plist" "$APP" 2>&1 | tail -1
# 扩展
X=$APP/Contents/PlugIns/ProbeWidget.appex; mkdir -p "$X/Contents/MacOS"
swiftc -O -parse-as-library -application-extension -target arm64-apple-macos14.0 -sdk "$SDK" \
  "$HERE/ProbeWidget.swift" -Xlinker -e -Xlinker _NSExtensionMain -o "$X/Contents/MacOS/ProbeWidget"
cat > "$X/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$EXT_ID</string>
<key>CFBundleExecutable</key><string>ProbeWidget</string>
<key>CFBundleName</key><string>ProbeWidget</string>
<key>CFBundleDisplayName</key><string>Forsion 探针 $ARM</string>
<key>CFBundlePackageType</key><string>XPC!</string>
<key>CFBundleShortVersionString</key><string>0.0.1</string><key>CFBundleVersion</key><string>${PROBE_BUILD:-2}</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>CFBundleSupportedPlatforms</key><array><string>MacOSX</string></array>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>DTPlatformName</key><string>macosx</string>
<key>DTSDKName</key><string>macosx$(xcrun --sdk macosx --show-sdk-version)</string>
<key>DTPlatformVersion</key><string>$(xcrun --sdk macosx --show-sdk-version)</string>
<key>DTSDKBuild</key><string>$(xcrun --sdk macosx --show-sdk-build-version)</string>
<key>DTPlatformBuild</key><string>$(xcrun --sdk macosx --show-sdk-build-version)</string>
<key>NSExtension</key><dict><key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string></dict>
<key>ProbeAppGroup</key><string>$GROUP</string>
<key>ProbeTapURL</key><string>${PROBE_TAP_URL:-$SCHEME://widget/probe-demo}</string>
</dict></plist>
P
cat > "$W/ext.entitlements" <<P
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.app-sandbox</key><true/>
<key>com.apple.security.application-groups</key><array><string>$GROUP</string></array>
<key>com.apple.security.temporary-exception.files.home-relative-path.read-only</key><array><string>/Library/Application Support/ForsionWidgetProbe/</string></array>
</dict></plist>
P
codesign --force --sign "$SIGN" ${RT[@]+"${RT[@]}"} --entitlements "$W/ext.entitlements" "$X"
# 刷新助手
swiftc -O -target arm64-apple-macos14.0 -sdk "$SDK" "$HERE/reload.swift" -o "$APP/Contents/MacOS/widget-reload"
# 宿主:正式包那份 entitlements + app group
cp "$HERE/../../build/entitlements.mac.plist" "$W/host.entitlements"
$PB -c "Add :com.apple.security.application-groups array" -c "Add :com.apple.security.application-groups:0 string $GROUP" "$W/host.entitlements"
codesign --force --sign "$SIGN" ${RT[@]+"${RT[@]}"} --entitlements "$W/host.entitlements" "$APP/Contents/MacOS/widget-reload"
codesign --force --sign "$SIGN" ${RT[@]+"${RT[@]}"} --entitlements "$W/host.entitlements" "$APP"
codesign --verify --strict --deep -v "$APP" 2>&1 | tail -2
codesign -dv "$X" 2>&1 | grep -E 'Identifier|TeamIdentifier|Signature'
echo "built $APP"
