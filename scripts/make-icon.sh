#!/usr/bin/env bash
# Regenerates media/icon.png from the installed Cursor app icon.
#
# The Marketplace icon is derived from the Cursor app icon that ships with the
# editor on this machine. media/agent.svg is a traced, single-colour derivative
# used for the Activity Bar glyph (see the vector layers in this repo).
set -euo pipefail

SRC="${1:-/Applications/Cursor.app/Contents/Resources/Cursor.icns}"
OUT="media/icon.png"

if [[ ! -f "$SRC" ]]; then
  echo "Cursor icon not found at $SRC — pass the .icns path as the first argument." >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

sips -s format png "$SRC" --out "$TMP/cursor.png" >/dev/null
magick "$TMP/cursor.png" -trim +repage -bordercolor none -border 8 -resize 128x128 "$OUT"
magick identify "$OUT"
echo "wrote $OUT"
