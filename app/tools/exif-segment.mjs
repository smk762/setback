// Builds the EXIF block a camera writes into a JPEG: a GPS position and the time taken. Used by the EXIF
// reader's tests, the UI check, and tools/make-sample-photos.mjs (which puts it into a real picture).
const dms = (decimal) => { const v = Math.abs(decimal); const d = Math.floor(v); const m = Math.floor((v - d) * 60); return [d, m, Math.round(((v - d) * 60 - m) * 6000) / 100]; };

/** The APP1 "Exif" segment, marker and length included. `lat`/`lon` are [degrees, minutes, seconds]. */
export function exifSegment({ little = true, latRef = 'S', lonRef = 'E', lat = [35, 15, 30], lon = [149, 10, 12], gps = true, taken = '2026:12:02 09:41:07' } = {}) {
  const tiff = new DataView(new ArrayBuffer(400));
  const u16 = (o, v) => tiff.setUint16(o, v, little);
  const u32 = (o, v) => tiff.setUint32(o, v, little);
  const entry = (o, tag, type, n, value, inline = false) => { u16(o, tag); u16(o + 2, type); u32(o + 4, n); if (inline) tiff.setUint8(o + 8, value); else u32(o + 8, value); };
  const text = (o, s) => [...s].forEach((c, i) => tiff.setUint8(o + i, c.charCodeAt(0)));
  const rationals = (o, values) => values.forEach((v, i) => { u32(o + i * 8, Math.round(v * 100)); u32(o + i * 8 + 4, 100); });
  u16(0, little ? 0x4949 : 0x4d4d); u16(2, 42); u32(4, 8);
  u16(8, gps ? 2 : 1); // IFD0
  entry(10, 0x8769, 4, 1, 60); // Exif IFD
  if (gps) entry(22, 0x8825, 4, 1, 120); // GPS IFD
  u16(60, 1); entry(62, 0x9003, 2, 20, 90); text(90, `${taken}\0`);
  u16(120, 4);
  entry(122, 1, 2, 2, latRef.charCodeAt(0), true); entry(134, 2, 5, 3, 200);
  entry(146, 3, 2, 2, lonRef.charCodeAt(0), true); entry(158, 4, 5, 3, 230);
  rationals(200, lat); rationals(230, lon);
  const size = 2 + 6 + tiff.byteLength;
  return new Uint8Array([0xff, 0xe1, size >> 8, size & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0, ...new Uint8Array(tiff.buffer)]);
}

/** A minimal file that starts like a JPEG and carries the EXIF block. It has no picture data. */
export const jpegWithExif = (options) => new Uint8Array([0xff, 0xd8, ...exifSegment(options), 0xff, 0xda, 0, 2]);

/** Put an EXIF block for a decimal position into a real JPEG's bytes, straight after its start marker. */
export function geotagJpeg(jpeg, { lon, lat, taken }) {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a JPEG');
  const segment = exifSegment({ lat: dms(lat), lon: dms(lon), latRef: lat < 0 ? 'S' : 'N', lonRef: lon < 0 ? 'W' : 'E', taken });
  return new Uint8Array([0xff, 0xd8, ...segment, ...jpeg.slice(2)]);
}
