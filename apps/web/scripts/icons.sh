#!/usr/bin/env bash
set -euo pipefail

web_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source_icon="$web_dir/../ios/Veltic/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png"
output_dir="$web_dir/public/icons"
temporary_dir="$(mktemp -d)"
trap 'rm -rf "$temporary_dir"' EXIT
mkdir -p "$output_dir"

# Extract the source icon's white glyph from its dark background at source resolution.
magick "$source_icon" -colorspace gray -threshold 50% -alpha copy \
  -fill white -colorize 100 -trim +repage "$temporary_dir/glyph.png"
for size in 180 192 512; do
  name="icon-$size.png"
  if [[ "$size" == 180 ]]; then name="apple-touch-icon.png"; fi
  magick "$source_icon" -resize "${size}x${size}" -strip \
    -define png:compression-level=9 "$output_dir/$name"
done

# A square of side 56% also fits inside the maskable icon's central 80% circle.
magick -size 512x512 xc:'#15151e' \
  \( "$temporary_dir/glyph.png" -resize 286x286 \) -gravity center -composite \
  -strip -define png:compression-level=9 "$output_dir/icon-maskable-512.png"
magick "$temporary_dir/glyph.png" -resize 80x80 -gravity center \
  -background none -extent 96x96 -strip -define png:compression-level=9 "$output_dir/badge-96.png"

# CSS width, CSS height and device pixel ratio. iPhone Plus supports both ratios.
for device in 375:812:3 390:844:3 393:852:3 402:874:3 414:896:2 414:896:3 \
  420:912:3 428:926:3 430:932:3 440:956:3; do
  IFS=: read -r width height ratio <<< "$device"
  for theme in dark light; do
    background='#191a1d'
    foreground=white
    if [[ "$theme" == light ]]; then background='#f7f7f9'; foreground='#1a1b1f'; fi
    magick -size "$((width * ratio))x$((height * ratio))" "xc:$background" \
      \( "$temporary_dir/glyph.png" -fill "$foreground" -colorize 100 \
        -resize "$((96 * ratio))x$((96 * ratio))" \) \
      -gravity center -composite -strip -define png:compression-level=9 \
      "$output_dir/launch-${width}x${height}@${ratio}x-$theme.png"
  done
done

for icon in apple-touch-icon.png icon-192.png icon-512.png icon-maskable-512.png badge-96.png; do
  if (( $(wc -c < "$output_dir/$icon") >= 60000 )); then
    echo "Icon exceeds 60 KB: $icon" >&2
    exit 1
  fi
done
launch_bytes=0
for launch in "$output_dir"/launch-*.png; do
  launch_bytes=$((launch_bytes + $(wc -c < "$launch")))
done
if (( launch_bytes > 1500000 )); then
  echo 'Launch images exceed 1.5 MB; convert to JPEG and update index.html.' >&2
  exit 1
fi
