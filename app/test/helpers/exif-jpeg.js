// Builds a minimal JPEG with an EXIF block, for the EXIF reader's tests and the UI check.
// A minimal JPEG with an EXIF block: GPS 35°15'30" S, 149°10'12" E and DateTimeOriginal 2026:12:02 09:41:07.
export function jpegWithExif({ little = true, latRef = 'S', lonRef = 'E', lat = [35, 15, 30], lon = [149, 10, 12], gps = true } = {}) {
  const tiff = new DataView(new ArrayBuffer(400));
  const u16 = (o, v) => tiff.setUint16(o, v, little);
  const u32 = (o, v) => tiff.setUint32(o, v, little);
  const entry = (o, tag, type, n, value, inline = false) => { u16(o, tag); u16(o + 2, type); u32(o + 4, n); if (inline) tiff.setUint8(o + 8, value); else u32(o + 8, value); };
  const text = (o, s) => [...s].forEach((c, i) => tiff.setUint8(o + i, c.charCodeAt(0)));
  const rationals = (o, values) => values.forEach((v, i) => { u32(o + i * 8, v * 100); u32(o + i * 8 + 4, 100); });
  u16(0, little ? 0x4949 : 0x4d4d); u16(2, 42); u32(4, 8);
  u16(8, gps ? 2 : 1); // IFD0
  entry(10, 0x8769, 4, 1, 60); // Exif IFD
  if (gps) entry(22, 0x8825, 4, 1, 120); // GPS IFD
  u16(60, 1); entry(62, 0x9003, 2, 20, 90); text(90, '2026:12:02 09:41:07\0');
  u16(120, 4);
  entry(122, 1, 2, 2, latRef.charCodeAt(0), true); entry(134, 2, 5, 3, 200);
  entry(146, 3, 2, 2, lonRef.charCodeAt(0), true); entry(158, 4, 5, 3, 230);
  rationals(200, lat); rationals(230, lon);
  const head = [0xff, 0xd8, 0xff, 0xe1, 0, 0, 0x45, 0x78, 0x69, 0x66, 0, 0];
  const size = 2 + 6 + tiff.byteLength;
  head[4] = size >> 8; head[5] = size & 0xff;
  return new Uint8Array([...head, ...new Uint8Array(tiff.buffer), 0xff, 0xda, 0, 2]);
}

