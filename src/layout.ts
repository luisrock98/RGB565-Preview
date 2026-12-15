import { translatedError } from './i18n';

export type OutputKind = 'preview' | 'heatmap' | 'optimize-copy' | 'layer-copy';
export type Bounds = { x: number; y: number; width: number; height: number };
export type Ancestor = { type: string; layoutMode?: string; locked?: boolean };

export const outputGap = 40;
export const maxPreviewSide = 4096;
export const maxPreviewPixels = 4_000_000;

const suffix: Record<OutputKind, string> = {
  preview: 'RGB565', heatmap: 'RGB565 色差图', 'optimize-copy': 'RGB565 优化', 'layer-copy': 'RGB565 图层',
};

export function outputName(sourceName: string, kind: OutputKind): string {
  return sourceName + ' [' + suffix[kind] + ']';
}

export function isOutputKind(kind: string): kind is OutputKind {
  return Object.prototype.hasOwnProperty.call(suffix, kind);
}

export function previewScale(width: number, height: number): number {
  // Round up conservatively for fractional Figma bounds and PNG rasterization.
  const w = Math.max(1, Math.ceil(width));
  const h = Math.max(1, Math.ceil(height));
  if (w <= maxPreviewSide && h <= maxPreviewSide && w * h <= maxPreviewPixels) return 1;
  return Math.min((maxPreviewSide - 1) / w, (maxPreviewSide - 1) / h,
    Math.sqrt((maxPreviewPixels - 2 * maxPreviewSide) / (w * h)));
}

// Ancestors are ordered from the immediate parent to PAGE.
export function placementAncestor(ancestors: readonly Ancestor[]): { parentIndex: number; anchorIndex: number } {
  const parent = ancestors[0];
  if (!parent) throw translatedError('noParent');
  const unsafe = ancestors.some(node =>
    (node.layoutMode !== undefined && node.layoutMode !== 'NONE')
    || node.type === 'INSTANCE' || node.type === 'COMPONENT' || node.type === 'COMPONENT_SET'
    || node.locked,
  );
  if (!unsafe && ['PAGE', 'SECTION', 'FRAME'].includes(parent.type)) {
    return { parentIndex: 0, anchorIndex: -1 };
  }
  const page = ancestors.findIndex(node => node.type === 'PAGE');
  if (page < 0) throw translatedError('noPage');
  return { parentIndex: page, anchorIndex: page - 1 };
}

export function placeRight(anchor: Bounds, size: Pick<Bounds, 'width' | 'height'>, occupied: readonly Bounds[]): Bounds {
  const y = anchor.y;
  let x = anchor.x + anchor.width + outputGap;
  const inRow = occupied.filter(other => other.y < y + size.height && y < other.y + other.height)
    .sort((a, b) => a.x - b.x);
  for (const other of inRow) {
    if (other.x >= x + size.width + outputGap) break;
    if (other.x + other.width + outputGap > x) x = other.x + other.width + outputGap;
  }
  return { x, y, width: size.width, height: size.height };
}
