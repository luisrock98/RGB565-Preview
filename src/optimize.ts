import { deltaE76, srgbToLab, type Lab } from './heatmap';
import { expandChannel, formatRgb888, quantizeChannel, rgb888ToRgb565Pixel, type QuantizationMode } from './rgb565';

export type TintTag = '偏绿' | '偏紫' | '偏黄' | '偏蓝' | '偏暗' | '偏亮' | '轻偏色';
export type Rgb8 = { r: number; g: number; b: number };
type OpacityTarget = 'paint' | 'node';

export type SafeColorRecommendation = {
  r: number; g: number; b: number;
  hex888: string; hex565: string; deltaE: number;
};

export type ColorDiagnosis = {
  origHex: string; simHex: string; safeHex: string; safeHex565: string;
  deltaE: number; tintTag: TintTag; isProblem: boolean;
};

export type RawColorUsage = Rgb8 & {
  origHex: string;
  nodeIds: string[];
  opacity?: number;
  bg?: Rgb8;
  opacityTarget?: OpacityTarget;
};

export type ColorIssue = Omit<ColorDiagnosis, 'isProblem'> & {
  issueKey: string;
  origOpacity?: number;
  bgHex?: string;
  displayOrigHex: string;
  safeOpacity?: number;
  displaySafeHex: string;
  nodeIds: string[];
  layerCount: number;
};

export type OpacitySafeRecommendation = ColorDiagnosis & {
  origOpacity: number;
  safeOpacity: number;
  bgHex: string;
  displayOrigHex: string;
  displaySafeHex: string;
  toHex: string;
  toOpacity: number;
};

const nearNeutralChroma = 2.5;
const opaqueThreshold = 0.999;

export function compositeOver(fg: Rgb8, bg: Rgb8, alpha: number): Rgb8 {
  const a = Math.max(0, Math.min(1, alpha));
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a)),
  };
}

export function colorIssueKey(origHex: string, opacity?: number, bgHex?: string): string {
  const hex = origHex.toUpperCase();
  return bgHex && opacity !== undefined && opacity > 0 && opacity < opaqueThreshold
    ? hex + '@' + Math.round(opacity * 100) + '@' + bgHex.toUpperCase() : hex;
}

function rgbHex({ r, g, b }: Rgb8): string {
  return formatRgb888(r, g, b);
}

export function classifyTint(origLab: Lab, simLab: Lab): TintTag {
  const dL = simLab.l - origLab.l;
  const da = simLab.a - origLab.a;
  const db = simLab.b - origLab.b;
  if (Math.abs(da) >= Math.abs(db) * 0.85) {
    if (da <= -1.6) return '偏绿';
    if (da >= 1.6) return '偏紫';
  }
  if (db >= 2.0) return '偏黄';
  if (db <= -2.0) return '偏蓝';
  if (dL <= -1.8) return '偏暗';
  if (dL >= 1.8) return '偏亮';
  return '轻偏色';
}

function forEachSafeColor({ r, g, b }: Rgb8, original: Lab,
  visit: (red: number, green: number, blue: number, score: number, deltaE: number) => void,
): void {
  const origChroma = Math.hypot(original.a, original.b);
  const centerR = quantizeChannel(r, 5, 'round');
  const centerG = quantizeChannel(g, 6, 'round');
  const centerB = quantizeChannel(b, 5, 'round');

  const endR = Math.min(31, centerR + 2);
  const endG = Math.min(63, centerG + 3);
  const endB = Math.min(31, centerB + 2);
  for (let r5 = Math.max(0, centerR - 2); r5 <= endR; r5++) {
    const red = expandChannel(r5, 5);
    for (let g6 = Math.max(0, centerG - 3); g6 <= endG; g6++) {
      const green = expandChannel(g6, 6);
      for (let b5 = Math.max(0, centerB - 2); b5 <= endB; b5++) {
        const blue = expandChannel(b5, 5);
        const candidate = srgbToLab(red, green, blue);
        const candidateChroma = Math.hypot(candidate.a, candidate.b);
        const deltaE = deltaE76(original, candidate);
        const score = origChroma < nearNeutralChroma
          ? deltaE + candidateChroma * 2.5 - (r5 === b5 ? 0.05 : 0)
          : deltaE + Math.abs(candidateChroma - origChroma) * 0.25;
        visit(red, green, blue, score, deltaE);
      }
    }
  }
}

function searchSafeColor(r: number, g: number, b: number, original: Lab): SafeColorRecommendation {
  let bestR = 0, bestG = 0, bestB = 0;
  let bestScore = Infinity;
  let bestDeltaE = Infinity;
  forEachSafeColor({ r, g, b }, original, (red, green, blue, score, deltaE) => {
    if (score >= bestScore) return;
    bestScore = score;
    bestDeltaE = deltaE;
    bestR = red;
    bestG = green;
    bestB = blue;
  });
  const { hex888, hex565 } = rgb888ToRgb565Pixel(bestR, bestG, bestB);
  return { r: bestR, g: bestG, b: bestB, hex888, hex565, deltaE: bestDeltaE };
}

export function recommendSafeRgb565(r: number, g: number, b: number): SafeColorRecommendation {
  return searchSafeColor(r, g, b, srgbToLab(r, g, b));
}

function measureColor(r: number, g: number, b: number, mode: QuantizationMode) {
  const origLab = srgbToLab(r, g, b);
  const sim = rgb888ToRgb565Pixel(r, g, b, mode);
  const simLab = srgbToLab(sim.r, sim.g, sim.b);
  const deltaE = deltaE76(origLab, simLab);
  const isFixedPoint = r === sim.r && g === sim.g && b === sim.b;
  const isProblem = !isFixedPoint && (deltaE >= 1.8
    || (Math.hypot(origLab.a, origLab.b) < nearNeutralChroma && Math.hypot(simLab.a, simLab.b) >= 1.8));
  return { origLab, simLab, simHex: sim.hex888, deltaE, isProblem };
}

function toDiagnosis(
  r: number, g: number, b: number, measured: ReturnType<typeof measureColor>,
): Omit<ColorDiagnosis, 'isProblem'> {
  const safe = searchSafeColor(r, g, b, measured.origLab);
  return {
    origHex: formatRgb888(r, g, b),
    simHex: measured.simHex,
    safeHex: safe.hex888,
    safeHex565: safe.hex565,
    deltaE: measured.deltaE,
    tintTag: classifyTint(measured.origLab, measured.simLab),
  };
}

export function diagnoseColor(r: number, g: number, b: number, mode: QuantizationMode): ColorDiagnosis {
  const measured = measureColor(r, g, b, mode);
  return { ...toDiagnosis(r, g, b, measured), isProblem: measured.isProblem };
}

type SafeComposite = { color: Rgb8; deltaE: number; score: number };
type OpacitySolution = { foreground: Rgb8; opacity: number; composite: Rgb8 };

function reverseComposite(target: Rgb8, bg: Rgb8, opacity: number): Rgb8 | undefined {
  const bgWeight = 1 - opacity;
  const foreground = {
    r: Math.round((target.r - bgWeight * bg.r) / opacity),
    g: Math.round((target.g - bgWeight * bg.g) / opacity),
    b: Math.round((target.b - bgWeight * bg.b) / opacity),
  };
  if (foreground.r >= 0 && foreground.r <= 255 && foreground.g >= 0 && foreground.g <= 255
    && foreground.b >= 0 && foreground.b <= 255) return foreground;
}

function equalColor(a: Rgb8, b: Rgb8): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b;
}

function solveAtOpacity(candidates: readonly SafeComposite[], bg: Rgb8, opacity: number) {
  for (const candidate of candidates) {
    const foreground = reverseComposite(candidate.color, bg, opacity);
    if (!foreground) continue;
    const composite = compositeOver(foreground, bg, opacity);
    // An exact match to an expanded 565 grid point is stable under both quantizers.
    if (equalColor(composite, candidate.color)) return { ...candidate, foreground, composite, opacity };
  }
}

function searchOpacity(fg: Rgb8, original: Rgb8, bg: Rgb8, alpha: number, originalLab: Lab,
  opacityTarget: OpacityTarget, mode: QuantizationMode,
): OpacitySolution {
  const candidates: SafeComposite[] = [];
  forEachSafeColor(original, originalLab, (r, g, b, score, deltaE) => {
    candidates.push({ color: { r, g, b }, score, deltaE });
  });
  candidates.sort((a, b) => a.score - b.score);
  const preserved = solveAtOpacity(candidates, bg, alpha);
  let best = preserved;
  if (opacityTarget === 'paint' && (!preserved || preserved.deltaE > 2.5)) {
    const pct = Math.round(alpha * 100);
    let bestScore = preserved?.score ?? Infinity;
    let unchangedBest: OpacitySolution | undefined;
    let unchangedBestScore = Infinity;
    for (let p = Math.max(1, pct - 5); p <= Math.min(99, pct + 5); p++) {
      const opacity = p / 100;
      if (opacity === alpha) continue;
      const solution = solveAtOpacity(candidates, bg, opacity);
      const unchanged = compositeOver(fg, bg, opacity);
      // Favor the smaller opacity change when multiple percentages produce the same appearance.
      const opacityCost = 5 * Math.abs(opacity - alpha);
      if (solution && solution.score + opacityCost < bestScore) {
        best = { ...solution, foreground: equalColor(unchanged, solution.composite) ? fg : solution.foreground };
        bestScore = solution.score + opacityCost;
      } else if (!best) {
        // Near the gamut boundary, retain a safe blend before resorting to an opaque fill.
        const measured = measureColor(unchanged.r, unchanged.g, unchanged.b, mode);
        const score = deltaE76(originalLab, measured.origLab) + opacityCost;
        if (!measured.isProblem && score < unchangedBestScore) {
          unchangedBest = { foreground: fg, composite: unchanged, opacity };
          unchangedBestScore = score;
        }
      }
    }
    if (!best && unchangedBest) return unchangedBest;
  }
  if (best) return best;
  const { color } = candidates[0];
  return { foreground: color, composite: color, opacity: 1 };
}

export function recommendOpacitySafeColor(fg: Rgb8, alpha: number, bg: Rgb8, mode: QuantizationMode,
  opacityTarget: OpacityTarget = 'paint',
): OpacitySafeRecommendation {
  const comp = compositeOver(fg, bg, alpha);
  const measured = measureColor(comp.r, comp.g, comp.b, mode);
  const displayOrigHex = rgbHex(comp);
  const safe = measured.simHex !== displayOrigHex && alpha > 0 && alpha < opaqueThreshold
    ? searchOpacity(fg, comp, bg, alpha, measured.origLab, opacityTarget, mode)
    : { foreground: fg, composite: comp, opacity: alpha };
  const toHex = rgbHex(safe.foreground);
  const { r, g, b } = safe.composite;
  return {
    origHex: rgbHex(fg), origOpacity: alpha, bgHex: rgbHex(bg), displayOrigHex,
    simHex: measured.simHex, tintTag: classifyTint(measured.origLab, measured.simLab),
    deltaE: measured.deltaE, isProblem: measured.isProblem,
    toHex, toOpacity: safe.opacity, safeHex: toHex, safeOpacity: safe.opacity,
    displaySafeHex: rgbHex(safe.composite), safeHex565: rgb888ToRgb565Pixel(r, g, b, mode).hex565,
  };
}

export function buildColorIssues(usages: readonly RawColorUsage[], mode: QuantizationMode): ColorIssue[] {
  const groups = new Map<string, { usage: RawColorUsage; nodeIds: Set<string> }>();
  for (const usage of usages) {
    const key = colorIssueKey(rgbHex(usage), usage.opacity, usage.bg && rgbHex(usage.bg));
    let group = groups.get(key);
    if (!group) {
      group = { usage, nodeIds: new Set() };
      groups.set(key, group);
    }
    // A mixed paint/node group must use the constraints of the node-opacity case.
    if (usage.opacityTarget === 'node' && group.usage.opacityTarget !== 'node') group.usage = usage;
    for (const id of usage.nodeIds) group.nodeIds.add(id);
  }

  const issues: ColorIssue[] = [];
  for (const [issueKey, { usage, nodeIds }] of groups) {
    const { r, g, b, opacity, bg, opacityTarget } = usage;
    const affected = { issueKey, nodeIds: [...nodeIds], layerCount: nodeIds.size };
    if (bg && opacity !== undefined && opacity > 0 && opacity < opaqueThreshold) {
      const actual = compositeOver(usage, bg, opacity);
      if (!measureColor(actual.r, actual.g, actual.b, mode).isProblem) continue;
      const { origHex, simHex, safeHex, safeHex565, deltaE, tintTag, displayOrigHex, displaySafeHex,
        safeOpacity, origOpacity, bgHex } = recommendOpacitySafeColor(usage, opacity, bg, mode, opacityTarget);
      issues.push({ ...affected, origHex, simHex, safeHex, safeHex565, deltaE, tintTag, displayOrigHex,
        displaySafeHex, safeOpacity, origOpacity, bgHex });
      continue;
    }
    const measured = measureColor(r, g, b, mode);
    if (!measured.isProblem) continue;
    const diagnosis = toDiagnosis(r, g, b, measured);
    issues.push({ ...affected, ...diagnosis, displayOrigHex: diagnosis.origHex, displaySafeHex: diagnosis.safeHex });
  }
  return issues.sort((a, b) => b.deltaE - a.deltaE || b.layerCount - a.layerCount);
}
