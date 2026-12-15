const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const {
  comparisonAction, ditherShortcut, dividerHandleY, heatmapFitInsets, initialPanForSource, LatestPreview, minimapSize,
  minimapViewportRect, panForZoom, panFromMinimapPoint, previewConclusion, previewGeometry, remainingColorIssues,
  replacementForIssue, runAction, splitAt, stripAxis, visibleLayers,
} = require('../.test-build/preview.cjs');
const { decodePngRgba, encodePngRgba } = require('../.test-build/png.cjs');
const { PixelRequests, isToSandbox } = require('../.test-build/protocol.cjs');
const { formatColorOpacity, messages } = require('../.test-build/i18n.cjs');

test('QA-03/04 · manifest、可执行离线 bundle 和唯一 RGB565 算法来源', () => {
  const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
  assert.deepEqual(manifest.networkAccess.allowedDomains, ['none']);
  assert.equal(manifest.documentAccess, 'dynamic-page');
  assert.deepEqual(manifest.editorType, ['figma']);
  const code = readFileSync(manifest.main, 'utf8');
  const ui = readFileSync(manifest.ui, 'utf8');
  const template = readFileSync('src/ui.template.html', 'utf8');
  assert.match(code, /__html__\.replace/);
  assert.match(code, /figma\.showUI\(html, \{ width: 420, height: 652, themeColors: false \}\)/);
  assert.ok(/<script>\s*(?:"use strict";\s*)?\(\(\) =>/.test(ui));
  assert.ok(!/<(?:link|script)\b[^>]+(?:href|src)=|@import|fetch\(/i.test(ui));
  assert.doesNotMatch(template, /<script\b|function\s+quantizeChannel/);
  for (const source of ['src/code.ts', 'src/ui.ts']) assert.match(readFileSync(source, 'utf8'), /from '\.\/rgb565'/);
  assert.match(template, /image-rendering:\s*pixelated/);
  assert.match(template, /#picture\.comparing #original\s*\{ clip-path:/);
  assert.match(ui, /html,\s*body\s*\{[^}]*overflow:\s*hidden/);
});

test('FG-01 · 连续换页与刷新拒绝迟到的导出及解码结果', () => {
  const latest = new LatestPreview();
  latest.expect('old', 'first');
  latest.expect('next', 'second');
  assert.equal(latest.accepts('old', 'first'), false);
  assert.equal(latest.accepts('next', 'first'), false);
  assert.equal(latest.accepts('next', 'second'), true);
  latest.expect('refresh', 'second');
  assert.equal(latest.accepts('next', 'second'), false);
  latest.clear();
  assert.equal(latest.accepts('refresh'), false);
});

test('FG-01 · 同时请求的图片按 ID 关联，错误与晚到回复相互隔离', async () => {
  const messages = [];
  const requests = new PixelRequests(message => messages.push(message));
  const options = { quantization: 'round', dither: 'none' };
  const first = requests.convert(Uint8Array.of(11), options, false);
  const second = requests.convert(Uint8Array.of(22), options, true);
  const third = requests.convert(Uint8Array.of(33), options, false);
  const failed = assert.rejects(third, /无法解码/);
  const [a, b, c] = messages.map(message => message.requestId);
  assert.equal(new Set([a, b, c]).size, 3);
  for (const reply of [
    { type: 'pixels-done', requestId: b, converted: Uint8Array.of(2), heatmap: Uint8Array.of(20), width: 107, height: 108 },
    { type: 'pixels-error', requestId: c, message: '无法解码' },
    { type: 'pixels-done', requestId: a, converted: Uint8Array.of(1), width: 1, height: 1 },
    { type: 'pixels-error', requestId: a, message: '过期的回复' },
  ]) {
    assert.ok(isToSandbox(reply));
    requests.receive(reply);
  }
  assert.deepEqual((await first).converted, Uint8Array.of(1));
  const heatmapReply = await second;
  assert.deepEqual(heatmapReply.heatmap, Uint8Array.of(20));
  assert.deepEqual([heatmapReply.width, heatmapReply.height], [107, 108]);
  await failed;
  assert.equal(isToSandbox({ type: 'pixels-done', requestId: a, converted: 'not-bytes', width: 1, height: 1 }), false);
  assert.equal(isToSandbox({ type: 'run', requestId: a, job: { mode: 'raster', sourceIds: [42] } }), false);
});

test('P1-4 · 像素回复必须同时包含两个正整数尺寸', () => {
  const reply = { type: 'pixels-done', requestId: 'decoded', converted: Uint8Array.of(1), width: 107, height: 108 };
  assert.equal(isToSandbox(reply), true);
  for (const field of ['width', 'height']) {
    for (const value of [undefined, null, 0, -1, 4.5, '107', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(isToSandbox({ ...reply, [field]: value }), false, field + ': ' + String(value));
    }
  }
});

test('FG-06 · 卷帘百分比、按住切换、放大显示与平移限位', () => {
  assert.equal(splitAt(88, 20, 200), 34);
  assert.equal(splitAt(-40, 20, 200), 0);
  assert.equal(splitAt(260, 20, 200), 100);
  assert.deepEqual(visibleLayers('compare', false), { original: true, converted: true, heatmap: false, divider: true });
  assert.deepEqual(visibleLayers('heatmap', true), { original: true, converted: false, heatmap: false, divider: false });
  assert.deepEqual(visibleLayers('heatmap', false), { original: false, converted: false, heatmap: true, divider: false });
  const viewport = { width: 300, height: 180 }, source = { width: 200, height: 100 }, pan = { x: 500, y: -70 };
  const center = { offsetX: 0, offsetY: 0 };
  assert.deepEqual(previewGeometry(viewport, source, 'fit', pan), { width: 200, height: 100, x: 0, y: 0, ...center, pixelated: false });
  const watch = { width: 466, height: 466 };
  for (const available of [{ width: 366, height: 282 }, { width: 282, height: 366 }]) {
    const { width, height, ...placement } = previewGeometry(available, watch, 'fit', pan);
    assert.ok(Math.abs(width - 250) < 1e-9 && Math.abs(height - 250) < 1e-9);
    assert.deepEqual(placement, { x: 0, y: 0, ...center, pixelated: false });
  }
  assert.deepEqual(previewGeometry(viewport, source, 2, pan), { width: 400, height: 200, x: 50, y: -10, ...center, pixelated: true });
  assert.deepEqual(previewGeometry(viewport, source, 4, pan), { width: 800, height: 400, x: 250, y: -70, ...center, pixelated: true });
});

test('V2.4 热力图 · 390×537 表盘在适应缩放时避开图例，固定倍率保持原尺寸与居中偏移', () => {
  const viewport = { width: 374, height: 301.5 };
  const watch = { width: 390, height: 537 };
  const pan = { x: 100, y: -100 };
  const normal = previewGeometry(viewport, watch, 'fit', pan);
  assert.deepEqual(heatmapFitInsets, { top: 14, right: 16, bottom: 42, left: 16 });
  const heatmap = previewGeometry(viewport, watch, 'fit', pan, heatmapFitInsets);
  const top = (viewport.height - heatmap.height) / 2 + heatmap.offsetY + heatmap.y;
  const bottom = top + heatmap.height;
  const legendTop = viewport.height - 8 - 24;
  assert.equal(heatmap.x, 0);
  assert.equal(heatmap.y, 0);
  assert.equal(heatmap.offsetX, 0);
  assert.equal(heatmap.offsetY, -14);
  assert.ok(Math.abs(top - 14) < 1e-9);
  assert.ok(Math.abs(viewport.height - bottom - 42) < 1e-9);
  assert.ok((viewport.height + normal.height) / 2 > legendTop && bottom < legendTop);
  assert.ok(Math.abs(heatmap.width / heatmap.height - watch.width / watch.height) < 1e-9);

  const asymmetric = previewGeometry(viewport, { width: 537, height: 390 }, 'fit', pan, { left: 28, right: 12 });
  assert.equal(asymmetric.offsetX, 8);
  assert.equal(asymmetric.offsetY, 0);
  assert.ok(Math.abs(asymmetric.width - (viewport.width - 28 - 12)) < 1e-9);
  const tiny = previewGeometry({ width: 20, height: 12 }, { width: 100, height: 100 }, 'fit', pan);
  assert.equal(tiny.width, 1);
  assert.equal(tiny.height, 1);
  for (const zoom of [1, 2, 4]) {
    const fixed = previewGeometry(viewport, watch, zoom, { x: 0, y: 0 }, heatmapFitInsets);
    assert.deepEqual(fixed, previewGeometry(viewport, watch, zoom, { x: 0, y: 0 }));
  }
});

test('V2.5 长宽页 · 适宽或适高首屏对齐，普通表盘继续居中适应', () => {
  const viewport = { width: 374, height: 300 };
  const origin = { x: 0, y: 0 };
  const tall = { width: 390, height: 3193 };
  const wide = { width: tall.height, height: tall.width };
  assert.equal(stripAxis({ width: 100, height: 220 }), 'tall');
  assert.equal(stripAxis({ width: 220, height: 100 }), 'wide');
  assert.equal(stripAxis({ width: 100, height: 219 }), null);
  assert.equal(stripAxis(tall), 'tall');
  assert.equal(stripAxis(wide), 'wide');

  const tallFirst = initialPanForSource(viewport, tall, 'fill-short');
  const tallFit = previewGeometry(viewport, tall, 'fill-short', tallFirst);
  assert.ok(Math.abs(tallFit.width - (viewport.width - 32)) < 1e-9);
  assert.equal(tallFit.y, (tallFit.height - viewport.height) / 2);
  assert.equal(tallFit.x, 0);
  assert.equal(tallFit.pixelated, false);

  const wideFirst = initialPanForSource(viewport, wide, 'fill-short');
  const wideFit = previewGeometry(viewport, wide, 'fill-short', wideFirst);
  assert.ok(Math.abs(wideFit.height - (viewport.height - 32)) < 1e-9);
  assert.equal(wideFit.x, (wideFit.width - viewport.width) / 2);
  assert.equal(wideFit.y, 0);
  const wideHeatmap = previewGeometry(viewport, wide, 'fill-short', wideFirst, heatmapFitInsets);
  assert.equal(wideHeatmap.offsetY, -14);
  assert.equal((viewport.height - wideHeatmap.height) / 2 - wideHeatmap.offsetY, 42);

  for (const [source, width] of [[{ width: 466, height: 466 }, 268], [{ width: 390, height: 537 }, 390 * 268 / 537]]) {
    assert.equal(stripAxis(source), null);
    assert.deepEqual(initialPanForSource(viewport, source, 'fit'), origin);
    const geometry = previewGeometry(viewport, source, 'fit', origin);
    assert.ok(Math.abs(geometry.width - width) < 1e-9);
    assert.equal(geometry.height, 268);
    assert.equal(geometry.offsetY, 0);
  }
  const narrow = { width: 100, height: 500 };
  assert.equal(previewGeometry(viewport, narrow, 'fill-short', origin).width, 100);
});

test('V2.5 缩放与偏色分布 · 归一化视野中心不变且末屏留足 42 px', () => {
  const viewport = { width: 374, height: 300 };
  const source = { width: 390, height: 3193 };
  const top = initialPanForSource(viewport, source, 'fill-short', heatmapFitInsets);
  const view = pan => previewGeometry(viewport, source, 'fill-short', pan, heatmapFitInsets);
  for (const y of [top.y, -200, -10_000]) {
    const before = view({ x: 0, y });
    const doubled = previewGeometry(viewport, source, 2, before, heatmapFitInsets);
    const nextPan = panForZoom(before, doubled);
    const after = previewGeometry(viewport, source, 2, nextPan, heatmapFitInsets);
    assert.ok(Math.abs((before.y + before.offsetY) / before.height - (after.y + after.offsetY) / after.height) < 1e-9);
    assert.equal(after.pixelated, true);
  }
  const end = view({ x: 0, y: -10_000 });
  const endBottom = (viewport.height + end.height) / 2 + end.y + end.offsetY;
  assert.equal(viewport.height - endBottom, 42);
  const regular = previewGeometry(viewport, source, 'fill-short', { x: 0, y: -10_000 });
  assert.equal((viewport.height + regular.height) / 2 + regular.y + regular.offsetY, viewport.height);
});

test('V2.5 鸟瞰图 · 点击首、中、尾与宽页左右边缘，视口框大小与位置受限', () => {
  const viewport = { width: 374, height: 300 };
  const source = { width: 390, height: 3193 };
  const center = { x: 0, y: 0 };
  const thumb = minimapSize(source);
  assert.equal(thumb.height, 116);
  assert.ok(Math.abs(thumb.width - 390 * 116 / 3193) < 1e-9);
  assert.deepEqual(minimapSize({ width: 466, height: 466 }), { width: 76, height: 76 });
  const geometry = previewGeometry(viewport, source, 'fill-short', center, heatmapFitInsets);
  const edge = (geometry.height - viewport.height) / 2;
  for (const [click, expectedY] of [[0, edge], [0.5, 0], [1, -edge - 42]]) {
    const pan = panFromMinimapPoint({ x: thumb.width / 2, y: thumb.height * click }, viewport, geometry, thumb);
    const moved = previewGeometry(viewport, source, 'fill-short', pan, heatmapFitInsets);
    assert.equal(moved.y, expectedY);
    const rect = minimapViewportRect(viewport, moved, thumb);
    assert.equal(rect.left, 0);
    assert.equal(rect.width, thumb.width);
    assert.ok(rect.height >= 12 && rect.top >= 0 && rect.top + rect.height <= thumb.height + 1e-9);
    if (click === 0) assert.equal(rect.top, 0);
    else if (click === 0.5) assert.ok(Math.abs(rect.top + rect.height / 2 - thumb.height / 2) < 1e-9);
    else assert.ok(rect.top >= 100);
  }
  const wide = { width: 3193, height: 390 };
  const rail = minimapSize(wide);
  const wideGeometry = previewGeometry(viewport, wide, 'fill-short', center, heatmapFitInsets);
  for (const click of [0, 1]) {
    const pan = panFromMinimapPoint({ x: click * rail.width, y: rail.height / 2 }, viewport, wideGeometry, rail);
    const moved = previewGeometry(viewport, wide, 'fill-short', pan, heatmapFitInsets);
    const rect = minimapViewportRect(viewport, moved, rail);
    assert.equal(rect.height, rail.height);
    assert.ok(Math.abs(rect.width - viewport.width / moved.width * rail.width) < 1e-9);
    assert.equal(rect.left, click * (rail.width - rect.width));
  }
  const magnified = previewGeometry(viewport, source, 4, center);
  assert.equal(minimapViewportRect(viewport, magnified, thumb).height, 12);
  const thin = minimapSize({ width: 1, height: 4096 });
  assert.equal(minimapViewportRect(viewport, geometry, thin).width, thin.width);
});

test('V2.5 滑块手柄 · 长页首、中、尾均处于实际预览窗口中线', () => {
  const viewport = { width: 374, height: 300 };
  const source = { width: 390, height: 3193 };
  for (const y of [10_000, 0, -10_000]) {
    const geometry = previewGeometry(viewport, source, 'fill-short', { x: 0, y });
    const pictureTop = (viewport.height - geometry.height) / 2 + geometry.y + geometry.offsetY;
    assert.equal(pictureTop + dividerHandleY(viewport.height, geometry), viewport.height / 2);
  }
  assert.equal(dividerHandleY(300, { height: 16, y: 0, offsetY: 0 }), 8);
  assert.equal(dividerHandleY(300, { height: 100, y: 90, offsetY: 0 }), 18);
});

test('ALG-05/FG-04 · PNG 编解码精确保留低 Alpha 像素的 RGB565 值', () => {
  const data = Uint8ClampedArray.of(132, 130, 90, 1, 16, 20, 16, 127, 11, 12, 13, 0);
  const decoded = decodePngRgba(encodePngRgba(data, 3, 1), true);
  assert.deepEqual(decoded, { width: 3, height: 1, data });
  assert.equal(decodePngRgba(Uint8Array.of(255, 216, 255), false), null);
});

test('P0-2 · 截断 PNG 或异常 pHYs 元数据交回浏览器解码', async () => {
  const { hasPngSignature, decode } = await import('fast-png');
  const truncated = encodePngRgba(Uint8ClampedArray.of(23, 23, 23, 255), 1, 1).slice(0, 15);
  // A 2×1 PNG with intact pixel data and a ten-byte pHYs chunk. Chromium ignores the malformed ancillary chunk.
  const badMetadata = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACnBIWXMAAAAAAAAAAAAAGkjcKwAAABFJREFUeF5jEBcX//+fgeE/AAviA0MHa0IeAAAAAElFTkSuQmCC',
    'base64',
  );
  for (const fixture of [truncated, badMetadata]) {
    assert.equal(hasPngSignature(fixture), true);
    assert.throws(() => decode(fixture));
    assert.equal(decodePngRgba(fixture, false), null);
    assert.equal(decodePngRgba(fixture, true), null);
  }
});

test('P1-5 · 主按钮区分单页和批量，光栅计数只包含可生成的画板', () => {
  const sample = { name: '圆屏', width: 466, height: 466, isGeneratedPreview: false, isOversized: false };
  const first = { ...sample, id: 'first' };
  const second = { ...sample, id: 'second' };
  const huge = { ...sample, id: 'huge', width: 4097, isOversized: true };
  const generated = { ...sample, id: 'generated', isGeneratedPreview: true };
  const selection = [first, huge, second, generated];
  assert.deepEqual(runAction(selection, 'raster', false), { eligible: [first, second], label: '批量生成 565 预览 (2)' });
  assert.deepEqual(runAction([huge, first], 'raster', false), { eligible: [first], label: '生成 565 预览' });
  assert.deepEqual(runAction([huge, generated], 'raster', false).eligible, []);
  assert.deepEqual(runAction(selection, 'layers', false), { eligible: [first, huge, second], label: '批量复制并转换 (3)' });
  assert.equal(runAction(selection, 'layers', true).label, '批量转换原图层 (3)');
  assert.equal(runAction([first], 'layers', false).label, '复制并转换图层');
  assert.equal(runAction([first], 'layers', true).label, '转换原图层');
});

test('V2 协议 · 自动扫描、定位和精准替换只接受完整的强类型负载', () => {
  const ids = { requestId: 'req:12', sourceId: '1:20' };
  const scan = { ...ids, type: 'scan-request', quantization: 'round' };
  const locate = { ...ids, type: 'locate-nodes', nodeIds: ['1:21', '1:22', '1:21'] };
  const replace = {
    ...ids, type: 'optimize-colors', quantization: 'truncate', useCopy: true,
    replacements: [
      { key: '#5F5F5F', fromHex: '#5f5f5f', toHex: '#5A595A' },
      { key: '#1F1F1F', fromHex: '#1F1F1F', toHex: '#212021' },
    ],
  };
  for (const valid of [scan, locate, replace, { ...replace, useCopy: false }, { ...locate, nodeIds: [] }]) {
    assert.equal(isToSandbox(valid), true);
  }
  for (const message of [scan, locate, replace]) {
    for (const invalid of [undefined, null, 12, '', '   ']) {
      assert.equal(isToSandbox({ ...message, sourceId: invalid }), false);
      assert.equal(isToSandbox({ ...message, requestId: invalid }), false);
    }
  }
  for (const invalid of [undefined, 'dither', 'ROUND', true]) {
    assert.equal(isToSandbox({ ...scan, quantization: invalid }), false);
    assert.equal(isToSandbox({ ...replace, quantization: invalid }), false);
  }
  for (const invalid of ['1:21', [1], [null], [' '], [{ id: '1:21' }]]) {
    assert.equal(isToSandbox({ ...locate, nodeIds: invalid }), false);
  }
  for (const invalid of ['true', 0, null, undefined]) {
    assert.equal(isToSandbox({ ...replace, useCopy: invalid }), false);
  }
  for (const replacements of [
    [],
    null,
    [null],
    [{ key: '#5F5F5F', fromHex: '#fff', toHex: '#5A595A' }],
    [{ key: '#5F5F5F', fromHex: '#5F5F5F', toHex: '5A595A' }],
    [{ key: '#5F5F5F', fromHex: '#5F5F5F', toHex: '#5A5A5G' }],
    [{ key: '#5F5F5F', fromHex: '#5F5F5F', toHex: ' #5A595A ' }],
    [{ key: '#5F5F5F', fromHex: '#5F5F5F', toHex: '#5A595AFF' }],
    [{ key: '#5F5F5F', fromHex: 0x5f5f5f, toHex: '#5A595A' }],
  ]) {
    assert.equal(isToSandbox({ ...replace, replacements }), false);
  }
});

test('V2 视图 · 主按钮只统计可生成画板并使用新的对比图文案', () => {
  const source = { name: '亮屏', width: 466, height: 466, isGeneratedPreview: false, isOversized: false };
  const first = { ...source, id: 'first' };
  const second = { ...source, id: 'second' };
  const oversized = { ...source, id: 'oversized', width: 4097, isOversized: true };
  const generated = { ...source, id: 'copy', isGeneratedPreview: true };
  assert.deepEqual(comparisonAction([oversized, first, generated, second]),
    { eligible: [first, second], label: '批量生成真机对比图 (2)' });
  assert.deepEqual(comparisonAction([oversized, first, generated]), { eligible: [first], label: '生成真机对比图' });
  assert.deepEqual(comparisonAction([oversized, generated]), { eligible: [], label: '生成真机对比图' });
});

test('V2 视图 · 结论随诊断与光栅风险更新，试开抖动回到展开的滑块对比', () => {
  assert.deepEqual(previewConclusion([], 'low', false, 'none'),
    { tone: 'low', text: '几乎无肉眼偏色，可直接出图', optimize: false });
  assert.equal(previewConclusion(null, 'low', true, 'none').tone, 'neutral');
  assert.equal(previewConclusion([], null, false, 'none').tone, 'neutral');

  const problemColors = [{ tintTag: '偏紫' }, { tintTag: '偏紫' }, { tintTag: '偏绿' }, { tintTag: '偏蓝' }];
  const withIssues = previewConclusion(problemColors, 'low', false, 'none');
  assert.deepEqual(withIssues, { tone: 'medium', text: '发现 4 处易偏色', detail: '（偏紫 · 偏绿）', optimize: true });
  const banding = previewConclusion(problemColors, 'high', true, 'none');
  assert.equal(banding.tone, 'high');
  assert.equal(banding.optimize, true);
  assert.match(banding.text, /色带/);
  assert.match(banding.text, /4/);
  assert.doesNotMatch(previewConclusion(problemColors, 'medium', true, 'floyd-steinberg').text, /色带/);
  assert.deepEqual(ditherShortcut, { tab: 'raster', view: 'compare', dither: 'floyd-steinberg', settingsExpanded: true });
});

test('V2 视图 · 新扫描仅接受当前画板的最新请求', () => {
  const latestScan = new LatestPreview();
  latestScan.expect('truncate', 'round-face');
  latestScan.expect('round', 'round-face');
  assert.equal(latestScan.accepts('truncate', 'round-face'), false);
  assert.equal(latestScan.accepts('round', 'square-face'), false);
  assert.equal(latestScan.accepts('round', 'round-face'), true);
  latestScan.expect('switched', 'square-face');
  assert.equal(latestScan.accepts('round', 'round-face'), false);
  assert.equal(latestScan.accepts('switched', 'square-face'), true);
  latestScan.clear();
  assert.equal(latestScan.accepts('switched'), false);
});

test('V2 视图 · 仅将当前副本已应用且推荐色一致的卡片移出待办', () => {
  const first = { issueKey: '#5F5F5F', safeHex: '#5A595A' };
  const second = { issueKey: '#1F1F1F', safeHex: '#212021' };
  const third = { issueKey: '#141414', safeHex: '#101010' };
  const issues = [first, second, third];
  const optimized = new Map([[first.issueKey, { toHex: first.safeHex }], [second.issueKey, { toHex: '#313131' }]]);
  assert.deepEqual(remainingColorIssues(issues, optimized, true), [second, third]);
  assert.deepEqual(remainingColorIssues(issues, optimized, false), issues);
  assert.deepEqual(remainingColorIssues(issues, undefined, true), issues);
  optimized.set(second.issueKey, { toHex: second.safeHex });
  optimized.set(third.issueKey, { toHex: third.safeHex });
  assert.deepEqual(remainingColorIssues(issues, optimized, true), []);
});

test('V2.3 · 卡片提交叠底上下文，按问题键和不透明度识别已应用的推荐', () => {
  const solid = { issueKey: '#F5D5C9', origHex: '#F5D5C9', safeHex: '#F5DCCD' };
  const onBlack = {
    ...solid, issueKey: '#F5D5C9@20@#000000', origOpacity: 0.2, safeOpacity: 0.2, bgHex: '#000000',
  };
  const onWhite = { ...onBlack, issueKey: '#F5D5C9@20@#FFFFFF', bgHex: '#FFFFFF' };
  assert.deepEqual(replacementForIssue(solid), { key: '#F5D5C9', fromHex: '#F5D5C9', toHex: '#F5DCCD' });
  assert.deepEqual(replacementForIssue(onBlack), {
    key: '#F5D5C9@20@#000000', fromHex: '#F5D5C9', fromOpacity: 0.2, bgHex: '#000000', toHex: '#F5DCCD', toOpacity: 0.2,
  });
  const optimized = new Map([[onBlack.issueKey, { toHex: onBlack.safeHex, toOpacity: 0.2 }]]);
  assert.deepEqual(remainingColorIssues([solid, onBlack, onWhite], optimized, true), [solid, onWhite]);
  assert.deepEqual(remainingColorIssues([{ ...onBlack, safeOpacity: 0.23 }], optimized, true),
    [{ ...onBlack, safeOpacity: 0.23 }]);
  assert.equal(formatColorOpacity('#F5D5C9'), '#F5D5C9');
  assert.equal(formatColorOpacity('#F5DCCD', 0.2), '#F5DCCD 20%');
  assert.equal(formatColorOpacity('#FAFAFA', 0.1234), '#FAFAFA 12.34%');
  assert.equal(formatColorOpacity('#312C29', 1), '#312C29 100%');
});

test('V2.3 协议 · 替换请求要求问题键并拒绝无效或越界的不透明度及底色', () => {
  const entry = { key: '#F5D5C9@20@#000000', fromHex: '#F5D5C9', fromOpacity: 0.2, bgHex: '#000000', toHex: '#F5DCCD', toOpacity: 0.2 };
  const action = { type: 'optimize-colors', requestId: 'opacity-1', sourceId: '1:20', useCopy: true, quantization: 'truncate' };
  const allowed = replacement => isToSandbox({ ...action, replacements: [replacement] });
  assert.equal(allowed(entry), true);
  assert.equal(allowed({ ...entry, toOpacity: 1 }), true);
  for (const invalid of [undefined, '', ' ', 1, null]) assert.equal(allowed({ ...entry, key: invalid }), false);
  for (const name of ['fromOpacity', 'toOpacity']) {
    for (const invalid of [NaN, Infinity, 0, -0.2, 1.1, '0.2', null]) {
      assert.equal(allowed({ ...entry, [name]: invalid }), false);
    }
  }
  assert.equal(allowed({ ...entry, bgHex: 'transparent' }), false);
});

test('V2 模板 · 双 Tab、三种预览、优先使用副本和默认收起设置', () => {
  const template = readFileSync('src/ui.template.html', 'utf8');
  for (const label of ['看差异', '去优化', '真机效果', '滑块对比', '偏色分布', '按住看原稿',
    '覆盖旧对比图', '同时生成偏色分布图', '在右侧副本上优化', '一键优化全部问题色']) {
    assert.ok(template.includes(label), label);
  }
  assert.match(template, /id="(?:use-copy)"[^>]*checked/);
  assert.match(template, /id="(?:settings-toggle)"[^>]*aria-expanded="false"/);
  assert.match(template, /id="(?:setting-controls)"[^>]*hidden/);
  const zoom = template.match(/<div[^>]*id="zoom"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
  assert.deepEqual([...zoom.matchAll(/<button[^>]*data-value="([^"]+)"[^>]*aria-pressed="([^"]+)"[^>]*>([^<]+)/g)]
    .map(([, value, pressed, label]) => [value, pressed, label]), [
    ['fit', 'true', '适应'], ['fill-short', 'false', '适宽'], ['1', 'false', '1×'], ['2', 'false', '2×'], ['4', 'false', '4×'],
  ]);
  const panel = readFileSync('src/ui.ts', 'utf8');
  assert.match(panel, /const zoomButtons = Array\.from\(element\('zoom'\)\.querySelectorAll<HTMLButtonElement>\('button\[data-value\]'\)\)/);
  assert.doesNotMatch(panel, /HTMLSelectElement/);
  assert.doesNotMatch(template, /真机光栅模拟|图层色值转换|平均 ΔE|最大 ΔE|最大偏色/);
});

test('V2.4 图标门禁 · 18 枚原版 IconPark Outline 保持离线内联', () => {
  const template = readFileSync('src/ui.template.html', 'utf8');
  const panel = readFileSync('src/ui.ts', 'utf8');
  const expectedSymbols = [
    'ip-pound', 'ip-refresh', 'ip-left', 'ip-right', 'ip-down', 'ip-preview-open',
    'ip-setting-config', 'ip-auto-width', 'ip-attention', 'ip-check-one', 'ip-check',
    'ip-aiming', 'ip-copy', 'ip-arrow-right', 'ip-effects', 'ip-international', 'ip-moon', 'ip-sun-one',
  ];
  const symbols = new Map([...template.matchAll(/<symbol id="(ip-[\w-]+)" viewBox="0 0 48 48" fill="none">([\s\S]*?)<\/symbol>/g)]
    .map(([, id, paths]) => [id, paths]));
  assert.deepEqual([...symbols.keys()], expectedSymbols);
  for (const [id, paths] of symbols) {
    assert.ok(paths.trim().length > 0 && /<(?:path|circle)\b/.test(paths), id);
  }
  const artwork = [...template.matchAll(/<svg\b[^>]*>/g)];
  assert.ok(artwork.length > 15);
  for (const [svg] of artwork) assert.match(svg, /viewBox="0 0 48 48"/);
  for (const [use] of template.matchAll(/<use\b[^>]*>/g)) assert.match(use, /href="#ip-[\w-]+"/);
  assert.match(panel, /icon\.setAttribute\('viewBox', '0 0 48 48'\)/);
  assert.match(panel, /use\.setAttribute\('href', '#ip-' \+ name\)/);
  assert.doesNotMatch(template + panel, /<select\b|[⚙↻▾▴‹›✓→]/iu);
});

test('V2.4 主题门禁 · 双主题 Token、石墨黑主操作与保留沉稳蓝的文字链', () => {
  const template = readFileSync('src/ui.template.html', 'utf8');
  const expectedThemes = [
    [':root ', [
      'color-scheme: light;', '--bg-app: #f4f4f6;', '--bg-surface: #ffffff;', '--bg-subtle: #f1f1f4;',
      '--text-1: #141417;', '--text-2: #5e5e68;', '--text-3: #8e8e98;', '--brand: #0c8ce9;',
      '--cta-bg: #18181b;', '--cta-hover: #2c2c31;', '--cta-ink: #ffffff;', '--tab-bar: #141417;',
      '--ok: #15803d;', '--ok-bg: #ecfdf5;', '--warn: #d97706;', '--danger: #dc2626;',
      '--replace-bg: #f1f1f4;', '--replace-hover: #18181b;', '--replace-ink: #141417;', '--replace-hover-ink: #ffffff;',
    ]],
    [':root[data-theme="dark"] ', [
      'color-scheme: dark;', '--bg-app: #1b1b1d;', '--bg-surface: #262629;', '--bg-subtle: #1f1f22;',
      '--text-1: #f4f4f6;', '--text-2: #a8a8b3;', '--text-3: #767680;', '--brand: #2b9ef3;',
      '--cta-bg: #f4f4f6;', '--cta-hover: #e2e2e7;', '--cta-ink: #141417;', '--tab-bar: #f4f4f6;',
      '--ok: #34d399;', '--warn: #fbbf24;', '--danger: #f87171;',
      '--replace-bg: #1f1f22;', '--replace-hover: #f4f4f6;', '--replace-ink: #f4f4f6;', '--replace-hover-ink: #141417;',
    ]],
  ];
  for (const [selector, declarations] of expectedThemes) {
    const start = template.indexOf(selector + '{');
    assert.ok(start >= 0, selector);
    const rules = template.slice(start, template.indexOf('}', start));
    for (const declaration of declarations) assert.ok(rules.includes(declaration), declaration);
  }
  assert.match(template, /\.primary\s*\{[^}]*height:\s*36px;[^}]*border-radius:\s*8px;[^}]*background:\s*var\(--cta-bg\);[^}]*color:\s*var\(--cta-ink\);[^}]*font-size:\s*12\.5px;[^}]*font-weight:\s*620/);
  assert.match(template, /\.primary:hover:enabled\s*\{[^}]*background:\s*var\(--cta-hover\)/);
  assert.match(template, /\.chk-box\s*\{[^}]*border:\s*1px solid var\(--border-control\)/);
  assert.match(template, /\.checks input:checked \+ \.chk-box\s*\{[^}]*background:\s*var\(--cta-bg\);[^}]*border-color:\s*var\(--cta-bg\);[^}]*color:\s*var\(--cta-ink\)/);
  assert.match(template, /\.text-link\s*\{[^}]*padding:\s*3px 6px;[^}]*color:\s*var\(--brand\)/);
  assert.match(template, /\.text-link:hover:enabled\s*\{[^}]*color:\s*var\(--brand-hover\);[^}]*background:\s*var\(--brand-soft\)/);
  assert.match(template, /html:not\(\[data-ui-ready\]\) body\s*\{\s*visibility:\s*hidden/);
  assert.match(template, /prefers-reduced-motion:\s*reduce/);
  assert.equal([...template.matchAll(/<input[^>]*class="sr-only"[^>]*type="checkbox"[^>]*><span class="chk-box"/g)].length, 3);
});

test('V2.4 预览控件门禁 · 唯一灰槽、无框缩放、细描边按住按钮与三色圆点', () => {
  const template = readFileSync('src/ui.template.html', 'utf8');
  assert.deepEqual([...template.matchAll(/class="segments" id="([^"]+)"/g)].map(([, id]) => id), ['views']);
  assert.match(template, /\.segments button\[aria-pressed="true"\]\s*\{[^}]*var\(--bg-seg-active\)[^}]*var\(--seg-shadow\)/);
  assert.match(template, /\.preview-card\s*\{[^}]*background:\s*var\(--bg-surface\)/);
  assert.match(template, /\.stage\s*\{[^}]*background:\s*#131417;[^}]*box-shadow:\s*var\(--stage-ring\)/);
  assert.match(template, /\.stage\[data-background="light"\]\s*\{[^}]*background:\s*#efeff2;[^}]*color:\s*#52525b/);
  assert.match(template, /#zoom\s*\{[^}]*gap:\s*2px;[^}]*background:\s*transparent;[^}]*padding:\s*0/);
  assert.match(template, /#zoom button\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--bg-subtle\);[^}]*box-shadow:\s*none/);
  assert.match(template, /#hold\s*\{[^}]*height:\s*26px;[^}]*border:\s*1px solid var\(--border-line\);[^}]*background:\s*var\(--bg-surface\)/);
  assert.match(template, /#hold\[aria-pressed="true"\]:enabled\s*\{[^}]*background:\s*var\(--text-1\);[^}]*color:\s*var\(--bg-surface\)/);
  assert.equal([...template.matchAll(/<button class="background" /g)].length, 3);
  assert.match(template, /\.background\s*\{[^}]*width:\s*15px;[^}]*height:\s*15px;[^}]*border:\s*0;[^}]*border-radius:\s*50%/);
  assert.match(template, /\.background\[data-value="dark"\]\s*\{[^}]*background:\s*#141518;[^}]*rgba\(255, 255, 255, 0\.14\)/);
  assert.match(template, /\.background\[data-value="light"\]\s*\{[^}]*background:\s*#ffffff;[^}]*rgba\(0, 0, 0, 0\.22\)/);
  assert.match(template, /\.background\[data-value="checker"\]\s*\{[^}]*box-shadow:\s*inset 0 0 0 1px rgba\(0, 0, 0, 0\.18\)/);
  assert.match(template, /\.background\[aria-pressed="true"\]\s*\{[^}]*1\.5px var\(--bg-surface\), 0 0 0 3px var\(--text-1\)/);
  assert.match(template, /\.background\[data-value="light"\]\[aria-pressed="true"\]\s*\{[^}]*inset[^}]*var\(--text-1\)/);
});

test('V2.4 优化门禁 · 紧凑色卡、细滚动条、轻描边替换与翡翠完成态', () => {
  const template = readFileSync('src/ui.template.html', 'utf8');
  const panel = readFileSync('src/ui.ts', 'utf8');
  assert.match(template, /\.issue\s*\{[^}]*display:\s*flex;[^}]*min-height:\s*60px;[^}]*padding:\s*9px 11px/);
  assert.match(template, /\.color-pair\s*\{[^}]*display:\s*flex;[^}]*width:\s*34px;[^}]*height:\s*34px;[^}]*gap:\s*0;/);
  assert.match(template, /\.color-pair::after\s*\{[^}]*border:\s*1px solid var\(--swatch-ring\)/);
  assert.match(template, /\.color-pair span\s*\{\s*flex:\s*1;/);
  assert.match(template, /\.btn-locate\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px/);
  assert.match(template, /\.btn-replace\s*\{[^}]*border:\s*1px solid var\(--border-line\);[^}]*background:\s*var\(--replace-bg\);[^}]*color:\s*var\(--replace-ink\)/);
  assert.match(template, /\.btn-replace:hover:enabled\s*\{[^}]*var\(--replace-hover\)[^}]*var\(--replace-hover-ink\)/);
  assert.match(template, /#issue-list\s*\{[^}]*scrollbar-gutter:\s*stable;[^}]*scrollbar-width:\s*thin;[^}]*scrollbar-color:\s*var\(--scroll-thumb\) transparent/);
  assert.match(template, /#issue-list::-webkit-scrollbar\s*\{\s*width:\s*5px/);
  assert.match(template, /#issue-list::-webkit-scrollbar-track\s*\{\s*background:\s*transparent/);
  assert.match(template, /#issue-list::-webkit-scrollbar-thumb\s*\{[^}]*var\(--scroll-thumb\)[^}]*border-radius:\s*999px/);
  assert.match(template, /#optimize-all\[data-state="complete"\]\s*\{[^}]*background:\s*var\(--ok-bg\);[^}]*color:\s*var\(--ok\);[^}]*border:\s*1px solid var\(--ok-border\);[^}]*opacity:\s*1/);
  assert.match(template, /id="optimize-all-icon"[^>]*hidden><use href="#ip-check-one"/);
  assert.match(panel, /const complete = !!scan\?\.issues\.length && count === 0/);
  assert.match(panel, /if \(complete\) optimizeAll\.dataset\.state = 'complete';\s*else delete optimizeAll\.dataset\.state/);
  assert.match(panel, /complete \? copy\.allOptimized : activeOptimize \? copy\.fixing : copy\.fixAll\(count\)/);
  assert.doesNotMatch(template + panel, /progress-track|issue-bottom|href="#ip-effects"/);
  assert.match(template, /\.status:empty\s*\{\s*display:\s*none/);
});

test('V2.4 布局门禁 · 双层头部、零滚动弹层与基于所选视图的图例避让', () => {
  const template = readFileSync('src/ui.template.html', 'utf8');
  const panel = readFileSync('src/ui.ts', 'utf8');
  assert.match(template, /<html lang="zh-CN" data-theme="light" data-lang="auto">/);
  assert.match(template, /<h1 id="app-title" class="sr-only" data-i18n="title">[^<]+<\/h1>\s*<div class="top-bar">\s*<nav id="modes"[\s\S]*?<\/nav>\s*<div class="brand-tools"[\s\S]*?id="lang-toggle"[\s\S]*?id="theme-toggle"[\s\S]*?<div class="selection">/);
  assert.match(template, /header\s*\{[^}]*height:\s*84px;[^}]*padding:\s*0/);
  assert.match(template, /\.top-bar\s*\{[^}]*height:\s*48px;[^}]*padding:\s*0 16px/);
  assert.match(template, /#modes button\[aria-pressed="true"\]::after\s*\{[^}]*height:\s*2px;[^}]*background:\s*var\(--tab-bar\)/);
  assert.match(template, /\.selection\s*\{[^}]*height:\s*36px;[^}]*padding:\s*0 16px/);
  assert.match(template, /#source-meta\s*\{[^}]*padding:\s*0;[^}]*background:\s*transparent;[^}]*font:\s*10\.5px\/1\.3 var\(--font-mono\)/);
  assert.match(template, /main\s*\{[^}]*padding:\s*10px 14px 12px;[^}]*overflow:\s*hidden/);
  assert.match(template, /footer\s*\{[^}]*padding:\s*10px 16px 12px/);
  assert.match(template, /#raster\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*10px;[^}]*overflow:\s*hidden/);
  assert.match(template, /\.preview-card\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0/);
  assert.match(template, /\.studio-bar\s*\{[^}]*height:\s*38px;[^}]*padding:\s*0 2px/);
  assert.match(template, /\.stage\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0;[^}]*padding:\s*16px/);
  assert.doesNotMatch(template.match(/\.stage\s*\{[^}]*\}/)?.[0] ?? '', /(?:^|[\s;])height\s*:/);
  assert.match(template, /\.group-wrap\s*\{[^}]*position:\s*relative;[^}]*flex:\s*none/);
  assert.match(template, /\.group-card\s*\{[^}]*border-radius:\s*11px;[^}]*overflow:\s*hidden/);
  assert.match(template, /\.verdict\s*\{[^}]*min-height:\s*39px/);
  assert.match(template, /\.settings-toggle\s*\{[^}]*min-height:\s*37px/);
  assert.match(template, /href="#ip-setting-config"[^>]*><\/svg>\s*<span id="settings-label" data-i18n="modeLabel">模拟方式<\/span>\s*<span id="settings-summary"><\/span>[\s\S]*?href="#ip-down"/);
  assert.match(template, /#settings-summary\s*\{[^}]*margin-inline-start:\s*auto;[^}]*color:\s*var\(--text-1\)/);
  assert.match(template, /\.settings-popover\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*calc\(100% \+ 6px\);[^}]*z-index:\s*20/);
  assert.match(template, /\.settings-popover\s*\{[^}]*box-shadow:\s*var\(--popover-shadow\)/);
  assert.match(template, /class="settings-popover" id="setting-controls" role="dialog" aria-labelledby="settings-title" hidden/);
  assert.match(template, /id="settings-done"[^>]*>完成/);
  assert.match(panel, /addEventListener\('click', event => \{[^}]*!settingsPopover\.contains\(target\)[^}]*setSettings\(false\)/);
  assert.match(panel, /event\.key === 'Escape'[\s\S]*?setSettings\(false, true\)/);
  assert.match(panel, /segments<Tab>\('modes', value => \{\s*setSettings\(false\)/);
  assert.match(template, /\.legend\s*\{[^}]*gap:\s*10px;[^}]*bottom:\s*8px;[^}]*padding:\s*3\.5px 10px/);
  assert.match(template, /\.legend \.swatch\s*\{[^}]*width:\s*6px;[^}]*height:\s*6px/);
  assert.match(panel, /const insets = view === 'heatmap' \? heatmapFitInsets : undefined;[\s\S]*?previewGeometry\(viewport, cached\.image, zoom, pan, insets\)/);
  assert.match(panel, /pan\.x \+ geometry\.offsetX[\s\S]*?pan\.y \+ geometry\.offsetY/);
  assert.match(panel, /segments<View>\('views', value => \{\s*view = value;\s*renderView\(\);\s*renderGeometry\(\)/);
  assert.match(panel, /function hold\(value: boolean\): void \{\s*originalHeld = value && !!cached;\s*renderView\(\);\s*\}/);
});

test('V2.2 协议 · 只有明确的语言和主题可持久化，自动语言通过就绪消息同步', () => {
  for (const theme of ['light', 'dark']) assert.ok(isToSandbox({ type: 'save-theme', theme }));
  for (const lang of ['zh', 'en']) {
    assert.ok(isToSandbox({ type: 'save-lang', lang }));
    assert.ok(isToSandbox({ type: 'ready', lang }));
  }
  assert.ok(isToSandbox({ type: 'ready' }));
  for (const invalid of [undefined, null, 1, 'auto', 'system', 'en-US']) {
    assert.equal(isToSandbox({ type: 'save-lang', lang: invalid }), false);
    assert.equal(isToSandbox({ type: 'save-theme', theme: invalid }), false);
  }
  assert.equal(isToSandbox({ type: 'ready', lang: 'auto' }), false);
  assert.ok(isToSandbox({ type: 'pixels-error', requestId: 'pixels-1', message: { zh: '读取失败', en: 'Read failed' } }));
  assert.equal(isToSandbox({ type: 'pixels-error', requestId: 'pixels-1', message: { en: 'Read failed' } }), false);
});

test('V2.5 模板门禁 · 长页缩放、鸟瞰图、滚轮与滑块中线接入预览窗口', () => {
  const template = readFileSync('src/ui.template.html', 'utf8');
  const panel = readFileSync('src/ui.ts', 'utf8');
  assert.match(template, /data-value="fill-short" aria-pressed="false" id="zoom-fill" hidden/);
  assert.match(template, /id="minimap" role="application" data-i18n-label="minimap"[^>]*hidden/);
  assert.match(template, /id="minimap-frame"[\s\S]*?<canvas id="minimap-canvas"[\s\S]*?id="minimap-viewport"/);
  assert.match(template, /\.stage\[data-legend="true"\] \.minimap\s*\{\s*bottom:\s*38px/);
  assert.match(template, /\.divider-handle\s*\{[^}]*top:\s*var\(--handle-y, 50%\);[^}]*transform:\s*translate\(-50%, -50%\)/);
  assert.match(panel, /setProperty\('--handle-y', dividerHandleY\(viewport\.height, geometry\)/);
  assert.match(panel, /stage\.addEventListener\('wheel', event => \{[\s\S]*?event\.preventDefault\(\)[\s\S]*?event\.ctrlKey \|\| event\.metaKey[\s\S]*?\}, \{ passive: false \}\)/);
  assert.match(panel, /minimap\.setPointerCapture\(event\.pointerId\)/);
  assert.match(panel, /minimap\.hidden = !cached \|\| stage\.dataset\.pannable !== 'true'/);
  assert.deepEqual([messages.zh.fitWidth, messages.zh.fitHeight, messages.zh.minimap], ['适宽', '适高', '画面导航缩略图']);
  assert.deepEqual([messages.en.fitWidth, messages.en.fitHeight, messages.en.minimap], ['Fit W', 'Fit H', 'Preview minimap']);
});
