import type { ColorReplacement, Job, Source } from './protocol';
import type { HeatmapMetrics } from './heatmap';
import type { ColorIssue } from './optimize';
import type { DitherMode } from './rgb565';
import { messages, tintLabel, type Lang } from './i18n';

export type Zoom = 'fit' | 'fill-short' | 1 | 2 | 4;
export type View = 'converted' | 'compare' | 'heatmap';
type Size = { width: number; height: number };
type Point = { x: number; y: number };
type Insets = { top?: number; right?: number; bottom?: number; left?: number };
type OffsetSize = Size & { offsetX: number; offsetY: number };
type Placement = OffsetSize & Point;

export const heatmapFitInsets = { top: 14, right: 16, bottom: 42, left: 16 } as const;
const defaultInset = 16;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export class LatestPreview {
  private current: { requestId: string; sourceId: string } | null = null;

  expect(requestId: string, sourceId: string): void {
    this.current = { requestId, sourceId };
  }

  accepts(requestId: string, sourceId?: string): boolean {
    return this.current?.requestId === requestId && (sourceId === undefined || this.current.sourceId === sourceId);
  }

  clear(): void {
    this.current = null;
  }
}

export function visibleLayers(view: View, originalHeld: boolean) {
  return {
    original: originalHeld || view === 'compare',
    converted: !originalHeld && view !== 'heatmap',
    heatmap: !originalHeld && view === 'heatmap',
    divider: !originalHeld && view === 'compare',
  };
}

export function stripAxis(source: Size): 'tall' | 'wide' | null {
  if (source.height / source.width >= 2.2) return 'tall';
  if (source.width / source.height >= 2.2) return 'wide';
  return null;
}

export function previewGeometry(viewport: Size, source: Size, zoom: Zoom, pan: Point, insets: Insets = {}) {
  const { top = defaultInset, right = defaultInset, bottom = defaultInset, left = defaultInset } = insets;
  const availW = Math.max(1, viewport.width - left - right);
  const availH = Math.max(1, viewport.height - top - bottom);
  const fitWidth = zoom === 'fit' || (zoom === 'fill-short' && source.height >= source.width);
  const fitHeight = zoom === 'fit' || (zoom === 'fill-short' && source.width > source.height);
  const scale = typeof zoom === 'number' ? zoom
    : Math.min(1, fitWidth ? availW / source.width : Infinity, fitHeight ? availH / source.height : Infinity);
  const width = source.width * scale;
  const height = source.height * scale;
  const limitX = Math.max(0, (width - viewport.width) / 2);
  const limitY = Math.max(0, (height - viewport.height) / 2);
  // Once a heatmap can scroll, let its bottom edge clear the entire legend area.
  const bottomSpace = limitY > 0 && bottom > defaultInset ? bottom : 0;
  return {
    width, height,
    x: limitX ? clamp(pan.x, -limitX, limitX) : 0,
    y: limitY ? clamp(pan.y, -limitY - bottomSpace, limitY) : 0,
    offsetX: fitWidth ? (left - right) / 2 : 0,
    offsetY: fitHeight ? (top - bottom) / 2 : 0,
    pixelated: zoom === 2 || zoom === 4,
  };
}

export function initialPanForSource(viewport: Size, source: Size, zoom: Zoom, insets?: Insets): Point {
  const geometry = previewGeometry(viewport, source, zoom, { x: 0, y: 0 }, insets);
  const axis = stripAxis(source);
  return {
    x: axis === 'wide' ? Math.max(0, (geometry.width - viewport.width) / 2) : 0,
    y: axis === 'tall' ? Math.max(0, (geometry.height - viewport.height) / 2) : 0,
  };
}

export function panForZoom(previous: Placement, next: OffsetSize): Point {
  return {
    x: (previous.x + previous.offsetX) * next.width / previous.width - next.offsetX,
    y: (previous.y + previous.offsetY) * next.height / previous.height - next.offsetY,
  };
}

export function minimapSize(source: Size, maxWidth = 76, maxHeight = 116): Size {
  const scale = Math.min(maxWidth / source.width, maxHeight / source.height);
  return { width: Math.max(1, source.width * scale), height: Math.max(1, source.height * scale) };
}

function minimapInterval(viewport: number, display: number, shift: number, thumb: number) {
  const pictureStart = (viewport - display) / 2 + shift;
  const scale = thumb / display;
  const start = clamp(-pictureStart * scale, 0, thumb);
  const end = clamp((viewport - pictureStart) * scale, 0, thumb);
  const size = Math.min(thumb, Math.max(12, end - start));
  return { start: clamp((start + end - size) / 2, 0, thumb - size), size };
}

export function minimapViewportRect(viewport: Size, geometry: Placement, thumb: Size) {
  const x = minimapInterval(viewport.width, geometry.width, geometry.x + geometry.offsetX, thumb.width);
  const y = minimapInterval(viewport.height, geometry.height, geometry.y + geometry.offsetY, thumb.height);
  return { left: x.start, top: y.start, width: x.size, height: y.size };
}

export function panFromMinimapPoint(point: Point, viewport: Size, geometry: OffsetSize, thumb: Size): Point {
  const picturedX = (viewport.width - geometry.width) / 2 + clamp(point.x / thumb.width, 0, 1) * geometry.width;
  const picturedY = (viewport.height - geometry.height) / 2 + clamp(point.y / thumb.height, 0, 1) * geometry.height;
  return { x: viewport.width / 2 - picturedX - geometry.offsetX, y: viewport.height / 2 - picturedY - geometry.offsetY };
}

export function dividerHandleY(viewportHeight: number, geometry: Pick<Placement, 'height' | 'y' | 'offsetY'>): number {
  const pictureTop = (viewportHeight - geometry.height) / 2 + geometry.y + geometry.offsetY;
  const half = geometry.height / 2;
  return clamp(viewportHeight / 2 - pictureTop, Math.min(18, half), Math.max(half, geometry.height - 18));
}

export function splitAt(pointerX: number, left: number, width: number): number {
  return Math.max(0, Math.min(100, (pointerX - left) / width * 100));
}

export function runAction(sources: readonly Source[], mode: Job['mode'], inPlace: boolean, lang: Lang = 'zh') {
  const eligible = sources.filter(source => !source.isGeneratedPreview && (mode === 'layers' || !source.isOversized));
  const count = eligible.length;
  const copy = messages[lang];
  const label = count > 1 ? copy.legacyBatch(mode === 'raster' ? 'preview' : inPlace ? 'inPlace' : 'copy', count)
    : mode === 'raster' ? copy.legacyPreview : inPlace ? copy.legacyInPlace : copy.legacyCopy;
  return { eligible, label };
}

export const ditherShortcut = {
  tab: 'raster', view: 'compare', dither: 'floyd-steinberg', settingsExpanded: true,
} as const;

export function comparisonAction(sources: readonly Source[], lang: Lang = 'zh') {
  const { eligible } = runAction(sources, 'raster', false, lang);
  return {
    eligible,
    label: eligible.length > 1 ? messages[lang].generateBatch(eligible.length) : messages[lang].generate,
  };
}

export type AppliedColor = Pick<ColorReplacement, 'toHex' | 'toOpacity'>;

export function replacementForIssue(issue: ColorIssue): ColorReplacement {
  const { issueKey: key, origHex: fromHex, safeHex: toHex, origOpacity: fromOpacity, safeOpacity: toOpacity, bgHex } = issue;
  return fromOpacity === undefined ? { key, fromHex, toHex } : { key, fromHex, fromOpacity, bgHex, toHex, toOpacity };
}

export function remainingColorIssues(
  issues: readonly ColorIssue[], optimized: ReadonlyMap<string, AppliedColor> | undefined, useCopy: boolean,
): ColorIssue[] {
  if (!useCopy || !optimized) return [...issues];
  return issues.filter(issue => {
    const applied = optimized.get(issue.issueKey);
    return applied?.toHex !== issue.safeHex || applied?.toOpacity !== issue.safeOpacity;
  });
}

export function previewConclusion(
  issues: readonly Pick<ColorIssue, 'tintTag'>[] | null,
  risk: HeatmapMetrics['riskLevel'] | null,
  hasGradient: boolean,
  dither: DitherMode,
  lang: Lang = 'zh',
): { tone: 'neutral' | 'low' | 'medium' | 'high'; text: string; detail?: string; optimize: boolean } {
  const copy = messages[lang];
  if (!issues || !risk) return { tone: 'neutral', text: copy.checking, optimize: false };
  if (!issues.length && risk === 'low') {
    return { tone: 'low', text: copy.noShift, optimize: false };
  }
  const tone = risk === 'high' ? 'high' : 'medium';
  if ((hasGradient && risk !== 'low' && dither === 'none') || !issues.length) {
    return { tone, text: copy.banding(issues.length), optimize: true };
  }
  const tags = [...new Set(issues.map(issue => issue.tintTag))].slice(0, 2).map(tag => tintLabel(tag, lang)).join(' · ');
  return { tone, ...copy.shifts(issues.length, tags), optimize: true };
}
