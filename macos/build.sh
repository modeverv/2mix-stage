#!/bin/bash
# Build "2MIX STAGE.app" into ./dist  (usage: macos/build.sh [--install])
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
APP="$ROOT/dist/2MIX STAGE.app"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/server"

echo "• Electron runtime"
if [ ! -d macos/electron/node_modules/electron/dist/Electron.app ]; then
  npm install --prefix macos/electron --no-audit --no-fund >/dev/null
  node macos/electron/node_modules/electron/install.js >/dev/null
fi
rmdir "$APP/Contents/MacOS" "$APP/Contents/Resources/server" "$APP/Contents/Resources" "$APP/Contents" "$APP" 2>/dev/null || true
cp -R macos/electron/node_modules/electron/dist/Electron.app "$APP"
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/2MIX STAGE"
rm -f "$APP/Contents/Resources/default_app.asar"

echo "• bundling app + server"
mkdir -p "$APP/Contents/Resources/app/server"
cp macos/electron/main.js macos/electron/preload.js macos/electron/package.json "$APP/Contents/Resources/app/"
cp ./*.py "$APP/Contents/Resources/app/server/"
cp -R static "$APP/Contents/Resources/app/server/static"

echo "• icon"
cat > "$TMP/icon.swift" <<'SWIFT'
import AppKit
let args = CommandLine.arguments
let img = NSImage(contentsOfFile: args[1])!
for size in [16, 32, 64, 128, 256, 512, 1024] {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                               bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    // macOS icon grid: artwork inset ~10% with rounded square
    let inset = CGFloat(size) * 0.09
    img.draw(in: NSRect(x: inset, y: inset, width: CGFloat(size) - inset * 2, height: CGFloat(size) - inset * 2))
    NSGraphicsContext.restoreGraphicsState()
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(args[2])/\(size).png"))
}
SWIFT
mkdir -p "$TMP/png" "$TMP/AppIcon.iconset"
swiftc -o "$TMP/mkicon" "$TMP/icon.swift" -framework AppKit
"$TMP/mkicon" static/icon.svg "$TMP/png"
for s in 16 32 128 256 512; do
  cp "$TMP/png/$s.png" "$TMP/AppIcon.iconset/icon_${s}x${s}.png"
  cp "$TMP/png/$((s*2)).png" "$TMP/AppIcon.iconset/icon_${s}x${s}@2x.png"
done
iconutil -c icns -o "$APP/Contents/Resources/electron.icns" "$TMP/AppIcon.iconset"

PL="$APP/Contents/Info.plist"
plutil -replace CFBundleName -string "2MIX STAGE" "$PL"
plutil -replace CFBundleDisplayName -string "2MIX STAGE" "$PL"
plutil -replace CFBundleExecutable -string "2MIX STAGE" "$PL"
plutil -replace CFBundleIdentifier -string "local.karaoke2mix.stage" "$PL"
plutil -replace CFBundleShortVersionString -string "1.1.0" "$PL"
plutil -replace LSApplicationCategoryType -string "public.app-category.music" "$PL"
plutil -replace NSHumanReadableCopyright -string "Karaoke 2mix collector & player" "$PL"

codesign --force --deep -s - "$APP" >/dev/null 2>&1 || true
echo "✓ built: $APP"

if [[ "${1:-}" == "--install" ]]; then
  rm -rf "/Applications/2MIX STAGE.app"
  cp -R "$APP" /Applications/
  echo "✓ installed: /Applications/2MIX STAGE.app"
fi
