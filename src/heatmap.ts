import { formatRgb888, rgb888ToRgb565Pixel, validateRgbaSize } from './rgb565';

export type RiskLevel = 'low' | 'medium' | 'high';
export type Lab = { l: number; a: number; b: number };
export type WorstPixel = {
  x: number; y: number; deltaE: number; originalHex: string; convertedHex: string; hex565: string;
};
type RiskValues = { avgDeltaE: number; maxDeltaE: number; noticeableRatio: number; highRiskRatio: number };
export type HeatmapMetrics = RiskValues & {
  totalOpaquePixels: number; riskLevel: RiskLevel; worstPixel: WorstPixel | null;
};

const linear = Float64Array.from({ length: 256 }, (_, byte) => {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});

function labCurve(component: number): number {
  return component > 216 / 24389 ? Math.cbrt(component) : (24389 / 27 * component + 16) / 116;
}

function labX(r: number, g: number, b: number): number {
  return labCurve((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047);
}

function labY(r: number, g: number, b: number): number {
  return labCurve(0.2126729 * r + 0.7151522 * g + 0.0721750 * b);
}

function labZ(r: number, g: number, b: number): number {
  return labCurve((0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883);
}

export function srgbToLab(r: number, g: number, b: number): Lab {
  const red = linear[r];
  const green = linear[g];
  const blue = linear[b];
  const x = labX(red, green, blue);
  const y = labY(red, green, blue);
  const z = labZ(red, green, blue);
  return { l: 116 * y - 16, a: 500 * (x - y), b: 200 * (y - z) };
}

export function deltaE76(a: Lab, b: Lab): number {
  const dl = a.l - b.l, da = a.a - b.a, db = a.b - b.b;
  return Math.sqrt(dl * dl + da * da + db * db);
}

export function rateRisk({ avgDeltaE, maxDeltaE, noticeableRatio, highRiskRatio }: RiskValues): RiskLevel {
  if (highRiskRatio >= 0.01 || noticeableRatio >= 0.10 || maxDeltaE >= 10) return 'high';
  if (noticeableRatio >= 0.02 || avgDeltaE >= 2.2 || maxDeltaE >= 6) return 'medium';
  return 'low';
}

// RGB and opacity of each heatmap overlay, from the lowest to the highest band.
export const heatmapBands = [
  { minimum: 0, label: '安全 < 2.0', color: [0, 0, 0], alpha: 0 },
  { minimum: 2, label: '轻度 2.0–4.5', color: [250, 204, 21], alpha: 0.55 },
  { minimum: 4.5, label: '明显 4.5–7.5', color: [251, 146, 60], alpha: 0.75 },
  { minimum: 7.5, label: '高风险 ≥ 7.5', color: [239, 68, 68], alpha: 0.90 },
] as const;

export function heatmapBand(delta: number): typeof heatmapBands[number] {
  return heatmapBands[delta >= 7.5 ? 3 : delta >= 4.5 ? 2 : delta >= 2 ? 1 : 0];
}

export function analyzeAndRenderHeatmap(
  original: Uint8ClampedArray, converted: Uint8ClampedArray, width: number, height: number,
): { heatmapRgba: Uint8ClampedArray<ArrayBuffer>; metrics: HeatmapMetrics } {
  validateRgbaSize(original, width, height);
  validateRgbaSize(converted, width, height);
  const heatmapRgba = new Uint8ClampedArray(original.length);
  let count = 0, sum = 0, max = 0, noticeable = 0, high = 0, worstOffset = -1;

  for (let i = 0; i < original.length; i += 4) {
    const alpha = original[i + 3];
    if (alpha === 0) continue;
    const r = original[i], g = original[i + 1], b = original[i + 2];
    const cr = converted[i], cg = converted[i + 1], cb = converted[i + 2];
    let delta = 0;
    if (r !== cr || g !== cg || b !== cb) {
      const red = linear[r], green = linear[g], blue = linear[b];
      const otherRed = linear[cr], otherGreen = linear[cg], otherBlue = linear[cb];
      const x = labX(red, green, blue), otherX = labX(otherRed, otherGreen, otherBlue);
      const y = labY(red, green, blue), otherY = labY(otherRed, otherGreen, otherBlue);
      const z = labZ(red, green, blue), otherZ = labZ(otherRed, otherGreen, otherBlue);
      const dl = (116 * y - 16) - (116 * otherY - 16);
      const da = 500 * (x - y) - 500 * (otherX - otherY);
      const db = 200 * (y - z) - 200 * (otherY - otherZ);
      delta = Math.sqrt(dl * dl + da * da + db * db);
    }
    count++;
    sum += delta;
    if (worstOffset < 0 || delta > max) {
      max = delta;
      worstOffset = i;
    }
    if (delta >= 4.5) noticeable++;
    if (delta >= 7.5) high++;

    const band = heatmapBand(delta);
    const base = (0.2126 * r + 0.7152 * g + 0.0722 * b) * 0.28 * (1 - band.alpha);
    heatmapRgba[i] = base + band.color[0] * band.alpha;
    heatmapRgba[i + 1] = base + band.color[1] * band.alpha;
    heatmapRgba[i + 2] = base + band.color[2] * band.alpha;
    heatmapRgba[i + 3] = alpha;
  }

  const i = worstOffset;
  const worstPixel = i < 0 ? null : {
    x: (i / 4) % width,
    y: Math.floor(i / 4 / width),
    deltaE: max,
    originalHex: formatRgb888(original[i], original[i + 1], original[i + 2]),
    convertedHex: formatRgb888(converted[i], converted[i + 1], converted[i + 2]),
    hex565: rgb888ToRgb565Pixel(converted[i], converted[i + 1], converted[i + 2]).hex565,
  };
  const values = {
    avgDeltaE: count ? sum / count : 0,
    maxDeltaE: max,
    noticeableRatio: count ? noticeable / count : 0,
    highRiskRatio: count ? high / count : 0,
  };
  return { heatmapRgba, metrics: { ...values, totalOpaquePixels: count, riskLevel: rateRisk(values), worstPixel } };
}
