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

echo "• compiling Swift"
swiftc -O -o "$APP/Contents/MacOS/2MIX STAGE" macos/main.swift \
  -framework AppKit -framework WebKit

echo "• bundling server"
cp ./*.py "$APP/Contents/Resources/server/"
cp -R static "$APP/Contents/Resources/server/static"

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
iconutil -c icns -o "$APP/Contents/Resources/AppIcon.icns" "$TMP/AppIcon.iconset"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>2MIX STAGE</string>
  <key>CFBundleDisplayName</key><string>2MIX STAGE</string>
  <key>CFBundleIdentifier</key><string>local.karaoke2mix.stage</string>
  <key>CFBundleExecutable</key><string>2MIX STAGE</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.music</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Karaoke 2mix collector &amp; player</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST

codesign --force --deep -s - "$APP" >/dev/null 2>&1 || true
echo "✓ built: $APP"

if [[ "${1:-}" == "--install" ]]; then
  rm -rf "/Applications/2MIX STAGE.app"
  cp -R "$APP" /Applications/
  echo "✓ installed: /Applications/2MIX STAGE.app"
fi
