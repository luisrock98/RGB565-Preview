import { convertRgbaBufferToRgb565, defaultOptions, type DitherMode, type QuantizationMode } from './rgb565';
import { analyzeAndRenderHeatmap, heatmapBands, type HeatmapMetrics } from './heatmap';
import type { ColorIssue } from './optimize';
import { decodePngRgba, encodePngRgba } from './png';
import {
  LatestPreview, comparisonAction, ditherShortcut, dividerHandleY, heatmapFitInsets, initialPanForSource, minimapSize,
  minimapViewportRect, panForZoom, panFromMinimapPoint, previewConclusion, previewGeometry, remainingColorIssues,
  replacementForIssue, splitAt, stripAxis, visibleLayers, type AppliedColor, type View, type Zoom,
} from './preview';
import { messageError, type Job, type Result, type Source, type ToPanel, type ToSandbox } from './protocol';
import {
  bilingual, detectLanguage, formatColorOpacity, isLang, isTheme, LocalizedError, messages, textFor, tintLabel, translatedError,
  type MessageText, type StaticKey, type Theme,
} from './i18n';

type Tab = 'raster' | 'optimize';
type ScanResult = Extract<ToPanel, { type: 'scan-result' }>;
type OptimizeRequest = Extract<ToSandbox, { type: 'optimize-colors' }>;

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new LocalizedError(bilingual(copy => copy.missingControl(id)));
  return node as T;
}

function segments<Value extends string>(id: string, change: (value: Value) => void) {
  const buttons = Array.from(element(id).querySelectorAll<HTMLButtonElement>('button[data-value]'));
  const choose = (value: Value) => {
    const chosen = buttons.find(button => button.dataset.value === value);
    if (!chosen || chosen.getAttribute('aria-pressed') === 'true') return;
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === chosen));
    change(value);
  };
  for (const button of buttons) {
    button.addEventListener('click', () => choose(button.dataset.value as Value));
  }
  return choose;
}

function canvasContext(canvas: HTMLCanvasElement, read = false): CanvasRenderingContext2D {
  const context = canvas.getContext('2d', { willReadFrequently: read });
  if (!context) throw translatedError('missingCanvas');
  return context;
}

async function decode(bytes: Uint8Array, knownSrgb: boolean): Promise<ImageData> {
  const rgba = decodePngRgba(bytes, knownSrgb);
  if (rgba) return new ImageData(rgba.data, rgba.width, rgba.height);
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvasContext(canvas, true);
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

function paint(canvas: HTMLCanvasElement, imageData: ImageData): void {
  if (canvas.width !== imageData.width) canvas.width = imageData.width;
  if (canvas.height !== imageData.height) canvas.height = imageData.height;
  canvasContext(canvas).putImageData(imageData, 0, 0);
}

const ditherLabels = { none: 'noDither', 'floyd-steinberg': 'floyd', bayer4x4: 'bayer' } as const;
const root = document.documentElement;
const storedLang = root.dataset.lang;
let lang = isLang(storedLang) ? storedLang : detectLanguage(navigator.language);
const storedTheme = root.dataset.theme;
let theme: Theme = isTheme(storedTheme) ? storedTheme : 'light';
const send = (message: ToSandbox) => parent.postMessage({ pluginMessage: message }, '*');
let serial = 0;
const nextId = () => 'panel-' + ++serial;

const stage = element('stage');
const picture = element('picture');
const divider = element('divider');
const stageMessage = element('stage-message');
const originalCanvas = element<HTMLCanvasElement>('original');
const convertedCanvas = element<HTMLCanvasElement>('converted');
const heatmapCanvas = element<HTMLCanvasElement>('heatmap');
const legend = element('legend');
const minimap = element('minimap');
const minimapFrame = element('minimap-frame');
const minimapCanvas = element<HTMLCanvasElement>('minimap-canvas');
const minimapViewport = element('minimap-viewport');
const zoomButtons = Array.from(element('zoom').querySelectorAll<HTMLButtonElement>('button[data-value]'));
const fillZoom = element<HTMLButtonElement>('zoom-fill');
const runButton = element<HTMLButtonElement>('run');
const holdButton = element<HTMLButtonElement>('hold');
const refresh = element<HTMLButtonElement>('refresh');
const useCopy = element<HTMLInputElement>('use-copy');
const optimizeAll = element<HTMLButtonElement>('optimize-all');
const issueList = element('issue-list');
const settingsToggle = element<HTMLButtonElement>('settings-toggle');
const settingsPopover = element('setting-controls');

const options = { ...defaultOptions };
const latest = new LatestPreview();
const latestScan = new LatestPreview();
const optimizedBySource = new Map<string, Map<string, AppliedColor>>();
let sources: Source[] = [];
let pageIndex = 0;
let skippedSelection = 0;
let tab: Tab = 'raster';
let view: View = 'converted';
let zoom: Zoom = 'fit';
let axis: ReturnType<typeof stripAxis> = null;
let previewSourceId: string | undefined;
let initializePan = false;
let rendered: { viewport: { width: number; height: number }; geometry: ReturnType<typeof previewGeometry> } | null = null;
let minimapSource: HTMLCanvasElement | null = null;
let minimapPointer: number | null = null;
let wheelZoomDelta = 0;
let wheelZoomTime = 0;
let split = 50;
let originalHeld = false;
let settingsExpanded = false;
let pan = { x: 0, y: 0 };
let drag: { id: number; mode: 'split' | 'pan'; x: number; y: number } | null = null;
let cached: { image: ImageData; scale: number } | null = null;
let metrics: HeatmapMetrics | null = null;
let previewFailed = false;
let scan: ScanResult | null = null;
let scanError: MessageText | null = null;
let activeRun: { id: string; skipped: number; progress?: { current: number; total: number } } | null = null;
let activeOptimize: OptimizeRequest | null = null;
let activeLocate: { id: string; sourceId: string } | null = null;
let recomputeFrame = 0;
let pixels = Promise.resolve();
const statusText: Record<Tab, MessageText> = { raster: '', optimize: '' };
let stageText: MessageText = '';

function statusElement(target: Tab): HTMLElement {
  return element(target === 'raster' ? 'status' : 'optimize-status');
}

function renderStatus(target: Tab): void {
  const status = statusElement(target);
  status.textContent = textFor(statusText[target], lang);
  status.title = status.textContent;
}

function setStatus(target: Tab, text: MessageText, tone = ''): void {
  if (target !== tab) return;
  statusText[target] = text;
  statusElement(target).dataset.tone = tone;
  renderStatus(target);
}

function clearStatuses(): void {
  for (const target of ['raster', 'optimize'] as const) {
    statusText[target] = '';
    statusElement(target).dataset.tone = '';
    renderStatus(target);
  }
}

function setStageText(text: MessageText): void {
  stageText = text;
  stageMessage.textContent = textFor(text, lang);
}

function remainingIssues(): ColorIssue[] {
  return remainingColorIssues(scan?.issues ?? [], scan && optimizedBySource.get(scan.sourceId) || undefined, useCopy.checked);
}

function renderInsight(): void {
  const source = sources[pageIndex];
  const pending = scan ? remainingIssues() : null;
  const fallbackRisk = previewFailed && pending?.length ? 'medium' : null;
  const summary = previewConclusion(pending, metrics?.riskLevel ?? fallbackRisk, !!scan?.hasGradient, options.dither, lang);
  const copy = messages[lang];
  const conclusion = element('conclusion');
  conclusion.dataset.tone = summary.tone;
  const override = !source ? copy.inspectFrame
    : scanError ? copy.scanVerdictError
      : previewFailed && !summary.optimize ? copy.previewVerdictError : null;
  element('conclusion-text').textContent = override ?? summary.text;
  element('conclusion-detail').textContent = override === null ? summary.detail ?? '' : '';
  element('go-optimize').hidden = !summary.optimize;
  const details = metrics ? [
    copy.meanDelta(metrics.avgDeltaE.toFixed(2)),
    copy.maxDelta(metrics.maxDeltaE.toFixed(2)),
    copy.noticeableDelta((metrics.noticeableRatio * 100).toFixed(1)),
  ] : [];
  if (metrics?.worstPixel) {
    const worst = metrics.worstPixel;
    details.push(copy.worstColor(worst.originalHex, worst.convertedHex, worst.hex565));
  }
  conclusion.title = details.join(' · ');
  element('gradient-hint').hidden = !scan?.hasGradient || !metrics || metrics.riskLevel === 'low';
}

function setSettings(expanded: boolean, restoreFocus = false): void {
  settingsExpanded = expanded;
  settingsToggle.setAttribute('aria-expanded', String(expanded));
  settingsPopover.hidden = !expanded;
  if (expanded) {
    settingsPopover.querySelector<HTMLButtonElement>('#quantization [aria-pressed="true"]')?.focus({ preventScroll: true });
  } else if (restoreFocus) {
    settingsToggle.focus({ preventScroll: true });
  }
}

function renderSettings(): void {
  const copy = messages[lang];
  element('settings-summary').textContent = copy.modeValue(options.quantization === 'round', copy[ditherLabels[options.dither]]);
}

function renderZoom(): void {
  const copy = messages[lang];
  fillZoom.hidden = axis === null;
  fillZoom.textContent = axis === 'wide' ? copy.fitHeight : copy.fitWidth;
  for (const button of zoomButtons) button.setAttribute('aria-pressed', String(button.dataset.value === String(zoom)));
}

function renderMinimap(): void {
  minimap.hidden = !cached || stage.dataset.pannable !== 'true';
  if (minimap.hidden || !cached || !rendered) return;
  const thumb = minimapSize(cached.image);
  const source = originalHeld ? originalCanvas : view === 'heatmap' ? heatmapCanvas : convertedCanvas;
  if (source !== minimapSource) {
    minimapFrame.style.width = thumb.width + 'px';
    minimapFrame.style.height = thumb.height + 'px';
    const resolution = window.devicePixelRatio || 1;
    minimapCanvas.width = Math.ceil(thumb.width * resolution);
    minimapCanvas.height = Math.ceil(thumb.height * resolution);
    canvasContext(minimapCanvas).drawImage(source, 0, 0, minimapCanvas.width, minimapCanvas.height);
    minimapSource = source;
  }
  const rect = minimapViewportRect(rendered.viewport, rendered.geometry, thumb);
  minimapViewport.style.left = rect.left + 'px';
  minimapViewport.style.top = rect.top + 'px';
  minimapViewport.style.width = rect.width + 'px';
  minimapViewport.style.height = rect.height + 'px';
}

function renderGeometry(): void {
  if (!cached || stage.clientWidth === 0 || stage.clientHeight === 0) return;
  const { width, height } = stage.getBoundingClientRect();
  const viewport = { width, height };
  const insets = view === 'heatmap' ? heatmapFitInsets : undefined;
  if (initializePan) {
    pan = initialPanForSource(viewport, cached.image, zoom, insets);
    initializePan = false;
  }
  const geometry = previewGeometry(viewport, cached.image, zoom, pan, insets);
  rendered = { viewport, geometry };
  pan = { x: geometry.x, y: geometry.y };
  picture.style.width = geometry.width + 'px';
  picture.style.height = geometry.height + 'px';
  picture.style.transform = `translate(-50%, -50%) translate(${pan.x + geometry.offsetX}px, ${pan.y + geometry.offsetY}px)`;
  picture.style.setProperty('--handle-y', dividerHandleY(viewport.height, geometry) + 'px');
  picture.classList.toggle('pixelated', geometry.pixelated);
  stage.dataset.pannable = String(geometry.width > viewport.width || geometry.height > viewport.height);
  renderMinimap();
}

function renderView(): void {
  const visible = visibleLayers(view, originalHeld);
  picture.hidden = cached === null;
  originalCanvas.hidden = !visible.original;
  convertedCanvas.hidden = !visible.converted;
  heatmapCanvas.hidden = !visible.heatmap;
  divider.hidden = !visible.divider;
  picture.classList.toggle('comparing', visible.divider);
  element('before').hidden = !cached || (!visible.divider && !originalHeld);
  element('after').hidden = !cached || !visible.divider;
  legend.hidden = !cached || !visible.heatmap;
  stage.dataset.legend = String(!legend.hidden);
  holdButton.disabled = !cached;
  holdButton.setAttribute('aria-pressed', String(originalHeld));
  stageMessage.hidden = cached !== null;
  renderMinimap();
}

function setSplit(value: number): void {
  split = value;
  picture.style.setProperty('--split', split + '%');
  divider.setAttribute('aria-valuenow', String(Math.round(split)));
}

function recompute(): void {
  if (!cached) return;
  const { image: { data, width, height } } = cached;
  const converted = convertRgbaBufferToRgb565(data, width, height, options);
  const analysis = analyzeAndRenderHeatmap(data, converted, width, height);
  paint(convertedCanvas, new ImageData(converted, width, height));
  paint(heatmapCanvas, new ImageData(analysis.heatmapRgba, width, height));
  minimapSource = null;
  renderMinimap();
  metrics = analysis.metrics;
  renderInsight();
}

function recomputeNextFrame(): void {
  if (recomputeFrame) return;
  recomputeFrame = requestAnimationFrame(() => {
    recomputeFrame = 0;
    recompute();
  });
}

function renderSelection(): void {
  const source = sources[pageIndex];
  const name = element('source-name');
  const multi = sources.length > 1;
  const previous = element<HTMLButtonElement>('previous');
  const next = element<HTMLButtonElement>('next');
  previous.hidden = next.hidden = !multi;
  previous.disabled = pageIndex === 0;
  next.disabled = pageIndex >= sources.length - 1;
  name.textContent = source?.name ?? messages[lang].noFrame;
  name.title = source?.name ?? '';
  const index = element('page-index');
  index.hidden = !multi;
  index.textContent = multi ? (pageIndex + 1) + '/' + sources.length : '';
  const size = element('source-meta');
  size.textContent = source ? Number(source.width.toFixed(1)) + '×' + Number(source.height.toFixed(1)) : '';
  const oversized = sources.filter(item => item.isOversized).length;
  const scale = source?.isOversized && cached && cached.scale < 1 ? Math.round(cached.scale * 100) : null;
  const notes = bilingual(copy => [
    oversized ? copy.oversizedSelection(oversized) : '',
    scale !== null ? copy.previewScale(scale) : '',
    skippedSelection ? copy.ignoredCopies(skippedSelection) : '',
  ].filter(Boolean).join(' · '));
  size.title = textFor(notes, lang) || (size.textContent ? size.textContent + ' px' : '');
  refresh.disabled = !source;

  const status = statusElement('raster');
  if (tab === 'raster' && !activeRun && (!status.textContent || status.dataset.tone === 'selection')) {
    setStatus('raster', notes, 'selection');
  }
}

function renderActions(): void {
  const comparison = comparisonAction(sources, lang);
  const copy = messages[lang];
  const count = remainingIssues().length;
  const complete = !!scan?.issues.length && count === 0;
  runButton.disabled = !!activeRun || !!activeOptimize || !comparison.eligible.length;
  const progress = activeRun?.progress;
  runButton.textContent = progress ? copy.generateProgress(progress.current, progress.total) + '…'
    : activeRun ? copy.generating : comparison.label;
  optimizeAll.disabled = !!activeRun || !!activeOptimize || count === 0;
  if (complete) optimizeAll.dataset.state = 'complete';
  else delete optimizeAll.dataset.state;
  element('optimize-all-icon').toggleAttribute('hidden', !complete);
  element('optimize-all-label').textContent = complete ? copy.allOptimized : activeOptimize ? copy.fixing : copy.fixAll(count);
  useCopy.disabled = !!activeOptimize;
  element('direct-warning').hidden = useCopy.checked;
}

function loadPreview(): void {
  const source = sources[pageIndex];
  const sourceId = source?.id;
  if (sourceId !== previewSourceId) {
    previewSourceId = sourceId;
    initializePan = sourceId !== undefined;
    axis = null;
    if (zoom === 'fill-short') zoom = 'fit';
    pan = { x: 0, y: 0 };
    setSplit(50);
    renderZoom();
  }
  cached = null;
  rendered = null;
  minimapSource = null;
  minimapPointer = null;
  minimap.dataset.dragging = 'false';
  wheelZoomDelta = 0;
  metrics = null;
  previewFailed = false;
  originalHeld = false;
  drag = null;
  stage.dataset.panning = 'false';
  stage.dataset.pannable = 'false';
  for (const canvas of [originalCanvas, convertedCanvas, heatmapCanvas]) {
    canvas.width = canvas.height = 1;
  }
  renderView();
  latest.clear();
  setStageText(bilingual(copy => source ? copy.loadingPreview : copy.pickFrame));
  if (!source) return;
  const requestId = nextId();
  latest.expect(requestId, source.id);
  send({ type: 'preview-request', requestId, sourceId: source.id });
}

function requestScan(): void {
  scan = null;
  scanError = null;
  latestScan.clear();
  const source = sources[pageIndex];
  if (source) {
    const requestId = nextId();
    latestScan.expect(requestId, source.id);
    send({ type: 'scan-request', requestId, sourceId: source.id, quantization: options.quantization });
  }
  renderDiagnosis();
}

function reloadCurrent(): void {
  activeLocate = null;
  loadPreview();
  requestScan();
  renderSelection();
}

function changePage(index: number): void {
  if (index < 0 || index >= sources.length || index === pageIndex) return;
  pageIndex = index;
  issueList.scrollTop = 0;
  clearStatuses();
  reloadCurrent();
}

async function receivePreview({ requestId, sourceId, bytes, scale }: Extract<ToPanel, { type: 'preview-source' }>): Promise<void> {
  if (!latest.accepts(requestId, sourceId)) return;
  try {
    const image = await decode(bytes, true);
    if (!latest.accepts(requestId, sourceId)) return;
    paint(originalCanvas, image);
    cached = { image, scale };
    axis = stripAxis(image);
    if (axis && initializePan) zoom = 'fill-short';
    if (!axis && zoom === 'fill-short') zoom = 'fit';
    renderZoom();
    recompute();
    renderSelection();
    renderView();
    renderGeometry();
  } catch (error) {
    if (!latest.accepts(requestId, sourceId)) return;
    cached = null;
    previewFailed = true;
    renderView();
    renderInsight();
    const detail = messageError(error);
    setStageText(bilingual((copy, language) => copy.previewError(textFor(detail, language))));
  }
}

async function convertRequest({ requestId, bytes, options, includeHeatmap, knownSrgb }:
  Extract<ToPanel, { type: 'pixels-request' }>): Promise<void> {
  try {
    const { data, width, height } = await decode(bytes, knownSrgb);
    const converted = convertRgbaBufferToRgb565(data, width, height, options);
    const png = encodePngRgba(converted, width, height);
    const heatmap = includeHeatmap
      ? encodePngRgba(analyzeAndRenderHeatmap(data, converted, width, height).heatmapRgba, width, height)
      : undefined;
    send({ type: 'pixels-done', requestId, converted: png, heatmap, width, height });
  } catch (error) {
    send({ type: 'pixels-error', requestId, message: messageError(error) });
  }
}

function swatch(hex: string): HTMLElement {
  const node = document.createElement('i');
  node.className = 'swatch';
  node.style.backgroundColor = hex;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

const iconSizes = { 'arrow-right': 12, aiming: 13, copy: 12, 'check-one': 15 } as const;

function iconpark(name: keyof typeof iconSizes): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  const size = String(iconSizes[name]);
  icon.classList.add('iconpark');
  icon.setAttribute('width', size);
  icon.setAttribute('height', size);
  icon.setAttribute('viewBox', '0 0 48 48');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('focusable', 'false');
  const use = document.createElementNS(namespace, 'use');
  use.setAttribute('href', '#ip-' + name);
  icon.append(use);
  return icon;
}

function issueAction(action: 'copy' | 'locate' | 'replace', issue: ColorIssue, complete = false): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.action = action;
  button.dataset.issueKey = issue.issueKey;
  const copy = messages[lang];
  if (action === 'copy') {
    button.className = 'copy-hex';
    const value = formatColorOpacity(issue.safeHex, issue.safeOpacity);
    button.title = copy.copySafe(value);
    button.setAttribute('aria-label', button.title);
    const label = document.createElement('span');
    label.className = 'safe-label';
    label.textContent = complete ? copy.applied : copy.safeColor;
    const code = document.createElement('code');
    code.textContent = value;
    button.append(label, swatch(issue.displaySafeHex), code, iconpark('copy'));
  } else if (action === 'locate') {
    button.className = 'btn-locate';
    button.title = copy.locateCount(issue.layerCount);
    button.setAttribute('aria-label', copy.locate);
    button.append(iconpark('aiming'));
  } else {
    button.className = 'btn-replace';
    button.textContent = issue.origOpacity === undefined ? copy.fix : copy.fixCompact;
    button.setAttribute('aria-label', copy.fix + ' ' + formatColorOpacity(issue.origHex, issue.origOpacity));
    button.disabled = !!activeRun || !!activeOptimize;
  }
  return button;
}

function issueCard(issue: ColorIssue, complete: boolean): HTMLElement {
  const card = document.createElement('li');
  card.className = 'issue';
  card.dataset.optimized = String(complete);
  const targetHex = complete ? issue.displaySafeHex : issue.simHex;
  const colors = document.createElement('span');
  colors.className = 'color-pair';
  colors.setAttribute('aria-hidden', 'true');
  for (const hex of [issue.displayOrigHex, targetHex]) {
    const half = document.createElement('span');
    half.style.backgroundColor = hex;
    colors.append(half);
  }

  const values = document.createElement('div');
  values.className = 'issue-values';
  const original = document.createElement('code');
  const simulated = document.createElement('code');
  original.textContent = formatColorOpacity(issue.origHex, issue.origOpacity);
  simulated.textContent = targetHex;
  const tint = document.createElement('span');
  tint.className = 'tint';
  tint.textContent = complete ? messages[lang].zeroShift : tintLabel(issue.tintTag, lang);
  values.append(original, iconpark('arrow-right'), simulated, tint);

  const secondary = document.createElement('div');
  secondary.className = 'issue-secondary';
  const count = document.createElement('span');
  count.className = 'issue-meta';
  count.textContent = '· ' + messages[lang].layers(issue.layerCount);
  secondary.append(issueAction('copy', issue, complete), count);
  const detail = document.createElement('div');
  detail.className = 'issue-detail';
  detail.append(values, secondary);

  const actions = document.createElement('div');
  actions.className = 'issue-actions';
  actions.append(issueAction('locate', issue));
  if (complete) {
    const done = document.createElement('span');
    done.className = 'done';
    done.append(iconpark('check-one'), messages[lang].fixed);
    actions.append(done);
  } else {
    actions.append(issueAction('replace', issue));
  }
  card.append(colors, detail, actions);
  return card;
}

function renderIssueProgress(total: number, pending: number): void {
  const progress = element('issue-progress');
  progress.hidden = total === 0;
  const completed = total - pending;
  progress.dataset.complete = String(total > 0 && pending === 0);
  progress.textContent = total === 0 ? '' : completed ? messages[lang].optimized(completed, total) : messages[lang].pending(pending);
}

function renderDiagnosis(): void {
  const issues = scan?.issues ?? [];
  const remaining = new Set(remainingIssues().map(issue => issue.issueKey));
  const badge = element('issue-badge');
  badge.hidden = !scan;
  if (badge.hidden) badge.replaceChildren();
  else badge.replaceChildren(remaining.size ? String(remaining.size) : iconpark('check-one'));
  badge.dataset.tone = remaining.size ? 'issue' : 'safe';
  badge.setAttribute('aria-label', remaining.size ? messages[lang].badgeCount(remaining.size) : messages[lang].badgeSafe);
  renderIssueProgress(issues.length, remaining.size);
  element('scan-state').hidden = issues.length > 0;
  element('safe-empty').hidden = !scan || issues.length > 0;
  const scanMessage = element('scan-message');
  scanMessage.hidden = !!scan;
  scanMessage.textContent = scanError ? messages[lang].scanError(textFor(scanError, lang))
    : sources[pageIndex] ? messages[lang].scanning : messages[lang].selectToScan;
  issueList.hidden = issues.length === 0;
  const scroll = issueList.scrollTop;
  issueList.replaceChildren(...issues.map(issue => issueCard(issue, !remaining.has(issue.issueKey))));
  issueList.scrollTop = scroll;
  renderActions();
  renderInsight();
}

function showResult(result: Result, ignored: number): void {
  const skipped = result.skippedSources + ignored;
  const status = bilingual((copy, language) => [
    copy.generated(result.completed), skipped ? copy.skipped(skipped) : '',
    result.notes[0] ? textFor(result.notes[0], language) : '',
  ].filter(Boolean).join(' · '));
  setStatus('raster', status, skipped ? 'warning' : 'success');
}

function startRun(): void {
  const { eligible } = comparisonAction(sources);
  if (activeRun || activeOptimize || !eligible.length) return;
  const job: Job = {
    mode: 'raster', sourceIds: eligible.map(source => source.id), options: { ...options },
    includeHeatmap: element<HTMLInputElement>('include-heatmap').checked,
    overwriteExisting: element<HTMLInputElement>('overwrite-raster').checked,
  };
  activeRun = { id: nextId(), skipped: skippedSelection + sources.length - eligible.length };
  setStatus('raster', bilingual(copy => copy.preparing));
  renderDiagnosis();
  send({ type: 'run', requestId: activeRun.id, job });
}

function startOptimize(issues: readonly ColorIssue[]): void {
  const source = sources[pageIndex];
  if (activeOptimize || activeRun || !source || !issues.length || scan?.sourceId !== source.id) return;
  activeOptimize = {
    type: 'optimize-colors', requestId: nextId(), sourceId: source.id, useCopy: useCopy.checked,
    quantization: options.quantization, replacements: issues.map(replacementForIssue),
  };
  setStatus('optimize', bilingual(copy => copy.replacing));
  renderDiagnosis();
  send(activeOptimize);
}

function receiveOptimize(message: Extract<ToPanel, { type: 'optimize-done' }>): void {
  const request = activeOptimize;
  if (message.requestId !== request?.requestId || message.sourceId !== request.sourceId || message.useCopy !== request.useCopy) return;
  activeOptimize = null;
  const skipped = message.skippedNodes + message.partialNodes;
  if (message.useCopy) {
    const applied = new Set(message.appliedHexes);
    const completed = optimizedBySource.get(request.sourceId) ?? new Map<string, AppliedColor>();
    for (const { key, toHex, toOpacity } of request.replacements) {
      if (applied.has(key)) completed.set(key, { toHex, toOpacity });
    }
    optimizedBySource.set(request.sourceId, completed);
  }
  if (sources[pageIndex]?.id === message.sourceId) {
    if (!message.useCopy) reloadCurrent();
    const status = bilingual((copy, language) => {
      const label = message.replacedPaints > 0 ? copy.fixedLayers(message.affectedNodes)
        : message.appliedHexes?.length ? copy.alreadySafe : copy.nothingToFix;
      const reason = message.failure ? textFor(message.failure, language) : '';
      return [label, skipped ? copy.restrictedLayers(skipped) : '', reason ? copy.replacementFailure(reason) : '']
        .filter(Boolean).join(' · ');
    });
    setStatus('optimize', status, skipped || message.failure || (!message.replacedPaints && !message.appliedHexes?.length) ? 'warning' : 'success');
  }
  renderDiagnosis();
}

function updateSelection(selection: Source[]): void {
  const previous = sources[pageIndex];
  const oldSources = sources;
  skippedSelection = selection.filter(source => source.isGeneratedPreview).length;
  sources = selection.filter(source => !source.isGeneratedPreview);
  pageIndex = Math.max(0, sources.findIndex(source => source.id === previous?.id));
  const source = sources[pageIndex];
  if (!source || source.id !== previous?.id || source.width !== previous.width || source.height !== previous.height) {
    issueList.scrollTop = 0;
    clearStatuses();
    reloadCurrent();
  } else if (sources.length !== oldSources.length || sources.some((item, index) => item.id !== oldSources[index].id)) {
    requestScan();
  }
  renderSelection();
  renderActions();
}

async function copyColor(hex: string, sourceId: string | undefined): Promise<void> {
  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(hex);
      copied = true;
    } catch {
      // Embedded iframes can deny clipboard permission.
    }
  }
  if (!copied) {
    const field = document.createElement('textarea');
    const previous = document.activeElement as HTMLElement | null;
    field.value = hex;
    field.readOnly = true;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    field.select();
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    } finally {
      field.remove();
      previous?.focus({ preventScroll: true });
    }
  }
  if (sources[pageIndex]?.id === sourceId) {
    setStatus('optimize', bilingual(copy => copied ? copy.copied(hex) : copy.clipboardError(hex)), copied ? 'success' : 'warning');
  }
}

issueList.addEventListener('click', event => {
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-action]') : null;
  const source = sources[pageIndex];
  const issue = scan?.issues.find(issue => issue.issueKey === button?.dataset.issueKey);
  if (!button || !source || !issue || button.disabled) return;
  switch (button.dataset.action) {
    case 'copy': void copyColor(formatColorOpacity(issue.safeHex, issue.safeOpacity), source.id); break;
    case 'locate':
      activeLocate = { id: nextId(), sourceId: source.id };
      send({ type: 'locate-nodes', requestId: activeLocate.id, sourceId: source.id, nodeIds: issue.nodeIds });
      break;
    case 'replace': startOptimize([issue]); break;
  }
});

window.addEventListener('message', (event: MessageEvent<{ pluginMessage?: ToPanel }>) => {
  const message = event.data?.pluginMessage;
  if (!message) return;
  switch (message.type) {
    case 'selection': updateSelection(message.sources); break;
    case 'preview-source': void receivePreview(message); break;
    case 'preview-error':
      if (latest.accepts(message.requestId)) {
        previewFailed = true;
        setStageText(bilingual((copy, language) => copy.exportError(textFor(message.message, language))));
        renderInsight();
      }
      break;
    case 'pixels-request':
      pixels = pixels.then(() => convertRequest(message));
      break;
    case 'progress':
      if (message.requestId === activeRun?.id) {
        activeRun.progress = message;
        renderActions();
        setStatus('raster', bilingual((copy, language) =>
          copy.generateProgress(message.current, message.total) + ' · ' + textFor(message.nodeName, language)));
      }
      break;
    case 'run-done':
    case 'run-error': {
      if (message.requestId !== activeRun?.id) break;
      const ignored = activeRun.skipped;
      activeRun = null;
      renderDiagnosis();
      if (message.type === 'run-done') showResult(message.result, ignored);
      else setStatus('raster', message.message, 'error');
      break;
    }
    case 'scan-result':
      if (latestScan.accepts(message.requestId, message.sourceId)) {
        scan = message;
        scanError = null;
        renderDiagnosis();
      }
      break;
    case 'scan-error':
      if (latestScan.accepts(message.requestId)) {
        scanError = message.message;
        renderDiagnosis();
      }
      break;
    case 'locate-done':
      if (message.requestId === activeLocate?.id && sources[pageIndex]?.id === activeLocate.sourceId) {
        activeLocate = null;
        setStatus('optimize', bilingual(copy => message.count ? copy.located(message.count) : copy.nothingLocated),
          message.count ? 'success' : 'warning');
      }
      break;
    case 'optimize-done': receiveOptimize(message); break;
    case 'optimize-error':
      if (message.requestId === activeOptimize?.requestId) {
        const wasCurrent = sources[pageIndex]?.id === activeOptimize.sourceId;
        activeOptimize = null;
        renderDiagnosis();
        if (wasCurrent) setStatus('optimize', message.message, 'error');
      }
      break;
  }
});

const selectTab = segments<Tab>('modes', value => {
  setSettings(false);
  tab = value;
  const raster = value === 'raster';
  element('raster').hidden = element('raster-footer').hidden = !raster;
  element('optimize').hidden = element('optimize-footer').hidden = raster;
  clearStatuses();
  renderSelection();
  if (raster) renderGeometry();
});
const selectView = segments<View>('views', value => {
  view = value;
  renderView();
  renderGeometry();
});
const selectDither = segments<DitherMode>('dither', value => {
  options.dither = value;
  renderSettings();
  recomputeNextFrame();
});
segments<QuantizationMode>('quantization', value => {
  options.quantization = value;
  renderSettings();
  requestScan();
  recomputeNextFrame();
});
segments<string>('backgrounds', value => { stage.dataset.background = value; });
settingsToggle.addEventListener('click', () => setSettings(!settingsExpanded));
element('settings-done').addEventListener('click', () => setSettings(false, true));
document.addEventListener('click', event => {
  const target = event.target;
  if (settingsExpanded && target instanceof Node && !settingsPopover.contains(target) && !settingsToggle.contains(target)) {
    setSettings(false);
  }
}, true);
document.addEventListener('keydown', event => {
  if (settingsExpanded && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    setSettings(false, true);
  }
});
element('go-optimize').addEventListener('click', () => selectTab('optimize'));
element('try-dither').addEventListener('click', () => {
  selectTab(ditherShortcut.tab);
  setSettings(ditherShortcut.settingsExpanded);
  selectDither(ditherShortcut.dither);
  selectView(ditherShortcut.view);
});

const legendLabels = ['safe', 'mild', 'noticeable', 'high'] as const;
for (const [index, band] of heatmapBands.entries()) {
  const entry = document.createElement('span');
  const label = document.createElement('span');
  label.dataset.i18n = legendLabels[index];
  entry.append(swatch(band.alpha ? 'rgb(' + band.color.join(',') + ')' : '#686f7b'), label);
  legend.append(entry);
}

element('previous').addEventListener('click', () => changePage(pageIndex - 1));
element('next').addEventListener('click', () => changePage(pageIndex + 1));
refresh.addEventListener('click', () => {
  const source = sources[pageIndex];
  if (source) optimizedBySource.delete(source.id);
  clearStatuses();
  reloadCurrent();
});
useCopy.addEventListener('change', renderDiagnosis);
optimizeAll.addEventListener('click', () => startOptimize(remainingIssues()));
runButton.addEventListener('click', startRun);
function selectZoom(next: Zoom): void {
  if (next === zoom || (next === 'fill-short' && !axis)) return;
  if (cached && rendered) {
    const { viewport, geometry } = rendered;
    const insets = view === 'heatmap' ? heatmapFitInsets : undefined;
    const nextGeometry = previewGeometry(viewport, cached.image, next, pan, insets);
    pan = panForZoom(geometry, nextGeometry);
  }
  zoom = next;
  wheelZoomDelta = 0;
  renderZoom();
  renderGeometry();
}
for (const button of zoomButtons) {
  button.addEventListener('click', () => {
    const value = button.dataset.value;
    selectZoom(value === 'fit' || value === 'fill-short' ? value : Number(value) as Zoom);
  });
}
new ResizeObserver(renderGeometry).observe(stage);

stage.addEventListener('wheel', event => {
  if (!cached) return;
  event.preventDefault();
  const step = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? stage.clientHeight : 1;
  const deltaY = event.deltaY * step;
  if (event.ctrlKey || event.metaKey) {
    if (event.timeStamp - wheelZoomTime > 180) wheelZoomDelta = 0;
    wheelZoomTime = event.timeStamp;
    wheelZoomDelta += deltaY;
    if (Math.abs(wheelZoomDelta) >= 40) {
      const levels: readonly Zoom[] = axis ? ['fit', 'fill-short', 1, 2, 4] : ['fit', 1, 2, 4];
      const next = levels[levels.indexOf(zoom) - Math.sign(wheelZoomDelta)];
      wheelZoomDelta = 0;
      if (next !== undefined) selectZoom(next);
    }
    return;
  }
  wheelZoomDelta = 0;
  if (stage.dataset.pannable !== 'true') return;
  if (event.shiftKey && event.deltaX === 0) pan.x -= deltaY;
  else {
    pan.x -= event.deltaX * step;
    pan.y -= deltaY;
  }
  renderGeometry();
}, { passive: false });

function panFromMinimap(event: PointerEvent): void {
  if (!rendered) return;
  const bounds = minimapFrame.getBoundingClientRect();
  const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  pan = panFromMinimapPoint(point, rendered.viewport, rendered.geometry, bounds);
  renderGeometry();
}

minimap.addEventListener('pointerdown', event => {
  event.stopPropagation();
  if (event.button !== 0 || minimapPointer !== null) return;
  minimapPointer = event.pointerId;
  minimap.dataset.dragging = 'true';
  minimap.setPointerCapture(event.pointerId);
  panFromMinimap(event);
});
minimap.addEventListener('pointermove', event => {
  event.stopPropagation();
  if (event.pointerId === minimapPointer) panFromMinimap(event);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  minimap.addEventListener(type, event => {
    event.stopPropagation();
    if (event.pointerId !== minimapPointer) return;
    minimapPointer = null;
    minimap.dataset.dragging = 'false';
  });
}

function hold(value: boolean): void {
  originalHeld = value && !!cached;
  renderView();
}
holdButton.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  holdButton.setPointerCapture(event.pointerId);
  hold(true);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
  holdButton.addEventListener(type, () => hold(false));
}
holdButton.addEventListener('keydown', event => {
  if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); hold(true); }
});
holdButton.addEventListener('keyup', event => {
  if (event.key === ' ' || event.key === 'Enter') hold(false);
});
window.addEventListener('blur', () => hold(false));

function splitFromPointer(x: number): void {
  const bounds = picture.getBoundingClientRect();
  if (bounds.width > 0) setSplit(splitAt(x, bounds.left, bounds.width));
}
stage.addEventListener('pointerdown', event => {
  if (!cached || event.button !== 0 || drag) return;
  const target = event.target;
  const splitDrag = view === 'compare' && !originalHeld
    && ((target instanceof Node && divider.contains(target)) || stage.dataset.pannable !== 'true');
  if (!splitDrag && stage.dataset.pannable !== 'true') return;
  drag = { id: event.pointerId, mode: splitDrag ? 'split' : 'pan', x: event.clientX, y: event.clientY };
  stage.setPointerCapture(event.pointerId);
  if (splitDrag) splitFromPointer(event.clientX);
  else stage.dataset.panning = 'true';
});
stage.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.id) return;
  if (drag.mode === 'split') splitFromPointer(event.clientX);
  else {
    pan.x += event.clientX - drag.x;
    pan.y += event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    renderGeometry();
  }
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  stage.addEventListener(type, event => {
    if (event.pointerId !== drag?.id) return;
    drag = null;
    stage.dataset.panning = 'false';
  });
}
divider.addEventListener('keydown', event => {
  const steps: Record<string, number> = { ArrowLeft: split - 2, ArrowRight: split + 2, Home: 0, End: 100 };
  if (!(event.key in steps)) return;
  event.preventDefault();
  setSplit(Math.min(100, Math.max(0, steps[event.key])));
});

function renderTheme(): void {
  root.dataset.theme = theme;
  const dark = theme === 'dark';
  const label = dark ? messages[lang].lightMode : messages[lang].darkMode;
  const button = element('theme-toggle');
  button.title = label;
  button.setAttribute('aria-label', label);
  element('theme-symbol').setAttribute('href', dark ? '#ip-sun-one' : '#ip-moon');
}

function renderLanguage(): void {
  root.dataset.lang = lang;
  root.lang = lang === 'zh' ? 'zh-CN' : 'en';
  const copy = messages[lang];
  for (const node of Array.from(document.querySelectorAll<HTMLElement>('[data-i18n], [data-i18n-label], [data-i18n-title]'))) {
    const { i18n, i18nLabel, i18nTitle } = node.dataset;
    if (i18n) node.textContent = copy[i18n as StaticKey];
    if (i18nLabel) node.setAttribute('aria-label', copy[i18nLabel as StaticKey]);
    if (i18nTitle) node.title = copy[i18nTitle as StaticKey];
  }
  const label = element('lang-label');
  label.textContent = copy.switchLanguage;
  label.lang = lang === 'zh' ? 'en' : 'zh-CN';
  const button = element('lang-toggle');
  button.title = copy.switchLanguageLabel;
  button.setAttribute('aria-label', copy.switchLanguageLabel);
  renderTheme();
  renderSettings();
  renderZoom();
  renderStatus('raster');
  renderStatus('optimize');
  renderSelection();
  renderDiagnosis();
  stageMessage.textContent = textFor(stageText, lang);
  renderGeometry();
}

element('lang-toggle').addEventListener('click', () => {
  lang = lang === 'zh' ? 'en' : 'zh';
  renderLanguage();
  send({ type: 'save-lang', lang });
});
element('theme-toggle').addEventListener('click', () => {
  theme = theme === 'light' ? 'dark' : 'light';
  renderTheme();
  send({ type: 'save-theme', theme });
});

reloadCurrent();
renderLanguage();
root.dataset.uiReady = '';
send({ type: 'ready', lang });
