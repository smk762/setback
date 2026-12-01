#!/usr/bin/env bash
# Rebuild the PMTiles bundled into the Custom UI resource. Tiles are gitignored; run this after a fresh clone.
#   BBOX      lon_min,lat_min,lon_max,lat_max of the demo area (default: the Wellington spike area)
#   ATLAS_SRC path to an argus-atlas relief chunk (.pmtiles) covering the same area (local only)
#   BUILD     Protomaps daily build date (YYYYMMDD)
set -euo pipefail
cd "$(dirname "$0")/.."

BBOX="${BBOX:-174.60,-41.42,175.00,-41.13}"
BUILD="${BUILD:-20261130}"
NAME="${NAME:-demo}"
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
echo "Note: main.js still loads wellington-basemap.pmtiles / atlas-antique-wellington.pmtiles; update tileUrl names when the region moves."
