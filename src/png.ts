import { decode, encode, hasPngSignature } from 'fast-png';

// Canvas may round RGB when it premultiplies pixels with low alpha. Keep ordinary
// sRGB PNGs unpremultiplied, using the browser for other formats and ICC profiles.
export function decodePngRgba(bytes: Uint8Array, knownSrgb: boolean) {
  if (!hasPngSignature(bytes)) return null;
  let png: ReturnType<typeof decode>;
  try {
    png = decode(bytes);
  } catch {
    return null;
  }
  const { width, height, data, depth, channels, palette, transparency, iccEmbeddedProfile } = png;
  if (depth !== 8 || palette || transparency || (iccEmbeddedProfile && !knownSrgb)) return null;
  if (channels === 4) return { width, height, data: new Uint8ClampedArray(data) };
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += channels) {
    rgba[i] = data[j];
    rgba[i + 1] = channels === 3 ? data[j + 1] : data[j];
    rgba[i + 2] = channels === 3 ? data[j + 2] : data[j];
    rgba[i + 3] = channels === 2 ? data[j + 1] : 255;
  }
  return { width, height, data: rgba };
}

export function encodePngRgba(data: Uint8ClampedArray, width: number, height: number): Uint8Array {
  return encode({ data, width, height, channels: 4, depth: 8 }, { zlib: { level: 3 } });
}
