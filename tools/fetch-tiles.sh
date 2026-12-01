#!/usr/bin/env bash
# Rebuild the PMTiles bundled into the Custom UI resource. Tiles are gitignored; run this after a fresh clone.
#   BBOX      lon_min,lat_min,lon_max,lat_max of the demo area (default: Canberra, ACT; the map's BASEMAP_EXTENT in main.js must match)
#   ATLAS_SRC directory with the argus-atlas relief mosaics for the same area (local only)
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

# Relief overlay: argus-atlas "fieldsheet" mosaics baked separately (raster). ATLAS_SRC is the directory holding
# fieldsheet-canberra.pmtiles (block, native z12) and fieldsheet-canberra-z14.pmtiles (working area, native z14).
if [[ -n "${ATLAS_SRC:-}" ]]; then
  cp "$ATLAS_SRC/fieldsheet-canberra.pmtiles" "$OUT/${NAME}-relief.pmtiles"
  cp "$ATLAS_SRC/fieldsheet-canberra-z14.pmtiles" "$OUT/${NAME}-relief-z14.pmtiles"
else
  echo "ATLAS_SRC not set: relief overlay not copied" >&2
fi

ls -lh "$OUT"
echo "main.js loads ${NAME}-basemap.pmtiles, ${NAME}-relief.pmtiles and ${NAME}-relief-z14.pmtiles."
