import { bilingual, isLang, isTheme, messages, textFor, translatedError, type Lang, type MessageText } from './i18n';
import { convertNormalizedRgbToRgb565, formatRgb888, rgb888ToRgb565Pixel, type Rgb565Options } from './rgb565';
import { buildColorIssues, colorIssueKey, compositeOver, diagnoseColor, type RawColorUsage, type Rgb8 } from './optimize';
import { isOutputKind, outputName, placeRight, placementAncestor, previewScale, type Bounds, type OutputKind } from './layout';
import { isToSandbox, messageError, PixelRequests, type Job, type LayerCounts, type Result, type Source,
  type ColorReplacement, type ToPanel, type ToSandbox } from './protocol';

type Container = PageNode | FrameNode | SectionNode;
type PreviewRequest = Extract<ToSandbox, { type: 'preview-request' }>;
type RunRequest = Extract<ToSandbox, { type: 'run' }>;
type ScanRequest = Extract<ToSandbox, { type: 'scan-request' }>;
type LocateRequest = Extract<ToSandbox, { type: 'locate-nodes' }>;
type OptimizeRequest = Extract<ToSandbox, { type: 'optimize-colors' }>;
type ImageHashes = { converted: string; heatmap?: string };

const kindKey = 'rgb565_kind';
const sourceKey = 'rgb565_source_id';
const optionsKey = 'rgb565_options';
const post = (message: ToPanel) => figma.ui.postMessage(message);
const pixelRequests = new PixelRequests(post);
let pinnedLocate: { pageId: string; nodeIds: ReadonlySet<string> } | undefined;
let locateVersion = 0;

function fromOutput(node: BaseNode | null): boolean {
  for (let ancestor = node; ancestor && ancestor.type !== 'PAGE'; ancestor = ancestor.parent) {
    if (isOutputKind(ancestor.getPluginData(kindKey))) return true;
  }
  return false;
}

function sizeForExport(node: SceneNode): { width: number; height: number } {
  const bounds = node.absoluteBoundingBox;
  return { width: Math.max(node.width, bounds?.width ?? 0), height: Math.max(node.height, bounds?.height ?? 0) };
}

function summary(node: SceneNode): Source {
  const size = sizeForExport(node);
  return {
    id: node.id, name: node.name, width: node.width, height: node.height,
    isGeneratedPreview: fromOutput(node), isOversized: previewScale(size.width, size.height) < 1,
  };
}

function matchesSelection(selection: readonly SceneNode[], nodeIds: ReadonlySet<string>): boolean {
  return selection.length === nodeIds.size && selection.every(node => nodeIds.has(node.id));
}

function sendSelection(): void {
  const page = figma.currentPage;
  if (pinnedLocate?.pageId === page.id && matchesSelection(page.selection, pinnedLocate.nodeIds)) return;
  pinnedLocate = undefined;
  locateVersion++;
  post({ type: 'selection', sources: page.selection.map(summary) });
}

function belongsTo(node: BaseNode, page: PageNode): boolean {
  for (let current: BaseNode | null = node; current; current = current.parent) {
    if (current.type === 'PAGE') return current.id === page.id;
  }
  return false;
}

async function sourceNode(id: string, page: PageNode): Promise<SceneNode | null> {
  const node = await figma.getNodeByIdAsync(id);
  return node && node.type !== 'DOCUMENT' && node.type !== 'PAGE' && belongsTo(node, page) ? node : null;
}

async function requireSource(id: string, page: PageNode): Promise<SceneNode> {
  const node = await sourceNode(id, page);
  if (!node || fromOutput(node)) throw translatedError('sourceMissing');
  return node;
}

async function locateNodes({ requestId, sourceId, nodeIds }: LocateRequest): Promise<void> {
  const version = ++locateVersion;
  const page = figma.currentPage;
  const before = new Set(page.selection.map(node => node.id));
  let count = 0;
  try {
    const source = await requireSource(sourceId, page);
    const candidates = await Promise.all(Array.from(new Set(nodeIds), id => sourceNode(id, page)));
    const matched = candidates.filter((node): node is SceneNode => {
      for (let ancestor: BaseNode | null = node; ancestor; ancestor = ancestor.parent) {
        if (ancestor.id === source.id) return true;
      }
      return false;
    });
    if (matched.length && version === locateVersion && page.id === figma.currentPage.id && matchesSelection(page.selection, before)) {
      pinnedLocate = { pageId: page.id, nodeIds: new Set(matched.map(node => node.id)) };
      try {
        page.selection = matched;
      } catch (error) {
        pinnedLocate = undefined;
        throw error;
      }
      count = matched.length;
      figma.viewport.scrollAndZoomIntoView(matched);
    }
  } catch {
    // A stale or restricted lookup leaves the current work area intact.
  } finally {
    post({ type: 'locate-done', requestId, count });
  }
}

function exportPng(node: SceneNode, scale: number): Promise<Uint8Array> {
  return node.exportAsync({
    format: 'PNG', constraint: { type: 'SCALE', value: scale },
    useAbsoluteBounds: true, contentsOnly: true, colorProfile: 'SRGB',
  });
}

let queuedPreview: { request: PreviewRequest; page: PageNode } | undefined;
let exportingPreview = false;

async function drainPreviews(): Promise<void> {
  if (exportingPreview) return;
  exportingPreview = true;
  try {
    while (queuedPreview) {
      const { request, page } = queuedPreview;
      queuedPreview = undefined;
      const { sourceId, requestId } = request;
      try {
        const node = await requireSource(sourceId, page);
        const { width, height } = sizeForExport(node);
        const scale = previewScale(width, height);
        const bytes = await exportPng(node, scale);
        if (!queuedPreview) post({ type: 'preview-source', requestId, sourceId, bytes, scale });
      } catch (error) {
        if (!queuedPreview) post({ type: 'preview-error', requestId, message: messageError(error) });
      }
    }
  } finally {
    exportingPreview = false;
  }
}

function container(node: BaseNode): node is Container {
  return node.type === 'PAGE' || node.type === 'SECTION' || node.type === 'FRAME';
}

function placement(source: SceneNode): { parent: Container; anchor: SceneNode } {
  const lineage: (SceneNode | PageNode)[] = [];
  for (let parent = source.parent; parent && parent.type !== 'DOCUMENT'; parent = parent.parent) {
    lineage.push(parent);
  }
  const { parentIndex, anchorIndex } = placementAncestor(lineage);
  const parent = lineage[parentIndex];
  const anchor = anchorIndex < 0 ? source : lineage[anchorIndex];
  if (!container(parent) || anchor.type === 'PAGE') throw translatedError('noOutputParent');
  return { parent, anchor };
}

function localBounds(node: SceneNode, parent: Container): Bounds {
  const [[a, c, tx], [b, d, ty]] = parent.type === 'PAGE' ? [[1, 0, 0], [0, 1, 0]] : parent.absoluteTransform;
  const [[e, g, ux], [f, h, uy]] = node.absoluteTransform;
  const determinant = a * d - b * c;
  const points = [[0, 0], [node.width, 0], [0, node.height], [node.width, node.height]].map(([x, y]) => {
    const px = e * x + g * y + ux - tx;
    const py = f * x + h * y + uy - ty;
    return [(d * px - c * py) / determinant, (a * py - b * px) / determinant];
  });
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function canOverwrite(node: SceneNode): boolean {
  return !node.locked && node.parent !== null && container(node.parent) && placement(node).parent.id === node.parent.id;
}

function previousOutput(page: PageNode, source: SceneNode, kind: OutputKind): SceneNode | undefined {
  return page.findAllWithCriteria({
    types: [kind === 'layer-copy' || kind === 'optimize-copy' ? source.type : 'FRAME'],
    pluginData: { keys: [kindKey, sourceKey] },
  }).reverse().find(node => node.getPluginData(kindKey) === kind
    && node.getPluginData(sourceKey) === source.id && (kind === 'optimize-copy' || canOverwrite(node)));
}

function nextPosition(parent: Container, anchor: SceneNode, size: Pick<Bounds, 'width' | 'height'>, omit?: SceneNode): Bounds {
  return placeRight(localBounds(anchor, parent), size,
    parent.children.filter(child => child.id !== omit?.id).map(child => localBounds(child, parent)));
}

function mark(node: SceneNode, source: SceneNode, kind: OutputKind, options: Rgb565Options): void {
  node.name = outputName(source.name, kind);
  node.setPluginData(kindKey, kind);
  node.setPluginData(sourceKey, source.id);
  node.setPluginData(optionsKey, JSON.stringify(options));
}

async function writeRaster(
  page: PageNode, source: SceneNode, anchor: SceneNode, kind: 'preview' | 'heatmap', hash: string,
  size: Pick<Bounds, 'width' | 'height'>, job: Job,
): Promise<FrameNode> {
  const existing = job.overwriteExisting ? previousOutput(page, source, kind) : undefined;
  const width = Math.max(1, size.width), height = Math.max(1, size.height);
  const update = existing?.type === 'FRAME' ? existing : undefined;
  const targetPlacement = update ? undefined : placement(anchor);
  const position = targetPlacement ? nextPosition(targetPlacement.parent, targetPlacement.anchor, { width, height }) : undefined;
  const frame = update ?? figma.createFrame();
  try {
    if (targetPlacement && position) {
      targetPlacement.parent.appendChild(frame);
      frame.x = position.x;
      frame.y = position.y;
    }
    if (frame.fillStyleId) await frame.setFillStyleIdAsync('');
    frame.resizeWithoutConstraints(width, height);
    frame.fills = [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }];
    frame.clipsContent = true;
    mark(frame, source, kind, job.options);
    return frame;
  } catch (error) {
    if (!update) frame.remove();
    throw error;
  }
}

async function rasterize(page: PageNode, source: SceneNode, job: Extract<Job, { mode: 'raster' }>): Promise<void> {
  if (summary(source).isOversized) throw translatedError('exportLimit');
  const bytes = await exportPng(source, 1);
  const result = await pixelRequests.convert(bytes, job.options, job.includeHeatmap, true);
  const hashes: ImageHashes = { converted: figma.createImage(result.converted).hash };
  if (job.includeHeatmap) {
    if (!result.heatmap) throw translatedError('missingHeatmap');
    hashes.heatmap = figma.createImage(result.heatmap).hash;
  }
  const preview = await writeRaster(page, source, source, 'preview', hashes.converted, result, job);
  if (hashes.heatmap) {
    await writeRaster(page, source, preview, 'heatmap', hashes.heatmap, result, job);
  }
}

function variableReader() {
  const variables = new Map<string, Promise<Variable | null>>();
  function variableFor(alias?: VariableAlias): Promise<Variable | null> | undefined {
    if (!alias) return;
    const cached = variables.get(alias.id);
    if (cached) return cached;
    const pending = figma.variables.getVariableByIdAsync(alias.id);
    variables.set(alias.id, pending);
    return pending;
  }

  async function resolvedColor(color: RGB, alias: VariableAlias | undefined, consumer: SceneNode): Promise<RGB | RGBA> {
    const variable = await variableFor(alias);
    const value = variable?.resolveForConsumer(consumer).value;
    return value !== null && typeof value === 'object' && 'r' in value ? value : color;
  }

  return { variableFor, resolvedColor };
}

function rgb8(color: RGB): [number, number, number] {
  const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  return [byte(color.r), byte(color.g), byte(color.b)];
}

function transparent(color: RGB | RGBA): boolean {
  return 'a' in color && color.a === 0;
}

function visibleNode(node: SceneNode): boolean {
  return node.visible !== false && (!('opacity' in node) || node.opacity !== 0);
}

function visibleBranch(node: SceneNode): boolean {
  for (let current: BaseNode | null = node; current && current.type !== 'PAGE' && current.type !== 'DOCUMENT'; current = current.parent) {
    if (!visibleNode(current)) return false;
  }
  return true;
}

function visiblePaint(paint: Paint): boolean {
  return paint.visible !== false && paint.opacity !== 0;
}

function isShadow(effect: Effect): effect is DropShadowEffect | InnerShadowEffect {
  return effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW';
}

// A transparent starting canvas still permits the legacy foreground check. A known
// complex underlay cannot safely inherit a uniform color from farther down the stack.
type Background = Rgb8 | 'complex' | null;
type SolidUsage = Pick<RawColorUsage, 'origHex' | 'opacity' | 'bg' | 'opacityTarget'> & Rgb8;
type PaintSample = { paint: Paint; solid?: SolidUsage; foreground?: Rgb8; paintAlpha?: number };
type Replacement = { rgb: Rgb8; color: RGB; fromOpacity?: number; toOpacity?: number; display: Rgb8; targetKey?: string };

const opaqueThreshold = 0.999;

function hexOf(color: Rgb8): string {
  return formatRgb888(color.r, color.g, color.b);
}

function usageKey(usage: Pick<RawColorUsage, 'origHex' | 'opacity' | 'bg'>): string {
  return colorIssueKey(usage.origHex, usage.opacity, usage.bg && hexOf(usage.bg));
}

function layerOpacity(node: SceneNode, inherited: number): number {
  return inherited * ('opacity' in node ? node.opacity ?? 1 : 1);
}

function blendBackground(paint: SolidPaint, fg: Rgb8, alpha: number, bg: Background): Background {
  if (alpha <= 0) return bg;
  if (paint.blendMode !== undefined && paint.blendMode !== 'NORMAL') return 'complex';
  if (alpha >= opaqueThreshold) return fg;
  return bg && bg !== 'complex' ? compositeOver(fg, bg, alpha) : bg;
}

async function paintStack(paints: readonly Paint[], node: SceneNode, inheritedBg: Background, nodeOpacity: number,
  resolve: ReturnType<typeof variableReader>['resolvedColor'],
): Promise<{ samples: PaintSample[]; background: Background }> {
  const samples: PaintSample[] = [];
  let background = inheritedBg;
  for (const paint of paints) {
    const sample: PaintSample = { paint };
    samples.push(sample);
    if (!visiblePaint(paint)) continue;
    if (paint.type !== 'SOLID') {
      background = 'complex';
      continue;
    }
    const color = paint.boundVariables?.color ? await resolve(paint.color, paint.boundVariables.color, node) : paint.color;
    const paintAlpha = paint.opacity ?? ('a' in color && typeof color.a === 'number' ? color.a : 1);
    const alpha = paintAlpha * nodeOpacity;
    if (alpha <= 0) continue;
    const [r, g, b] = rgb8(color);
    const fg = { r, g, b };
    const origHex = hexOf(fg);
    sample.paintAlpha = paintAlpha;
    sample.foreground = fg;
    if (paint.blendMode !== undefined && paint.blendMode !== 'NORMAL') {
      if (alpha >= opaqueThreshold) sample.solid = { ...fg, origHex };
    } else if (alpha >= opaqueThreshold || background === null) {
      sample.solid = { ...fg, origHex };
    } else if (background !== 'complex') {
      sample.solid = { ...fg, origHex, opacity: alpha, bg: background,
        opacityTarget: paintAlpha < opaqueThreshold ? 'paint' : 'node' };
    }
    background = blendBackground(paint, fg, alpha, background);
  }
  return { samples, background };
}

async function collectColors(root: SceneNode) {
  const usages = new Map<string, RawColorUsage>();
  const { resolvedColor } = variableReader();
  let hasGradient = false;
  let scannedLayers = 0;

  function addUsage(node: SceneNode, usage: SolidUsage): void {
    const key = usageKey(usage);
    const match = usages.get(key);
    if (!match) usages.set(key, { ...usage, nodeIds: [node.id] });
    else {
      if (match.nodeIds[match.nodeIds.length - 1] !== node.id) match.nodeIds.push(node.id);
      // If any matching usage has layer opacity, the shared recommendation must preserve it.
      if (usage.opacityTarget === 'node') match.opacityTarget = 'node';
    }
  }

  async function addColor(node: SceneNode, color: RGB | RGBA, alias?: VariableAlias): Promise<boolean> {
    if (transparent(color)) return false;
    const resolved = alias ? await resolvedColor(color, alias, node) : color;
    if (transparent(resolved)) return false;
    const [r, g, b] = rgb8(resolved);
    addUsage(node, { origHex: formatRgb888(r, g, b), r, g, b });
    return true;
  }

  async function addPaints(node: SceneNode, paints: readonly Paint[], bg: Background, opacity: number): Promise<Background> {
    const stack = await paintStack(paints, node, bg, opacity, resolvedColor);
    for (const { paint, solid } of stack.samples) {
      if (solid) addUsage(node, solid);
      else if (visiblePaint(paint) && 'gradientStops' in paint) {
        for (const stop of paint.gradientStops) {
          if (await addColor(node, stop.color, stop.boundVariables?.color)) hasGradient = true;
        }
      }
    }
    return stack.background;
  }

  async function visit(node: SceneNode, inheritedBg: Background, inheritedOpacity: number): Promise<void> {
    if (!visibleNode(node)) return;
    scannedLayers++;
    const opacity = layerOpacity(node, inheritedOpacity);
    let bg = inheritedBg;
    if ('fills' in node) {
      if (node.type === 'TEXT' && (node.fills === figma.mixed || node.fillStyleId === figma.mixed)) {
        for (const segment of node.getStyledTextSegments(['fills'])) await addPaints(node, segment.fills, bg, opacity);
      } else if (node.fills !== figma.mixed) {
        bg = await addPaints(node, node.fills, bg, opacity);
      }
    }
    if ('strokes' in node) await addPaints(node, node.strokes, bg, opacity);
    if ('effects' in node) {
      for (const effect of node.effects) {
        if ('visible' in effect && effect.visible === false) continue;
        if (isShadow(effect)) await addColor(node, effect.color, effect.boundVariables?.color);
        else if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') hasGradient = true;
      }
    }
    if ('children' in node) {
      for (const child of node.children) {
        if (!isOutputKind(child.getPluginData(kindKey))) await visit(child, bg, opacity);
      }
    }
  }

  if (visibleBranch(root)) await visit(root, null, 1);
  return { usages, hasGradient, scannedLayers };
}

async function scanColors({ requestId, sourceId, quantization }: ScanRequest): Promise<void> {
  try {
    const source = await requireSource(sourceId, figma.currentPage);
    const { usages, hasGradient, scannedLayers } = await collectColors(source);
    const issues = buildColorIssues(Array.from(usages.values()), quantization);
    post({ type: 'scan-result', requestId, sourceId, issues, hasGradient, scannedLayers });
  } catch (error) {
    post({ type: 'scan-error', requestId, message: messageError(error) });
  }
}

function layerConverter(options: Rgb565Options, replacements?: ReadonlyMap<string, Replacement>) {
  const counts: LayerCounts = { convertedNodes: 0, convertedPaints: 0, convertedImages: 0, skippedNodes: 0, partialNodes: 0 };
  const images = new Map<string, string>();
  const { variableFor, resolvedColor } = variableReader();
  const fonts = new Map<string, Promise<void>>();
  let failure: MessageText | undefined;

  async function bytesForImage(hash: string): Promise<string> {
    const cached = images.get(hash);
    if (cached) return cached;
    const image = figma.getImageByHash(hash);
    if (!image) throw translatedError('missingImage');
    const result = await pixelRequests.convert(await image.getBytesAsync(), options, false);
    const convertedHash = figma.createImage(result.converted).hash;
    images.set(hash, convertedHash);
    counts.convertedImages++;
    return convertedHash;
  }

  async function colorFor(color: RGB | RGBA, alias: VariableAlias | undefined, consumer: SceneNode): Promise<RGB | undefined> {
    if (replacements && transparent(color)) return;
    const resolved = alias ? await resolvedColor(color, alias, consumer) : color;
    if (!replacements) return convertNormalizedRgbToRgb565(resolved, options.quantization);
    if (!transparent(resolved)) return replacements.get(formatRgb888(...rgb8(resolved)))?.color;
  }

  function replaceSolid(sample: PaintSample & { paint: SolidPaint }, opacity: number, bg: Background): SolidPaint {
    const { paint, solid, paintAlpha } = sample;
    if (!solid || paintAlpha === undefined) return paint;
    const replacement = replacements?.get(usageKey(solid));
    if (!replacement) return paint;
    const { boundVariables, ...literal } = paint;
    let nextAlpha = paintAlpha;
    if (solid.opacity !== undefined && solid.bg) {
      if (!bg || bg === 'complex' || hexOf(bg) !== hexOf(solid.bg)) return paint;
      const { fromOpacity, toOpacity } = replacement;
      if (toOpacity !== undefined && toOpacity !== fromOpacity) {
        if (solid.opacityTarget === 'node' || toOpacity > opacity) throw translatedError('invalidSafeColor');
        nextAlpha = toOpacity / opacity;
      }
      const recomposed = compositeOver(replacement.rgb, solid.bg, nextAlpha * opacity);
      // Rounded percent keys can group paints with slightly different underlying alpha values.
      if (hexOf(recomposed) !== hexOf(replacement.display)
        && diagnoseColor(recomposed.r, recomposed.g, recomposed.b, options.quantization).isProblem) {
        throw translatedError('invalidSafeColor');
      }
    }
    const unbound = boundVariables ? literal : paint;
    return { ...unbound, color: replacement.color, ...(nextAlpha !== 1 || paint.opacity !== undefined ? { opacity: nextAlpha } : {}) };
  }

  async function paintsFor(paints: readonly Paint[], consumer: SceneNode, bg: Background, opacity: number,
    setBackground?: (value: Background) => void,
  ): Promise<{ values: Paint[]; count: number; background: Background }> {
    const stack = replacements ? await paintStack(paints, consumer, bg, opacity, resolvedColor) : undefined;
    if (stack) setBackground?.(stack.background);
    const values: Paint[] = [];
    let count = 0;
    let background = bg;
    for (const [index, paint] of paints.entries()) {
      let updated: Paint = paint;
      if (replacements && !visiblePaint(paint)) {
        values.push(paint);
        continue;
      }
      if (paint.type === 'SOLID') {
        if (stack) {
          const sample = stack.samples[index];
          const solid = replaceSolid({ ...sample, paint }, opacity, background);
          if (sample.foreground && sample.paintAlpha !== undefined) {
            const [r, g, b] = solid === paint ? [sample.foreground.r, sample.foreground.g, sample.foreground.b] : rgb8(solid.color);
            background = blendBackground(solid, { r, g, b }, (solid.opacity ?? sample.paintAlpha) * opacity, background);
          }
          updated = solid;
        } else {
          const { boundVariables, ...literal } = paint;
          const color = await colorFor(paint.color, boundVariables?.color, consumer);
          if (color) updated = { ...literal, color };
        }
      } else if ('gradientStops' in paint) {
        let changed = false;
        const gradientStops: ColorStop[] = [];
        for (const stop of paint.gradientStops) {
          const { boundVariables, ...literal } = stop;
          const color = await colorFor(stop.color, boundVariables?.color, consumer);
          if (color) changed = true;
          gradientStops.push(color ? { ...literal, color: { ...color, a: stop.color.a } } : stop);
        }
        if (changed) updated = { ...paint, gradientStops };
      } else if (!replacements && paint.type === 'IMAGE' && paint.imageHash) {
        updated = { ...paint, imageHash: await bytesForImage(paint.imageHash) };
      }
      if (stack && paint.type !== 'SOLID') background = 'complex';
      values.push(updated);
      if (updated !== paint) count++;
    }
    return { values, count, background };
  }

  async function effectsFor(effects: readonly Effect[], consumer: SceneNode): Promise<{ values: Effect[]; count: number }> {
    const values: Effect[] = [];
    let count = 0;
    for (const effect of effects) {
      if (!isShadow(effect) || (replacements && effect.visible === false)) {
        values.push(effect);
        continue;
      }
      const { boundVariables, ...literal } = effect;
      const color = await colorFor(effect.color, boundVariables?.color, consumer);
      if (!color) {
        values.push(effect);
        continue;
      }
      let updated: Effect = { ...literal, color: { ...color, a: effect.color.a } };
      for (const field of ['radius', 'spread', 'offsetX', 'offsetY'] as const) {
        const binding = boundVariables?.[field];
        if (!binding) continue;
        const variable = await variableFor(binding);
        if (variable) updated = figma.variables.setBoundVariableForEffect(updated, field, variable);
      }
      values.push(updated);
      count++;
    }
    return { values, count };
  }

  async function loadFonts(node: TextNode): Promise<void> {
    if (!node.characters.length) return;
    for (const font of node.getRangeAllFontNames(0, node.characters.length)) {
      const key = JSON.stringify(font);
      if (!fonts.has(key)) fonts.set(key, figma.loadFontAsync(font));
      await fonts.get(key);
    }
  }

  async function replaceStyle(styleId: string | typeof figma.mixed, setStyle: (id: string) => Promise<void>,
    write: () => void): Promise<void> {
    if (typeof styleId === 'string' && styleId) {
      await setStyle('');
      try {
        write();
      } catch (error) {
        try {
          await setStyle(styleId);
        } catch {
          // Keep the original write failure available to the panel.
        }
        throw error;
      }
    } else {
      write();
    }
  }

  async function visit(node: SceneNode, consumer: SceneNode, locked = false, inheritedBg: Background = null,
    inheritedOpacity = 1,
  ): Promise<void> {
    if (replacements && !visibleNode(node)) return;
    const restricted = locked || node.locked;
    let bg = inheritedBg;
    const opacity = layerOpacity(node, inheritedOpacity);
    if (restricted) {
      counts.skippedNodes++;
    } else {
      let written = 0;
      let failed = false;
      const attempt = async (update: () => Promise<void>) => {
        try {
          await update();
        } catch (error) {
          failed = true;
          failure ??= messageError(error);
        }
      };
      if ('fills' in node) {
        await attempt(async () => {
          if (node.type === 'TEXT' && (node.fills === figma.mixed || node.fillStyleId === figma.mixed)) {
            if (!replacements) await loadFonts(node);
            const segments = node.getStyledTextSegments(['fills', 'fillStyleId']);
            let replacementFonts: Promise<void> | undefined;
            for (const { start, end, fills, fillStyleId } of segments) {
              await attempt(async () => {
                const { values, count } = await paintsFor(fills, consumer, bg, opacity);
                if (!count) return;
                if (replacements) await (replacementFonts ??= loadFonts(node));
                await replaceStyle(fillStyleId, id => node.setRangeFillStyleIdAsync(start, end, id),
                  () => node.setRangeFills(start, end, values));
                written += count;
              });
            }
          } else if (node.fills !== figma.mixed) {
            const { values, count, background } = await paintsFor(node.fills, consumer, bg, opacity, value => { bg = value; });
            if (count) {
              await replaceStyle(node.fillStyleId, id => node.setFillStyleIdAsync(id), () => { node.fills = values; });
              bg = background;
              written += count;
            }
          }
        });
      }
      if ('strokes' in node) {
        await attempt(async () => {
          const { values, count } = await paintsFor(node.strokes, consumer, bg, opacity);
          if (count) {
            await replaceStyle(node.strokeStyleId, id => node.setStrokeStyleIdAsync(id), () => { node.strokes = values; });
            written += count;
          }
        });
      }
      if ('effects' in node) {
        await attempt(async () => {
          const { values, count } = await effectsFor(node.effects, consumer);
          if (count) {
            await replaceStyle(node.effectStyleId, id => node.setEffectStyleIdAsync(id), () => { node.effects = values; });
            written += count;
          }
        });
      }
      if (written > 0) {
        counts.convertedNodes++;
        counts.convertedPaints += written;
        if (failed) counts.partialNodes++;
      } else if (failed) {
        counts.skippedNodes++;
      }
    }
    if ('children' in node) {
      const sources = 'children' in consumer ? consumer.children : [];
      for (const [index, child] of node.children.entries()) {
        if (replacements && isOutputKind(child.getPluginData(kindKey))) continue;
        await visit(child, sources[index] ?? child, restricted, bg, opacity);
      }
    }
  }

  return { counts, visit, get failure() { return failure; } };
}

function hasLockedAncestor(node: SceneNode): boolean {
  for (let parent = node.parent; parent && parent.type !== 'PAGE'; parent = parent.parent) {
    if ('locked' in parent && parent.locked) return true;
  }
  return false;
}

function cloneForOutput(source: SceneNode, kind: 'layer-copy' | 'optimize-copy', options: Rgb565Options,
  existing?: SceneNode): SceneNode {
  const output = placement(source);
  const parent = existing?.parent && container(existing.parent) ? existing.parent : output.parent;
  const position = existing ? localBounds(existing, parent) : nextPosition(parent, output.anchor, localBounds(source, parent));
  const copy = source.clone();
  try {
    // Reparent before the first asynchronous operation so the source's layout settles immediately.
    parent.appendChild(copy);
    const bounds = localBounds(copy, parent);
    copy.x += position.x - bounds.x;
    copy.y += position.y - bounds.y;
    mark(copy, source, kind, options);
    return copy;
  } catch (error) {
    copy.remove();
    throw error;
  }
}

async function convertLayers(
  page: PageNode, source: SceneNode, job: Extract<Job, { mode: 'layers' }>, converter: ReturnType<typeof layerConverter>,
): Promise<void> {
  if (job.inPlace) {
    await converter.visit(source, source, hasLockedAncestor(source));
    return;
  }
  const existing = job.overwriteExisting ? previousOutput(page, source, 'layer-copy') : undefined;
  const copy = cloneForOutput(source, 'layer-copy', job.options, existing);
  try {
    await converter.visit(copy, source);
    existing?.remove();
  } catch (error) {
    copy.remove();
    throw error;
  }
}

async function preserveVariableModes(source: SceneNode, copy: SceneNode): Promise<void> {
  for (const [collectionId, modeId] of Object.entries(source.resolvedVariableModes ?? {})) {
    if (copy.resolvedVariableModes?.[collectionId] === modeId) continue;
    const collection = await figma.variables.getVariableCollectionByIdAsync(collectionId);
    if (!collection) throw translatedError('variableModes');
    copy.setExplicitVariableModeForCollection(collection, modeId);
  }
}

function rgbFromHex(hex: string): Rgb8 {
  const code = Number.parseInt(hex.slice(1), 16);
  return { r: (code >> 16) & 255, g: (code >> 8) & 255, b: code & 255 };
}

function replacementColors(entries: readonly ColorReplacement[], mode: Rgb565Options['quantization']): Map<string, Replacement> {
  const replacements = new Map<string, Replacement>();
  for (const { key, fromHex, fromOpacity, bgHex, toHex, toOpacity } of entries) {
    const original = fromHex.toUpperCase();
    const hex = toHex.toUpperCase();
    const bg = bgHex?.toUpperCase();
    const translucent = fromOpacity !== undefined && fromOpacity < opaqueThreshold;
    if (key.toUpperCase() !== colorIssueKey(original, fromOpacity, bg) || (translucent && !bg)) {
      throw translatedError('invalidSafeColor');
    }
    const rgb = rgbFromHex(hex);
    const { r, g, b } = rgb;
    let display = rgb;
    if (toOpacity !== undefined && toOpacity < 1) {
      if (!translucent || !bg) throw translatedError('invalidSafeColor');
      display = compositeOver(rgb, rgbFromHex(bg), toOpacity);
      if (diagnoseColor(display.r, display.g, display.b, mode).isProblem) throw translatedError('invalidSafeColor');
    } else if (rgb888ToRgb565Pixel(r, g, b, 'truncate').hex888 !== hex) {
      throw translatedError('invalidSafeColor');
    }
    if (original !== hex || (fromOpacity ?? 1) !== (toOpacity ?? fromOpacity ?? 1)) {
      const targetKey = translucent ? colorIssueKey(hex, toOpacity ?? fromOpacity, bg) : undefined;
      replacements.set(key.toUpperCase(), { rgb, display, color: { r: r / 255, g: g / 255, b: b / 255 },
        fromOpacity, toOpacity, targetKey });
    }
  }
  return replacements;
}

async function optimizeColors({ requestId, sourceId, replacements: entries, useCopy, quantization }: OptimizeRequest): Promise<void> {
  if (running) {
    post({ type: 'optimize-error', requestId, message: bilingual(copy => copy.optimizeBusy) });
    return;
  }
  running = true;
  let created: SceneNode | undefined;
  try {
    const page = figma.currentPage;
    const source = await requireSource(sourceId, page);
    if (!visibleBranch(source)) throw translatedError('sourceHidden');
    const replacements = replacementColors(entries, quantization);
    const options: Rgb565Options = { quantization, dither: 'none' };
    let target = useCopy ? previousOutput(page, source, 'optimize-copy') : source;
    if (!target) {
      created = cloneForOutput(source, 'optimize-copy', options);
      target = created;
      await preserveVariableModes(source, target);
    }
    if (!visibleBranch(target)) throw translatedError('copyHidden');
    const converter = layerConverter(options, replacements);
    await converter.visit(target, target, hasLockedAncestor(target));
    const { convertedPaints, convertedNodes, skippedNodes, partialNodes } = converter.counts;
    let appliedHexes: string[] = [];
    const keepsCopy = useCopy && (!created || convertedPaints > 0);
    if (created && !keepsCopy) {
      created.remove();
      created = undefined;
    } else {
      // A changed backdrop can remove the old key without installing the requested fix.
      const current = await collectColors(target).catch(() => undefined);
      if (current) {
        const { usages } = current;
        appliedHexes = [...replacements].filter(([key, { targetKey }]) =>
          !usages.has(key) && (!targetKey || usages.has(targetKey))).map(([key]) => key);
      }
    }
    figma.commitUndo();
    post({ type: 'optimize-done', requestId, sourceId, useCopy, replacedPaints: convertedPaints,
      affectedNodes: convertedNodes, skippedNodes, partialNodes, appliedHexes, failure: converter.failure,
      ...(keepsCopy ? { copyName: target.name } : {}) });
    const copy = messages[language];
    const notice = convertedPaints ? copy.optimizeToast(convertedNodes, convertedPaints)
      : appliedHexes.length ? copy.alreadyFixedToast : copy.noFixToast;
    figma.notify(notice);
  } catch (error) {
    if (created && !created.removed) created.remove();
    post({ type: 'optimize-error', requestId, message: messageError(error) });
  } finally {
    running = false;
  }
}

function hasSelectedAncestor(node: SceneNode, ids: ReadonlySet<string>): boolean {
  for (let parent = node.parent; parent && parent.type !== 'PAGE'; parent = parent.parent) {
    if (ids.has(parent.id)) return true;
  }
  return false;
}

let running = false;
async function run({ requestId, job }: RunRequest): Promise<void> {
  if (running) {
    post({ type: 'run-error', requestId, message: bilingual(copy => copy.runBusy) });
    return;
  }
  running = true;
  const started = Date.now();
  const page = figma.currentPage;
  const result: Result = { completed: 0, skippedSources: 0, elapsedMs: 0, notes: [] };
  const layerJob = job.mode === 'layers' ? layerConverter(job.options) : undefined;
  try {
    const ids = new Set(job.sourceIds);
    let current = 0;
    for (const id of ids) {
      current++;
      const source = await sourceNode(id, page);
      post({ type: 'progress', requestId, current, total: ids.size, nodeName: source?.name ?? bilingual(copy => copy.frameRemoved) });
      if (!source || fromOutput(source)) {
        result.skippedSources++;
        result.notes.push(bilingual(copy => source ? copy.generatedNote(source.name) : copy.sourceRemoved));
        continue;
      }
      if (job.mode === 'layers' && hasSelectedAncestor(source, ids)) continue;
      try {
        if (job.mode === 'raster') await rasterize(page, source, job);
        else if (layerJob) await convertLayers(page, source, job, layerJob);
        result.completed++;
      } catch (error) {
        result.skippedSources++;
        const detail = messageError(error);
        result.notes.push(bilingual((copy, lang) => copy.errorNote(source.name, textFor(detail, lang))));
      }
    }
    if (layerJob) result.counts = layerJob.counts;
    result.elapsedMs = Date.now() - started;
    post({ type: 'run-done', requestId, result });
    if (result.completed) figma.notify(messages[language].batchToast(result.completed, result.elapsedMs));
  } catch (error) {
    post({ type: 'run-error', requestId, message: messageError(error) });
  } finally {
    figma.commitUndo();
    running = false;
  }
}

const THEME_STORAGE_KEY = 'rgb565-theme-v1';
const LANG_STORAGE_KEY = 'rgb565-lang-v1';
let language: Lang = 'zh';
let preferenceWrites = Promise.resolve();

async function readPreference(key: string): Promise<unknown> {
  try {
    return await figma.clientStorage?.getAsync(key);
  } catch {
    return undefined;
  }
}

function savePreference(key: string, value: string): void {
  preferenceWrites = preferenceWrites.then(async () => {
    try {
      await figma.clientStorage?.setAsync(key, value);
    } catch {
      // The selection stays active for this session if local storage is unavailable.
    }
  });
}

async function init(): Promise<void> {
  const [storedTheme, storedLang] = await Promise.all([readPreference(THEME_STORAGE_KEY), readPreference(LANG_STORAGE_KEY)]);
  const theme = isTheme(storedTheme) ? storedTheme : 'light';
  const lang = isLang(storedLang) ? storedLang : 'auto';
  if (lang !== 'auto') language = lang;

  const html = __html__.replace(/<html\b[^>]*>/, root => root
    .replace('data-theme="light"', 'data-theme="' + theme + '"')
    .replace('data-lang="auto"', 'data-lang="' + lang + '"')
    .replace('lang="zh-CN"', lang === 'en' ? 'lang="en"' : 'lang="zh-CN"'));
  figma.showUI(html, { width: 420, height: 652, themeColors: false });
  figma.on('selectionchange', sendSelection);
  figma.on('currentpagechange', () => {
    pinnedLocate = undefined;
    sendSelection();
  });
  figma.ui.onmessage = (message: unknown) => {
    if (!isToSandbox(message)) return;
    switch (message.type) {
      case 'ready':
        if (message.lang) language = message.lang;
        sendSelection();
        break;
      case 'save-theme':
        savePreference(THEME_STORAGE_KEY, message.theme);
        break;
      case 'save-lang':
        language = message.lang;
        savePreference(LANG_STORAGE_KEY, language);
        break;
      case 'preview-request':
        queuedPreview = { request: message, page: figma.currentPage };
        void drainPreviews();
        break;
      case 'run': void run(message); break;
      case 'scan-request': void scanColors(message); break;
      case 'locate-nodes': void locateNodes(message); break;
      case 'optimize-colors': void optimizeColors(message); break;
      case 'pixels-done':
      case 'pixels-error': pixelRequests.receive(message); break;
    }
  };
}

void init();
