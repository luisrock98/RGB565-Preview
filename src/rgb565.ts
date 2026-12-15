export type QuantizationMode = 'truncate' | 'round';
export type DitherMode = 'none' | 'floyd-steinberg' | 'bayer4x4';
export type Rgb565Options = { quantization: QuantizationMode; dither: DitherMode };
type Channels = { r: number; g: number; b: number };

export const defaultOptions: Readonly<Rgb565Options> = { quantization: 'truncate', dither: 'none' };

export function quantizeChannel(value8: number, bits: 5 | 6, mode: QuantizationMode = 'truncate'): number {
  const value = Math.max(0, Math.min(255, value8));
  return mode === 'truncate' ? value >> (8 - bits) : Math.round(value * ((1 << bits) - 1) / 255);
}

export function expandChannel(quantized: number, bits: 5 | 6): number {
  return (quantized << (8 - bits)) | (quantized >> (2 * bits - 8));
}

export function formatRgb888(r: number, g: number, b: number): string {
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0').toUpperCase();
}

export function rgb888ToRgb565Pixel(r: number, g: number, b: number, mode: QuantizationMode = 'truncate') {
  const r5 = quantizeChannel(r, 5, mode);
  const g6 = quantizeChannel(g, 6, mode);
  const b5 = quantizeChannel(b, 5, mode);
  const red = expandChannel(r5, 5);
  const green = expandChannel(g6, 6);
  const blue = expandChannel(b5, 5);
  return {
    r5, g6, b5,
    r: red, g: green, b: blue,
    hex565: '0x' + ((r5 << 11) | (g6 << 5) | b5).toString(16).padStart(4, '0').toUpperCase(),
    hex888: formatRgb888(red, green, blue),
  };
}

export function convertNormalizedRgbToRgb565(color: Channels, mode: QuantizationMode = 'truncate'): Channels {
  const toByte = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  const { r, g, b } = rgb888ToRgb565Pixel(toByte(color.r), toByte(color.g), toByte(color.b), mode);
  return { r: r / 255, g: g / 255, b: b / 255 };
}

const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export function validateRgbaSize(rgba: Uint8ClampedArray, width: number, height: number): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 0 || height < 0
    || rgba.length !== width * height * 4) {
    throw new RangeError('RGBA 缓冲区与像素尺寸不匹配');
  }
}

export function convertRgbaBufferToRgb565(
  src: Uint8ClampedArray, width: number, height: number, options: Rgb565Options = defaultOptions,
): Uint8ClampedArray<ArrayBuffer> {
  validateRgbaSize(src, width, height);
  const result = new Uint8ClampedArray(src);
  const { dither, quantization } = options;
  const restore = (value: number, bits: 5 | 6) => expandChannel(quantizeChannel(value, bits, quantization), bits);

  if (dither === 'floyd-steinberg') {
    // Store only the error carried into the current and next scanlines.
    let row = new Float32Array(width * 3);
    let next = new Float32Array(width * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (src[i + 3] === 0) continue;
        const right = x + 1 < width && src[i + 7] !== 0;
        const below = y + 1 < height;
        const down = i + width * 4 + 3;
        const downLeft = below && x > 0 && src[down - 4] !== 0;
        const downCenter = below && src[down] !== 0;
        const downRight = below && x + 1 < width && src[down + 4] !== 0;
        for (let channel = 0; channel < 3; channel++) {
          const j = x * 3 + channel;
          const working = Math.max(0, Math.min(255, src[i + channel] + row[j]));
          const value = restore(working, channel === 1 ? 6 : 5);
          result[i + channel] = value;
          const error = (working - value) / 16;
          if (right) row[j + 3] += error * 7;
          if (downLeft) next[j - 3] += error * 3;
          if (downCenter) next[j] += error * 5;
          if (downRight) next[j + 3] += error;
        }
      }
      const finished = row;
      row = next;
      next = finished;
      next.fill(0);
    }
    return result;
  }

  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (src[i + 3] === 0) continue;
      const bias = dither === 'bayer4x4' ? bayer[(y & 3) * 4 + (x & 3)] / 16 - 0.5 : 0;
      result[i] = restore(src[i] + bias * 8, 5);
      result[i + 1] = restore(src[i + 1] + bias * 4, 6);
      result[i + 2] = restore(src[i + 2] + bias * 8, 5);
    }
  }
  return result;
}
