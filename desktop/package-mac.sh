#!/bin/bash
set -euo pipefail

desktop_dir="$(cd "$(dirname "$0")" && pwd)"
"$desktop_dir/build-mac.sh"

output="$desktop_dir/build"
bundle="$output/midi8.vst3"
info="$bundle/Contents/Info.plist"
version="$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$info")"
minimum_os="$(/usr/bin/plutil -extract LSMinimumSystemVersion raw -o - "$info")"
/usr/bin/lipo "$bundle/Contents/MacOS/midi8" -verify_arch arm64 x86_64

work="$(mktemp -d "${TMPDIR:-/tmp}/midi8-installer.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/payload"
/usr/bin/ditto --norsrc --noextattr --noacl "$bundle" "$work/payload/midi8.vst3"
/usr/bin/codesign --verify --strict "$work/payload/midi8.vst3"

# Install at the standard VST3 location even if a tester has a copy in Downloads.
/usr/bin/pkgbuild --analyze --root "$work/payload" "$work/components.plist"
/usr/bin/plutil -replace 0.BundleIsRelocatable -bool NO "$work/components.plist"
/usr/bin/plutil -replace 0.BundleOverwriteAction -string upgrade "$work/components.plist"
package_id="com.giraffka.midi8.vst3.pkg"
/usr/bin/pkgbuild --root "$work/payload" --component-plist "$work/components.plist" \
  --install-location /Library/Audio/Plug-Ins/VST3 --ownership recommended \
  --identifier "$package_id" --version "$version" "$work/Instrument.pkg"

cat > "$work/Distribution.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<installer-gui-script minSpecVersion="2">
  <title>midi8 $version · VST3</title>
  <welcome file="Welcome.html" mime-type="text/html"/>
  <conclusion file="Ready.html" mime-type="text/html"/>
  <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
  <volume-check><allowed-os-versions><os-version min="$minimum_os"/></allowed-os-versions></volume-check>
  <choices-outline><line choice="instrument"/></choices-outline>
  <choice id="instrument" title="midi8"><pkg-ref id="$package_id"/></choice>
  <pkg-ref id="$package_id" version="$version" onConclusion="none">Instrument.pkg</pkg-ref>
</installer-gui-script>
EOF

filename="midi8-$version-macOS-universal.pkg"
/usr/bin/productbuild --distribution "$work/Distribution.xml" --package-path "$work" \
  --resources "$desktop_dir/installer" "$work/$filename"
mv -f "$work/$filename" "$output/$filename"
echo "Installer: $output/$filename"
