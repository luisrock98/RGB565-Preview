import type { ColorIssue } from './optimize';
import type { QuantizationMode, Rgb565Options } from './rgb565';
import { bilingual, isLang, isMessageText, isTheme, LocalizedError, type Lang, type MessageText, type Theme } from './i18n';

export type Source = {
  id: string; name: string; width: number; height: number;
  isGeneratedPreview: boolean; isOversized: boolean;
};
export type LayerCounts = {
  convertedNodes: number; convertedPaints: number; convertedImages: number; skippedNodes: number; partialNodes: number;
};
export type Job = {
  sourceIds: string[];
  options: Rgb565Options;
  overwriteExisting: boolean;
} & ({ mode: 'raster'; includeHeatmap: boolean } | { mode: 'layers'; inPlace: boolean });
export type PixelReply = { converted: Uint8Array; heatmap?: Uint8Array; width: number; height: number };
export type Result = {
  completed: number; skippedSources: number; elapsedMs: number; notes: MessageText[]; counts?: LayerCounts;
};
export type ColorReplacement = {
  key: string; fromHex: string; fromOpacity?: number; bgHex?: string; toHex: string; toOpacity?: number;
};
export type ToSandbox =
  | { type: 'ready'; lang?: Lang }
  | { type: 'save-theme'; theme: Theme }
  | { type: 'save-lang'; lang: Lang }
  | { type: 'preview-request'; requestId: string; sourceId: string }
  | { type: 'run'; requestId: string; job: Job }
  | { type: 'scan-request'; requestId: string; sourceId: string; quantization: QuantizationMode }
  | { type: 'locate-nodes'; requestId: string; sourceId: string; nodeIds: string[] }
  | { type: 'optimize-colors'; requestId: string; sourceId: string; replacements: ColorReplacement[]; useCopy: boolean; quantization: QuantizationMode }
  | ({ type: 'pixels-done'; requestId: string } & PixelReply)
  | { type: 'pixels-error'; requestId: string; message: MessageText };
export type ToPanel =
  | { type: 'selection'; sources: Source[] }
  | { type: 'preview-source'; requestId: string; sourceId: string; bytes: Uint8Array; scale: number }
  | { type: 'preview-error'; requestId: string; message: MessageText }
  | { type: 'pixels-request'; requestId: string; bytes: Uint8Array; options: Rgb565Options; includeHeatmap: boolean; knownSrgb: boolean }
  | { type: 'progress'; requestId: string; current: number; total: number; nodeName: MessageText }
  | { type: 'run-done'; requestId: string; result: Result }
  | { type: 'run-error'; requestId: string; message: MessageText }
  | { type: 'scan-result'; requestId: string; sourceId: string; issues: ColorIssue[]; hasGradient: boolean; scannedLayers: number }
  | { type: 'scan-error'; requestId: string; message: MessageText }
  | { type: 'locate-done'; requestId: string; count: number }
  | { type: 'optimize-done'; requestId: string; sourceId: string; useCopy: boolean; replacedPaints: number;
    affectedNodes: number; skippedNodes: number; partialNodes: number; copyName?: string; appliedHexes?: string[]; failure?: MessageText }
  | { type: 'optimize-error'; requestId: string; message: MessageText };

function record(message: unknown): message is Record<string, unknown> {
  return typeof message === 'object' && message !== null;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isQuantization(value: unknown): value is QuantizationMode {
  return value === 'truncate' || value === 'round';
}

function isRgbHex(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function isColorReplacement(value: unknown): value is ColorReplacement {
  return record(value) && isId(value.key) && isRgbHex(value.fromHex) && isRgbHex(value.toHex)
    && isOptionalOpacity(value.fromOpacity) && isOptionalOpacity(value.toOpacity)
    && (value.bgHex === undefined || isRgbHex(value.bgHex));
}

function isOptionalOpacity(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1);
}

function isOptions(options: unknown): options is Rgb565Options {
  return record(options) && isQuantization(options.quantization)
    && (options.dither === 'none' || options.dither === 'floyd-steinberg' || options.dither === 'bayer4x4');
}

function isPixelDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isToSandbox(message: unknown): message is ToSandbox {
  if (!record(message)) return false;
  if (message.type === 'ready') return message.lang === undefined || isLang(message.lang);
  if (message.type === 'save-theme') return isTheme(message.theme);
  if (message.type === 'save-lang') return isLang(message.lang);
  if (!isId(message.requestId)) return false;
  switch (message.type) {
    case 'preview-request': return typeof message.sourceId === 'string';
    case 'scan-request': return isId(message.sourceId) && isQuantization(message.quantization);
    case 'locate-nodes': return isId(message.sourceId) && Array.isArray(message.nodeIds)
      && Array.from(message.nodeIds).every(isId);
    case 'optimize-colors': return isId(message.sourceId) && isQuantization(message.quantization)
      && typeof message.useCopy === 'boolean' && Array.isArray(message.replacements) && message.replacements.length > 0
      && Array.from(message.replacements).every(isColorReplacement);
    case 'pixels-done': return isPixelDimension(message.width) && isPixelDimension(message.height)
      && message.converted instanceof Uint8Array
      && (message.heatmap === undefined || message.heatmap instanceof Uint8Array);
    case 'pixels-error': return isMessageText(message.message);
    case 'run': {
      const job = message.job;
      return record(job) && Array.isArray(job.sourceIds)
        && job.sourceIds.every((id: unknown) => typeof id === 'string')
        && isOptions(job.options) && typeof job.overwriteExisting === 'boolean'
        && ((job.mode === 'raster' && typeof job.includeHeatmap === 'boolean')
          || (job.mode === 'layers' && typeof job.inPlace === 'boolean'));
    }
    default: return false;
  }
}

type PendingPixel = { resolve: (result: PixelReply) => void; reject: (error: Error) => void };

export class PixelRequests {
  private serial = 0;
  private readonly pending = new Map<string, PendingPixel>();

  constructor(private readonly post: (message: ToPanel) => void) {}

  convert(bytes: Uint8Array, options: Rgb565Options, includeHeatmap: boolean, knownSrgb = false): Promise<PixelReply> {
    const requestId = 'pixels-' + ++this.serial;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new LocalizedError(bilingual(copy => copy.pixelTimeout)));
      }, 60_000);
      this.pending.set(requestId, {
        resolve: result => { clearTimeout(timeout); resolve(result); },
        reject: error => { clearTimeout(timeout); reject(error); },
      });
      try {
        this.post({ type: 'pixels-request', requestId, bytes, options, includeHeatmap, knownSrgb });
      } catch (error) {
        this.pending.delete(requestId);
        clearTimeout(timeout);
        reject(error);
      }
    });
  }

  receive(reply: Extract<ToSandbox, { type: 'pixels-done' | 'pixels-error' }>): void {
    const pending = this.pending.get(reply.requestId);
    if (!pending) return;
    this.pending.delete(reply.requestId);
    if (reply.type === 'pixels-done') pending.resolve(reply);
    else pending.reject(new LocalizedError(reply.message));
  }
}

export function messageError(error: unknown): MessageText {
  if (error instanceof LocalizedError) return error.display;
  return error instanceof Error ? error.message : String(error);
}
