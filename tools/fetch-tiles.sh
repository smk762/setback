#!/usr/bin/env bash
# Rebuild the PMTiles bundled into the Custom UI resource. Tiles are gitignored; run this after a fresh clone.
#   BBOX      lon_min,lat_min,lon_max,lat_max of the demo area (default: Canberra, ACT; the map's BASEMAP_EXTENT in main.js must match)
#   ATLAS_SRC path to an argus-atlas relief chunk (.pmtiles) covering the same area (local only)
#   BUILD     Protomaps daily build date (YYYYMMDD)
set -euo pipefail
cd "$(dirname "$0")/.."

BBOX="${BBOX:-149.00,-35.42,149.32,-35.14}"
BUILD="${BUILD:-20261130}"
NAME="${NAME:-act}"
OUT=app/static/map/public/tiles
mkdir -p data "$OUT"

# Vector basemap: Protomaps daily build, extracted with HTTP range requests (go-pmtiles CLI).
pmtiles extract "https://build.protomaps.com/${BUILD}.pmtiles" "data/${NAME}-basemap.pmtiles" \
  --bbox="$BBOX" --maxzoom=15
cp "data/${NAME}-basemap.pmtiles" "$OUT/${NAME}-basemap.pmtiles"

# Relief overlay: an argus-atlas chunk baked separately (raster, native z12).
if [[ -n "${ATLAS_SRC:-}" ]]; then
  cp "$ATLAS_SRC" "$OUT/${NAME}-relief.pmtiles"
else
  echo "ATLAS_SRC not set: relief overlay not copied" >&2
fi

ls -lh "$OUT"
echo "main.js loads ${NAME}-basemap.pmtiles; set RELIEF_TILES there to ${NAME}-relief.pmtiles once the relief is copied in."
