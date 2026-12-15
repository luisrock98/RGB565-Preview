const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { encodePngRgba } = require('../.test-build/png.cjs');

const code = readFileSync('dist/code.js', 'utf8');
const panelHtml = readFileSync('dist/ui.html', 'utf8');
const defaultOptions = { quantization: 'truncate', dither: 'none' };
const mixed = Symbol('mixed');

function harness(clientStorage, html = 'plugin-html') {
  let shown;
  const started = new Promise(resolve => { shown = resolve; });
  const log = {
    ui: [], notifications: [], exports: [], fonts: [], messages: [], lookups: [], undo: 0, mutations: [], effectBindings: [],
    viewport: [], variableModes: [],
  };
  const handlers = new Map();
  const nodes = new Map();
  const variables = new Map();
  const collections = new Map();
  const trustedEffects = new WeakSet();
  const reminders = new Set();
  let serial = 0;
  let hash = 0;

  function storedEffect(effect) {
    if (effect.boundVariables) Object.freeze(effect.boundVariables);
    trustedEffects.add(effect);
    return Object.freeze(effect);
  }

  class Node {
    #effects = [];

    constructor(type, attrs = {}) {
      this.type = type;
      this.id = String(++serial);
      this.name = type;
      this.width = this.height = 466;
      this.x = this.y = 0;
      this.rotation = 0;
      this.parent = null;
      this.locked = false;
      this.explicitVariableModes = {};
      if (type !== 'PAGE') this.visible = true;
      this.data = new Map();
      if (['FRAME', 'PAGE', 'SECTION', 'INSTANCE'].includes(type)) this.children = [];
      if (type === 'FRAME') this.layoutMode = 'NONE';
      if (type !== 'PAGE') {
        this.fills = [];
        this.strokes = [];
        this.fillStyleId = '';
        this.strokeStyleId = '';
        this.effectStyleId = '';
      }
      const { effects = [], ...properties } = attrs;
      this.#effects = effects.map(effect => storedEffect(structuredClone(effect)));
      Object.assign(this, properties);
      nodes.set(this.id, this);
    }
    get absoluteTransform() {
      const [[a, c, x], [b, d, y]] = this.parent?.absoluteTransform ?? [[1, 0, 0], [0, 1, 0]];
      const angle = this.rotation * Math.PI / 180;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      return [[a * cos + c * sin, c * cos - a * sin, x + a * this.x + c * this.y],
        [b * cos + d * sin, d * cos - b * sin, y + b * this.x + d * this.y]];
    }
    get absoluteBoundingBox() {
      const [[a, c, x], [b, d, y]] = this.absoluteTransform;
      return { x: x + Math.min(0, a * this.width) + Math.min(0, c * this.height),
        y: y + Math.min(0, b * this.width) + Math.min(0, d * this.height),
        width: Math.abs(a * this.width) + Math.abs(c * this.height),
        height: Math.abs(b * this.width) + Math.abs(d * this.height) };
    }
    get effects() { return this.#effects; }
    get resolvedVariableModes() { return { ...this.parent?.resolvedVariableModes, ...this.explicitVariableModes }; }
    setExplicitVariableModeForCollection(collection, modeId) {
      assert.equal(collections.get(collection.id), collection);
      this.explicitVariableModes[collection.id] = modeId;
      log.variableModes.push({ node: this.id, collectionId: collection.id, modeId });
    }
    set effects(effects) {
      if (this.readOnlyEffects) throw new Error('只读效果');
      for (const effect of effects) {
        if (!Object.hasOwn(effect, 'boundVariables')) continue;
        assert.ok(effect.boundVariables && Object.keys(effect.boundVariables).length,
          'Figma 拒绝空的效果变量绑定');
        assert.ok(trustedEffects.has(effect), '效果绑定必须来自 Figma 或 setBoundVariableForEffect');
      }
      this.#effects = effects.map(storedEffect);
    }
    setPluginData(key, value) { this.data.set(key, value); }
    getPluginData(key) { return this.data.get(key) ?? ''; }
    resizeWithoutConstraints(width, height) { this.width = width; this.height = height; }
    remove() {
      this.detach();
      nodes.delete(this.id);
    }
    detach() {
      if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1);
      this.parent = null;
    }
    appendChild(child) {
      if (this.type === 'INSTANCE') throw new Error('只读实例');
      child.detach();
      child.parent = this;
      this.children.push(child);
      log.mutations.push({ parent: this.id, child: child.id });
    }
    findAllWithCriteria({ types, pluginData }) {
      const all = [];
      for (const child of this.children ?? []) {
        if (types.includes(child.type) && pluginData.keys.some(key => child.data.has(key))) all.push(child);
        all.push(...child.findAllWithCriteria({ types, pluginData }));
      }
      return all;
    }
    clone() {
      const copyTree = source => {
        const clone = new Node(source.type, { effects: source.effects });
        for (const key of ['name', 'x', 'y', 'width', 'height', 'rotation', 'locked', 'visible', 'opacity', 'explicitVariableModes', 'layoutMode', 'fills', 'strokes',
          'fillStyleId', 'strokeStyleId', 'effectStyleId', 'characters', 'segments', 'readonly', 'fontNames',
          'readOnlyStrokes', 'readOnlyEffects']) {
          if (!(key in source)) continue;
          clone[key] = source[key] === mixed ? mixed : structuredClone(source[key]);
        }
        for (const child of source.children ?? []) {
          const descendant = copyTree(child);
          clone.children.push(descendant);
          descendant.parent = clone;
        }
        return clone;
      };
      const clone = copyTree(this);
      this.parent.appendChild(clone);
      return clone;
    }
    async exportAsync(options) {
      log.exports.push({ id: this.id, options });
      return this.exportOverride ? this.exportOverride() : Uint8Array.of(Number(this.id));
    }
    async setFillStyleIdAsync(value) {
      if (this.readonly) throw new Error('只读填充样式');
      this.fillStyleId = value;
    }
    async setStrokeStyleIdAsync(value) {
      if (this.readOnlyStrokes) throw new Error('只读描边样式');
      this.strokeStyleId = value;
    }
    async setEffectStyleIdAsync(value) { this.effectStyleId = value; }
    getRangeAllFontNames() { return this.fontNames ?? [{ family: 'Inter', style: 'Regular' }, { family: 'Inter', style: 'Bold' }]; }
    getStyledTextSegments() { return structuredClone(this.segments); }
    async setRangeFillStyleIdAsync(start, end, style) { this.range(start, end).fillStyleId = style; }
    setRangeFills(start, end, fills) { this.range(start, end).fills = fills; }
    range(start, end) { return this.segments.find(segment => segment.start === start && segment.end === end); }
  }

  const page = new Node('PAGE');
  let selection = [];
  Object.defineProperty(page, 'selection', {
    get: () => selection,
    set: value => {
      selection = value;
      queueMicrotask(() => handlers.get('selectionchange')?.());
    },
  });
  const api = {
    currentPage: page, mixed,
    clientStorage,
    showUI: (...args) => { log.ui.push(args); shown(); },
    on: (name, handler) => handlers.set(name, handler),
    viewport: { scrollAndZoomIntoView: matched => log.viewport.push(Array.from(matched, node => node.id)) },
    ui: { postMessage: message => {
      log.messages.push(message);
      for (const notify of reminders) notify(message);
      if (message.type === 'pixels-request' && api.autoReply) {
        const bounds = message.knownSrgb ? nodes.get(String(message.bytes[0]))?.absoluteBoundingBox : undefined;
        queueMicrotask(() => api.ui.onmessage({
          type: 'pixels-done', requestId: message.requestId, converted: Uint8Array.of(message.bytes[0]),
          heatmap: message.includeHeatmap ? Uint8Array.of(150) : undefined,
          width: Math.ceil(bounds?.width ?? 1), height: Math.ceil(bounds?.height ?? 1),
        }));
      }
    } },
    autoReply: true,
    getNodeByIdAsync: async id => nodes.get(id),
    createFrame: () => add(page, 'FRAME'),
    getImageByHash: id => ({ getBytesAsync: async () => { log.lookups.push(id); return Uint8Array.of(40); } }),
    createImage: bytes => ({ hash: bytes[0] + '-rgb565-' + ++hash }),
    variables: {
      getVariableByIdAsync: async id => variables.get(id) ?? null,
      getVariableCollectionByIdAsync: async id => collections.get(id) ?? null,
      setBoundVariableForEffect: (effect, field, variable) => {
        assert.ok(effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW');
        assert.ok(['color', 'radius', 'spread', 'offsetX', 'offsetY'].includes(field));
        assert.equal(variable.resolvedType, field === 'color' ? 'COLOR' : 'FLOAT');
        if (Object.hasOwn(effect, 'boundVariables')) assert.ok(trustedEffects.has(effect));
        log.effectBindings.push({ field, variable: variable.id });
        return storedEffect({ ...effect, boundVariables: {
          ...effect.boundVariables, [field]: { type: 'VARIABLE_ALIAS', id: variable.id },
        } });
      },
    },
    loadFontAsync: async font => {
      log.fonts.push(font);
      if (font.family === 'Missing Watch Font') throw new Error('Figma 无法加载字体');
    },
    commitUndo: () => log.undo++,
    notify: message => log.notifications.push(message),
  };
  function add(parent, type, attrs) {
    const node = new Node(type, attrs);
    parent.appendChild(node);
    return node;
  }
  vm.runInNewContext(code, { figma: api, __html__: html, Uint8Array, setTimeout, clearTimeout });
  let runId = 0;
  let messageId = 0;
  function waitFor(predicate) {
    return new Promise((resolve, reject) => {
      const listener = message => {
        if (!predicate(message)) return;
        reminders.delete(listener);
        clearTimeout(timeout);
        resolve(message);
      };
      const timeout = setTimeout(() => {
        reminders.delete(listener);
        reject(new Error('Timed out waiting for a sandbox message'));
      }, 1_000);
      reminders.add(listener);
    });
  }
  const send = message => api.ui.onmessage(message);
  async function run(sourceIds, settings = {}) {
    const requestId = 'run-' + ++runId;
    const output = waitFor(message => message.requestId === requestId && ['run-done', 'run-error'].includes(message.type));
    send({ type: 'run', requestId, job: {
      mode: 'raster', sourceIds, options: defaultOptions, overwriteExisting: true, includeHeatmap: false, ...settings,
    } });
    const message = await output;
    assert.equal(message.type, 'run-done', message.message);
    return structuredClone(message.result);
  }
  function select(...selected) {
    selection = selected;
    handlers.get('selectionchange')();
    return structuredClone(log.messages.at(-1).sources);
  }
  async function request(message, resultTypes) {
    const requestId = 'v2-' + ++messageId;
    const output = waitFor(reply => reply.requestId === requestId && resultTypes.includes(reply.type));
    send({ ...message, requestId });
    return structuredClone(await output);
  }
  return { log, api, page, add, run, send, waitFor, select, request, variables, collections, started };
}

async function initializedHarness(clientStorage, html) {
  const sandbox = harness(clientStorage, html);
  await sandbox.started;
  return sandbox;
}

const solids = (r, g, b) => ({ type: 'SOLID', color: { r, g, b } });
const dropShadow = (attrs = {}) => ({
  type: 'DROP_SHADOW', color: { r: 0.5, g: 0.5, b: 0.5, a: 0.25 }, offset: { x: 2, y: 3 },
  radius: 6, spread: 0, visible: true, blendMode: 'NORMAL', ...attrs,
});
const variableAlias = id => ({ type: 'VARIABLE_ALIAS', id });
const tick = () => new Promise(resolve => setImmediate(resolve));
const grayPaint = value => solids(value / 255, value / 255, value / 255);
const rgb = (r, g, b) => ({ r: r / 255, g: g / 255, b: b / 255 });

test('FG-01 · 启动一次 UI，连续选区仅发送最后一次预览，并限速超大图', async () => {
  const { log, page, add, send, waitFor, select } = await initializedHarness();
  const one = add(page, 'FRAME', { name: '一' });
  const two = add(page, 'FRAME', { name: '二' });
  const huge = add(page, 'FRAME', { name: '超大', width: 3000, height: 2000 });
  let release;
  one.exportOverride = () => new Promise(resolve => { release = resolve; });
  assert.equal(select(one)[0].isOversized, false);
  send({ type: 'ready' });
  send({ type: 'preview-request', requestId: '1', sourceId: one.id });
  await tick();
  select(two);
  send({ type: 'preview-request', requestId: '2', sourceId: two.id });
  assert.equal(select(huge)[0].isOversized, true);
  const completed = waitFor(message => message.type === 'preview-source');
  send({ type: 'preview-request', requestId: '3', sourceId: huge.id });
  release(Uint8Array.of(1));
  const preview = await completed;
  assert.equal(preview.requestId, '3');
  assert.equal(preview.sourceId, huge.id);
  assert.ok(preview.scale < 1);
  assert.equal(log.ui.length, 1);
  assert.deepEqual(structuredClone(log.ui[0]), ['plugin-html', { width: 420, height: 652, themeColors: false }]);
  assert.deepEqual(log.exports.map(entry => entry.id), [one.id, huge.id]);
});

test('FG-02 · 覆盖更新、用户移动位置、另存避让、生成标记、跳过套娃与整批撤销', async () => {
  const { page, log, add, run, select } = await initializedHarness();
  const source = add(page, 'FRAME', { name: '圆屏', x: 35, y: 48 });
  assert.equal((await run([source.id], { includeHeatmap: true })).completed, 1);
  const [preview, heatmap] = page.children.slice(1);
  assert.equal(preview.x, 541);
  assert.equal(preview.y, source.y);
  assert.equal(heatmap.x, 1047);
  assert.equal(preview.name, '圆屏 [RGB565]');
  assert.equal(heatmap.name, '圆屏 [RGB565 色差图]');
  assert.equal(heatmap.getPluginData('rgb565_kind'), 'heatmap');
  assert.equal(preview.getPluginData('rgb565_source_id'), source.id);
  assert.deepEqual(JSON.parse(preview.getPluginData('rgb565_options')), defaultOptions);
  assert.equal(preview.clipsContent, true);
  assert.deepEqual(structuredClone(log.exports[0].options), {
    format: 'PNG', constraint: { type: 'SCALE', value: 1 }, useAbsoluteBounds: true, contentsOnly: true, colorProfile: 'SRGB',
  });
  assert.equal(preview.fills[0].type, 'IMAGE');
  assert.equal(preview.fills[0].scaleMode, 'FILL');
  const previousHash = preview.fills[0].imageHash;
  preview.x += 50;
  preview.y += 5;
  source.width = 400;
  await run([source.id], { includeHeatmap: true });
  assert.equal(page.children.length, 3);
  assert.equal(preview.x, 591);
  assert.equal(preview.y, 53);
  assert.equal(preview.width, 400);
  assert.notEqual(preview.fills[0].imageHash, previousHash);
  await run([source.id], { overwriteExisting: false });
  const duplicate = page.children.at(-1);
  assert.ok(duplicate.x >= heatmap.x + heatmap.width + 40);
  assert.equal(select(duplicate)[0].isGeneratedPreview, true);
  assert.equal((await run([duplicate.id])).skippedSources, 1);
  assert.equal(page.children.length, 4);
  assert.equal(log.undo, 4);
  assert.equal(log.notifications.length, 3);
});

test('FG-03 · 横向与纵向 Auto Layout 批量输出到页面，原容器子节点顺序保持', async () => {
  const { page, add, run, log } = await initializedHarness();
  for (const layoutMode of ['HORIZONTAL', 'VERTICAL']) {
    const flow = add(page, 'FRAME', { name: layoutMode, layoutMode, width: 1000, height: 1000, y: 1090 * page.children.length });
    const a = add(flow, 'FRAME', { name: 'A', width: 300, x: 10 });
    const b = add(flow, 'FRAME', { name: 'B', width: 300, x: 320 });
    const mutations = log.mutations.length;
    const done = await run([a.id, b.id]);
    assert.equal(done.completed, 2);
    const [first, second] = page.children.slice(-2);
    assert.deepEqual(flow.children, [a, b]);
    assert.ok(log.mutations.slice(mutations).every(change => change.parent !== flow.id));
    assert.equal(first.x, 1040);
    assert.equal(first.y, flow.y);
    assert.equal(second.x, first.x + first.width + 40);
    assert.equal(second.y, first.y);
  }
  assert.equal(log.undo, 2);
});

test('FG-04/05 · 递归转换、图片去重、富文本、绑定解绑、Alpha 和受限节点', async () => {
  const { page, add, run, variables, log } = await initializedHarness();
  const alias = variableAlias('color');
  const radius = variableAlias('radius');
  variables.set('color', { resolveForConsumer: node => ({ value: node.type === 'FRAME'
    ? { r: 7 / 255, g: 4 / 255, b: 7 / 255, a: 0.4 } : { r: 0.5, g: 0.5, b: 0.5 } }) });
  variables.set('radius', { id: 'radius', resolvedType: 'FLOAT' });
  const image = { type: 'IMAGE', imageHash: 'repeated', scaleMode: 'CROP', opacity: 0.7 };
  const gradient = { type: 'GRADIENT_RADIAL', gradientStops: [{ position: 0.2, color: { r: 0.5, g: 0.5, b: 0.5, a: 0.18 } }] };
  const shadow = dropShadow({ boundVariables: { color: alias, radius } });
  const root = add(page, 'FRAME', { name: '色值', fillStyleId: 'style', fills: [{ ...solids(1, 0, 0), boundVariables: { color: alias }, opacity: 0.6 }] });
  const child = add(root, 'FRAME', { fills: [gradient, image], strokes: [image], strokeStyleId: 'stroke',
    effects: [shadow, { ...shadow, type: 'INNER_SHADOW' }, { type: 'LAYER_BLUR', radius: 6 }], effectStyleId: 'effect' });
  const text = add(child, 'TEXT', { fills: mixed, fillStyleId: mixed, characters: 'AB', segments: [
    { start: 0, end: 1, fillStyleId: 'range-style', fills: [solids(0.5, 0.5, 0.5)] },
    { start: 1, end: 2, fillStyleId: '', fills: [solids(0, 7 / 255, 1)] },
  ] });
  add(child, 'RECTANGLE', { locked: true, fills: [solids(0.5, 0.5, 0.5)] });
  const instance = add(child, 'INSTANCE');
  const restricted = add(page, 'RECTANGLE', { readonly: true, fillStyleId: 'readonly', fills: [solids(0.5, 0, 0)] });
  restricted.detach();
  restricted.parent = instance;
  instance.children.push(restricted);
  const job = { mode: 'layers', inPlace: false };
  const result = await run([root.id], job);
  const copy = page.children.at(-1);
  const copyChild = copy.children[0];
  const copyText = copyChild.children[0];
  assert.equal(copy.name, '色值 [RGB565 图层]');
  assert.equal(copy.getPluginData('rgb565_kind'), 'layer-copy');
  assert.equal(copy.fillStyleId, '');
  assert.deepEqual(structuredClone(copy.fills[0]), { ...solids(0, 4 / 255, 0), opacity: 0.6 });
  assert.equal(copyChild.fills[0].gradientStops[0].color.a, 0.18);
  assert.equal(copyChild.fills[0].gradientStops[0].color.g, 130 / 255);
  assert.equal(copyChild.effects[0].color.a, 0.25);
  assert.equal(copyChild.effects[1].color.a, 0.25);
  assert.equal(copyChild.effects[0].color.g, 4 / 255);
  assert.deepEqual(structuredClone(copyChild.effects[0].boundVariables), { radius });
  assert.equal(copyChild.effects[2].radius, 6);
  assert.equal(copyChild.strokeStyleId, '');
  assert.equal(copyChild.effectStyleId, '');
  assert.equal(copyChild.fills[1].imageHash, copyChild.strokes[0].imageHash);
  assert.equal(copyChild.fills[1].scaleMode, 'CROP');
  assert.equal(copyChild.fills[1].opacity, 0.7);
  assert.deepEqual(log.lookups, ['repeated']);
  assert.equal(log.fonts.length, 2);
  assert.equal(copyText.segments[0].fillStyleId, '');
  assert.equal(copyText.segments[0].fills[0].color.r, 132 / 255);
  assert.equal(copyText.segments[1].fills[0].color.b, 1);
  assert.deepEqual(result.counts, { convertedNodes: 3, convertedPaints: 8, convertedImages: 1, skippedNodes: 2, partialNodes: 0 });
  assert.equal(root.fillStyleId, 'style');
  assert.deepEqual(root.fills[0].boundVariables, { color: alias });
  assert.equal(child.fills[1].imageHash, 'repeated');
  assert.equal(child.effectStyleId, 'effect');
  assert.equal(text.segments[0].fillStyleId, 'range-style');

  copy.x = 671;
  await run([root.id], job);
  assert.equal(page.children.length, 2);
  assert.equal(page.children[1].x, 671);
  await run([root.id, child.id], { mode: 'layers', inPlace: true });
  assert.equal(page.children.length, 2);
  assert.equal(root.fillStyleId, '');
  assert.deepEqual(structuredClone(root.fills[0].color), { r: 0, g: 4 / 255, b: 0 });
});

test('P0-1 · 普通阴影通过严格的 effects setter，保留透明度且没有绑定字段', async () => {
  const { page, add, log, run } = await initializedHarness();
  const source = add(page, 'FRAME', { effects: [dropShadow()] });
  assert.throws(() => { source.effects = [dropShadow({ boundVariables: {} })]; }, /拒绝空的/);
  assert.throws(() => { source.effects = [dropShadow({ boundVariables: { radius: variableAlias('radius') } })]; }, /必须来自 Figma/);
  const { counts } = await run([source.id], { mode: 'layers', inPlace: false });
  const converted = page.children.at(-1).effects[0];
  assert.equal(Object.hasOwn(converted, 'boundVariables'), false);
  assert.deepEqual(structuredClone(converted.color), { r: 132 / 255, g: 130 / 255, b: 132 / 255, a: 0.25 });
  assert.equal(converted.radius, 6);
  assert.equal(source.effects[0].color.r, 0.5);
  assert.equal(log.effectBindings.length, 0);
  assert.equal(counts.convertedNodes, 1);
  assert.equal(counts.skippedNodes, 0);
});

test('P0-1 · 阴影仅通过 API 重绑可用的非颜色变量，找不到的变量保留字面值', async () => {
  const { page, add, log, run, variables } = await initializedHarness();
  const radius = variableAlias('radius');
  const offsetX = variableAlias('x');
  const bindings = { color: variableAlias('shadow-color'), radius, offsetX, spread: variableAlias('removed-spread') };
  variables.set('radius', { id: 'radius', resolvedType: 'FLOAT' });
  variables.set('x', { id: 'x', resolvedType: 'FLOAT' });
  variables.set('shadow-color', { id: 'shadow-color', resolvedType: 'COLOR',
    resolveForConsumer: () => ({ value: { r: 0, g: 4 / 255, b: 0, a: 1 } }) });
  const source = add(page, 'FRAME', { effectStyleId: 'shadow', effects: [dropShadow({ boundVariables: bindings, spread: 2 })] });
  const { counts } = await run([source.id], { mode: 'layers', inPlace: false });
  const copy = page.children.at(-1);
  assert.deepEqual(structuredClone(copy.effects[0].color), { r: 0, g: 4 / 255, b: 0, a: 0.25 });
  assert.deepEqual(structuredClone(copy.effects[0].boundVariables), { radius, offsetX });
  assert.equal(copy.effects[0].spread, 2);
  assert.equal(copy.effectStyleId, '');
  assert.equal(source.effectStyleId, 'shadow');
  assert.deepEqual(source.effects[0].boundVariables, bindings);
  assert.deepEqual(log.effectBindings, [{ field: 'radius', variable: 'radius' }, { field: 'offsetX', variable: 'x' }]);
  assert.equal(counts.convertedNodes, 1);
  assert.equal(counts.skippedNodes, 0);
});

test('P1-3 · 缺字体单色文本无需加载字体，变量返回 null 时量化字面颜色', async () => {
  const { page, add, log, run, variables } = await initializedHarness();
  variables.set('null-color', { resolveForConsumer: () => ({ value: null }) });
  const source = add(page, 'TEXT', {
    characters: '12:30', fillStyleId: 'single-color', fontNames: [{ family: 'Missing Watch Font', style: 'Regular' }],
    fills: [{ ...solids(0.5, 0.5, 0.5), boundVariables: { color: variableAlias('null-color') } }],
  });
  const { counts } = await run([source.id], { mode: 'layers', inPlace: false });
  const copy = page.children.at(-1);
  assert.deepEqual(log.fonts, []);
  assert.equal(copy.fillStyleId, '');
  assert.deepEqual(structuredClone(copy.fills), [solids(132 / 255, 130 / 255, 132 / 255)]);
  assert.equal(copy.characters, '12:30');
  assert.equal(source.fillStyleId, 'single-color');
  assert.deepEqual(counts, { convertedNodes: 1, convertedPaints: 1, convertedImages: 0, skippedNodes: 0, partialNodes: 0 });
});

test('P1-3 · 填充、描边和效果各自容错，部分转换与完全跳过分别计数', async () => {
  const { page, add, log, run } = await initializedHarness();
  const missingFont = { family: 'Missing Watch Font', style: 'Regular' };
  const rich = add(page, 'TEXT', { characters: 'AB', fills: mixed, fontNames: [missingFont],
    strokes: [solids(0.5, 0.5, 0.5)], effects: [dropShadow()] });
  const readOnlyStroke = add(page, 'FRAME', { fills: [solids(0.5, 0.5, 0.5)], strokes: [solids(0.5, 0.5, 0.5)],
    strokeStyleId: 'restricted-stroke', readOnlyStrokes: true, effects: [dropShadow()] });
  const readOnlyEffect = add(page, 'FRAME', { effects: [dropShadow()], readOnlyEffects: true });
  const { counts } = await run([rich.id, readOnlyStroke.id, readOnlyEffect.id], { mode: 'layers', inPlace: true });
  assert.deepEqual(log.fonts, [missingFont]);
  assert.equal(rich.fills, mixed);
  assert.equal(rich.strokes[0].color.r, 132 / 255);
  assert.equal(rich.effects[0].color.g, 130 / 255);
  assert.equal(readOnlyStroke.fills[0].color.r, 132 / 255);
  assert.equal(readOnlyStroke.strokes[0].color.r, 0.5);
  assert.equal(readOnlyStroke.effects[0].color.g, 130 / 255);
  assert.equal(readOnlyEffect.effects[0].color.g, 0.5);
  assert.deepEqual(counts, { convertedNodes: 2, convertedPaints: 4, convertedImages: 0, skippedNodes: 1, partialNodes: 2 });
});

test('P1-4 · 45° 旋转节点的预览和热力图采用实际 PNG 宽高，覆盖更新保留位置', async () => {
  const { page, add, api, send, run, waitFor, log } = await initializedHarness();
  api.autoReply = false;
  const source = add(page, 'FRAME', { width: 100, height: 50, rotation: 45, x: 128.4, y: 20.6 });
  assert.ok(Math.abs(source.absoluteBoundingBox.width - 106.066) < 0.001);
  assert.ok(Math.abs(source.absoluteBoundingBox.height - 106.066) < 0.001);

  async function runWithDecodedSize(width, height) {
    const requested = waitFor(message => message.type === 'pixels-request');
    const finished = run([source.id], { includeHeatmap: true });
    const request = await requested;
    const png = encodePngRgba(new Uint8ClampedArray(width * height * 4), width, height);
    send({ type: 'pixels-done', requestId: request.requestId, converted: png, heatmap: png, width, height });
    assert.equal((await finished).completed, 1);
  }

  await runWithDecodedSize(107, 108);
  const [, preview, heatmap] = page.children;
  assert.deepEqual([preview.width, preview.height, heatmap.width, heatmap.height], [107, 108, 107, 108]);
  assert.equal(preview.x, source.absoluteBoundingBox.x + source.absoluteBoundingBox.width + 40);
  assert.equal(heatmap.x, preview.x + preview.width + 40);
  assert.equal(preview.rotation, 0);
  assert.equal(preview.fills[0].scaleMode, 'FILL');
  assert.equal(log.exports[0].options.useAbsoluteBounds, true);
  assert.equal(log.exports[0].options.constraint.value, 1);

  preview.x += 15;
  const [previewX, heatmapX] = [preview.x, heatmap.x];
  source.rotation = 30;
  await runWithDecodedSize(112, 95);
  assert.equal(page.children.length, 3);
  assert.deepEqual([preview.width, preview.height, heatmap.width, heatmap.height], [112, 95, 112, 95]);
  assert.deepEqual([preview.x, heatmap.x], [previewX, heatmapX]);
});

function scan(request, source, quantization = 'truncate') {
  return request({ type: 'scan-request', sourceId: source.id, quantization }, ['scan-result', 'scan-error']);
}

function optimize(request, source, replacements, useCopy = true) {
  return request({
    type: 'optimize-colors', sourceId: source.id,
    replacements: replacements.map(replacement => ({ key: replacement.fromHex, ...replacement })),
    useCopy, quantization: 'truncate',
  }, ['optimize-done', 'optimize-error']);
}

function replacementFor(issue) {
  return {
    key: issue.issueKey, fromHex: issue.origHex, fromOpacity: issue.origOpacity, bgHex: issue.bgHex,
    toHex: issue.safeHex, toOpacity: issue.safeOpacity,
  };
}

const linearGradient = (...gradientStops) => ({
  type: 'GRADIENT_LINEAR', gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops,
});

test('V2 scan · 聚类可见填充、色标、描边、富文本和阴影，读取 Variable 的最终颜色', async () => {
  const { page, add, request, variables, log } = await initializedHarness();
  const source = add(page, 'FRAME', {
    fills: [
      { ...grayPaint(47), visible: false },
      { ...grayPaint(63), opacity: 0 },
      { ...grayPaint(127), boundVariables: { color: variableAlias('watch-gray') } },
      grayPaint(20),
    ],
    effects: [
      dropShadow({ color: { ...rgb(47, 47, 47), a: 0.7 }, visible: false }),
      dropShadow({ color: { ...rgb(63, 63, 63), a: 0 } }),
    ],
  });
  const grad = add(source, 'RECTANGLE', {
    fills: [linearGradient(
      { position: 0, color: { ...rgb(95, 95, 95), a: 0.5 } },
      { position: 1, color: { ...rgb(127, 127, 127), a: 0 } },
    )],
    strokes: [grayPaint(20)],
    effects: [dropShadow({ type: 'INNER_SHADOW', color: { ...rgb(255, 255, 255), a: 0.4 },
      boundVariables: { color: variableAlias('shadow-gray') } })],
  });
  const text = add(source, 'TEXT', {
    characters: 'AB', fills: mixed, fillStyleId: mixed,
    segments: [
      { start: 0, end: 1, fills: [grayPaint(20)], fillStyleId: 'font-color' },
      { start: 1, end: 2, fills: [{ ...grayPaint(47), opacity: 0 }], fillStyleId: '' },
    ],
  });
  const hidden = add(source, 'FRAME', { visible: false, fills: [grayPaint(127)] });
  add(hidden, 'RECTANGLE', { fills: [grayPaint(63)] });
  add(page, 'RECTANGLE', { fills: [grayPaint(47)] });
  variables.set('watch-gray', { resolveForConsumer: consumer => {
    assert.equal(consumer.id, source.id);
    return { value: rgb(20, 20, 20) };
  } });
  variables.set('shadow-gray', { resolveForConsumer: consumer => {
    assert.equal(consumer.id, grad.id);
    return { value: { ...rgb(31, 31, 31), a: 1 } };
  } });

  const response = await scan(request, source);
  assert.equal(response.type, 'scan-result', response.message);
  assert.equal(response.sourceId, source.id);
  assert.equal(response.hasGradient, true);
  assert.equal(response.scannedLayers, 3);
  const issues = new Map(response.issues.map(issue => [issue.origHex, issue]));
  assert.deepEqual([...issues.keys()].sort(), ['#141414', '#1F1F1F', '#5F5F5F']);
  assert.deepEqual([...issues.get('#141414').nodeIds].sort(), [source.id, grad.id, text.id].sort());
  assert.equal(issues.get('#141414').layerCount, 3);
  assert.deepEqual(issues.get('#1F1F1F').nodeIds, [grad.id]);
  assert.deepEqual(issues.get('#5F5F5F').nodeIds, [grad.id]);
  assert.deepEqual(log.fonts, []);
  assert.equal(log.undo, 0);
});

test('V2 scan · 只有可见渐变或模糊触发色带标记', async () => {
  const { page, add, request } = await initializedHarness();
  const source = add(page, 'FRAME', {
    fills: [{ ...linearGradient({ position: 0, color: { ...rgb(95, 95, 95), a: 0.5 } }), opacity: 0 }],
    effects: [{ type: 'LAYER_BLUR', radius: 6, visible: false }],
  });
  const blur = add(source, 'RECTANGLE', { visible: false, effects: [{ type: 'BACKGROUND_BLUR', radius: 6, visible: true }] });
  const initial = await scan(request, source);
  assert.equal(initial.type, 'scan-result', initial.message);
  assert.equal(initial.hasGradient, false);
  assert.deepEqual(initial.issues, []);

  blur.visible = true;
  const withBlur = await scan(request, source);
  assert.equal(withBlur.type, 'scan-result', withBlur.message);
  assert.equal(withBlur.hasGradient, true);
  assert.deepEqual(withBlur.issues, []);
});

test('V2 locate · 聚焦当前源的匹配图层，内部选区不打断替换，外部选择恢复联动', async () => {
  const { page, api, add, select, request, log } = await initializedHarness();
  const source = add(page, 'FRAME', { name: '原页面' });
  const first = add(source, 'RECTANGLE', { fills: [grayPaint(95)] });
  const second = add(source, 'RECTANGLE', { fills: [grayPaint(95)] });
  const outside = add(page, 'FRAME', { name: '其他页面' });
  const pageElsewhere = add(page, 'PAGE');
  const otherPageNode = add(pageElsewhere, 'RECTANGLE');
  assert.deepEqual(select(source).map(entry => entry.id), [source.id]);
  const publishedBefore = log.messages.filter(message => message.type === 'selection').length;

  const located = await request({
    type: 'locate-nodes', sourceId: source.id, nodeIds: [second.id, first.id, second.id, 'removed', otherPageNode.id, outside.id],
  }, ['locate-done']);
  assert.equal(located.count, 2);
  await tick();
  assert.deepEqual(Array.from(page.selection, node => node.id).sort(), [first.id, second.id].sort());
  assert.equal(log.viewport.length, 1);
  assert.deepEqual([...log.viewport[0]].sort(), [first.id, second.id].sort());
  assert.equal(log.messages.filter(message => message.type === 'selection').length, publishedBefore);

  const changed = await optimize(request, source, [{ fromHex: '#5F5F5F', toHex: '#5A595A' }], false);
  assert.equal(changed.type, 'optimize-done', changed.message);
  assert.deepEqual(changed.appliedHexes, ['#5F5F5F']);
  assert.equal(changed.affectedNodes, 2);
  assert.deepEqual(select(outside).map(entry => entry.id), [outside.id]);
  assert.equal(log.messages.filter(message => message.type === 'selection').length, publishedBefore + 1);
  assert.deepEqual(select(first).map(entry => entry.id), [first.id]);

  let releaseLookup;
  const getById = api.getNodeByIdAsync;
  api.getNodeByIdAsync = id => id !== second.id ? getById(id) : new Promise(resolve => {
    releaseLookup = () => resolve(second);
  });
  const pending = request({ type: 'locate-nodes', sourceId: source.id, nodeIds: [second.id] }, ['locate-done']);
  await tick();
  select(outside);
  releaseLookup();
  assert.equal((await pending).count, 0);
  assert.deepEqual(page.selection, [outside]);
  assert.equal(log.viewport.length, 1);
});

test('V2 optimize · 首次右侧复制，连续替换复用同一副本，保留未命中颜色和阴影绑定', async () => {
  const { page, add, request, variables, log, select } = await initializedHarness();
  const fillAlias = variableAlias('fill');
  const unchangedAlias = variableAlias('accent');
  const shadowAlias = variableAlias('shadow');
  const radiusAlias = variableAlias('radius');
  const unchanged = { ...grayPaint(47), boundVariables: { color: unchangedAlias }, opacity: 0.75 };
  const hiddenPaint = { ...grayPaint(95), visible: false };
  const transparentPaint = { ...grayPaint(95), opacity: 0 };
  const imagePaint = { type: 'IMAGE', imageHash: 'untouched-image', scaleMode: 'FILL' };
  const source = add(page, 'FRAME', { name: '亮屏', x: 50, y: 35, width: 200, fillStyleId: 'face-style',
    fills: [{ ...grayPaint(20), boundVariables: { color: fillAlias }, opacity: 0.4 }, unchanged, hiddenPaint, transparentPaint, imagePaint] });
  const layer = add(source, 'RECTANGLE', {
    fills: [linearGradient(
      { position: 0, color: { ...rgb(31, 31, 31), a: 0.55 } },
      { position: 0.5, color: { ...rgb(255, 255, 255), a: 1 } },
      { position: 1, color: { ...rgb(31, 31, 31), a: 0 } },
    )],
    effects: [dropShadow({ boundVariables: { color: shadowAlias, radius: radiusAlias } }),
      dropShadow({ color: { ...rgb(95, 95, 95), a: 0.7 }, visible: false })],
    effectStyleId: 'bound-shadow',
    strokeStyleId: 'untouched-stroke',
    strokes: [grayPaint(20)],
  });
  const locked = add(source, 'RECTANGLE', { locked: true, fills: [grayPaint(127)] });
  const hidden = add(source, 'RECTANGLE', { visible: false, fills: [grayPaint(95)] });
  const before = structuredClone({ fills: source.fills, effects: layer.effects, layerFills: layer.fills });
  variables.set('fill', { resolveForConsumer: () => ({ value: rgb(95, 95, 95) }) });
  variables.set('accent', { resolveForConsumer: () => ({ value: rgb(47, 47, 47) }) });
  variables.set('shadow', { resolveForConsumer: () => ({ value: { ...rgb(95, 95, 95), a: 1 } }) });
  variables.set('radius', { id: 'radius', resolvedType: 'FLOAT' });

  const first = await optimize(request, source, [{ fromHex: '#5F5F5F', toHex: '#5A595A' }]);
  assert.equal(first.type, 'optimize-done', first.message);
  assert.equal(first.copyName, '亮屏 [RGB565 优化]');
  assert.equal(first.replacedPaints, 2);
  assert.equal(first.affectedNodes, 2);
  assert.deepEqual(first.appliedHexes, ['#5F5F5F']);
  assert.equal(log.undo, 1);
  const copy = page.children.at(-1);
  assert.equal(copy.name, first.copyName);
  assert.equal(copy.getPluginData('rgb565_kind'), 'optimize-copy');
  assert.equal(copy.getPluginData('rgb565_source_id'), source.id);
  assert.deepEqual([copy.x, copy.y], [290, 35]);
  assert.equal(copy.fillStyleId, '');
  assert.deepEqual(structuredClone(copy.fills),
    [{ type: 'SOLID', color: rgb(90, 89, 90), opacity: 0.4 }, unchanged, hiddenPaint, transparentPaint, imagePaint]);
  assert.deepEqual(structuredClone(copy.children[0].effects[0].color), { ...rgb(90, 89, 90), a: 0.25 });
  assert.deepEqual(structuredClone(copy.children[0].effects[0].boundVariables), { radius: radiusAlias });
  assert.deepEqual(structuredClone(copy.children[0].effects[1]), before.effects[1]);
  assert.equal(copy.children[0].effectStyleId, '');
  assert.equal(copy.children[0].strokeStyleId, 'untouched-stroke');
  assert.deepEqual(structuredClone(copy.children[0].fills), before.layerFills);
  assert.deepEqual(log.effectBindings, [{ field: 'radius', variable: 'radius' }]);

  copy.x += 40;
  const second = await optimize(request, source, [{ fromHex: '#1F1F1F', toHex: '#212021' }]);
  assert.equal(second.type, 'optimize-done', second.message);
  assert.equal(second.replacedPaints, 1);
  assert.equal(second.affectedNodes, 1);
  assert.deepEqual(second.appliedHexes, ['#1F1F1F']);
  assert.deepEqual(page.children.map(node => node.id), [source.id, copy.id]);
  assert.equal(copy.x, 330);
  assert.deepEqual(structuredClone(copy.fills[0].color), rgb(90, 89, 90));
  assert.deepEqual(structuredClone(copy.children[0].fills[0].gradientStops.map(stop => stop.color)), [
    { ...rgb(33, 32, 33), a: 0.55 }, { ...rgb(255, 255, 255), a: 1 }, { ...rgb(31, 31, 31), a: 0 },
  ]);
  assert.deepEqual(structuredClone(copy.children[1].fills), locked.fills);
  assert.deepEqual(structuredClone(copy.children[2].fills), hidden.fills);
  assert.deepEqual(structuredClone({ fills: source.fills, effects: layer.effects, layerFills: layer.fills }), before);
  assert.equal(source.fillStyleId, 'face-style');
  assert.equal(layer.effectStyleId, 'bound-shadow');
  assert.equal(log.undo, 2);
  assert.equal(log.notifications.length, 2);
  assert.deepEqual(log.lookups, []);
  assert.ok(select(copy).at(0).isGeneratedPreview);
});

test('V2 optimize · 两色批量直改只提交一次 Undo，锁定颜色继续可处理并保留无关富文本样式', async () => {
  const { page, add, request, log } = await initializedHarness();
  const source = add(page, 'FRAME');
  const rich = add(source, 'TEXT', {
    characters: 'ABC', fills: mixed, fillStyleId: mixed,
    segments: [
      { start: 0, end: 1, fills: [grayPaint(95)], fillStyleId: 'a' },
      { start: 1, end: 2, fills: [grayPaint(31)], fillStyleId: 'b' },
      { start: 2, end: 3, fills: [grayPaint(127)], fillStyleId: 'c' },
    ],
  });
  const restricted = add(source, 'RECTANGLE', { locked: true, fills: [grayPaint(31)] });
  const updated = await optimize(request, source, [
    { fromHex: '#5F5F5F', toHex: '#5A595A' },
    { fromHex: '#1F1F1F', toHex: '#212021' },
  ], false);
  assert.equal(updated.type, 'optimize-done', updated.message);
  assert.equal(updated.useCopy, false);
  assert.equal(updated.replacedPaints, 2);
  assert.equal(updated.affectedNodes, 1);
  assert.equal(updated.skippedNodes, 1);
  assert.equal(updated.partialNodes, 0);
  assert.deepEqual(updated.appliedHexes, ['#5F5F5F']);
  assert.equal(page.children.length, 1);
  assert.deepEqual(rich.segments.map(segment => segment.fillStyleId), ['', '', 'c']);
  assert.deepEqual(structuredClone(rich.segments.map(segment => segment.fills[0].color)), [
    rgb(90, 89, 90), rgb(33, 32, 33), rgb(127, 127, 127),
  ]);
  assert.deepEqual(restricted.fills, [grayPaint(31)]);
  assert.equal(log.fonts.length, 2);
  assert.equal(log.undo, 1);
});

test('V2 optimize · Auto Layout 的副本放在安全父级，保留继承的变量模式与原排列', async () => {
  const { page, add, request, log, variables, collections } = await initializedHarness();
  collections.set('theme', { id: 'theme' });
  variables.set('accent', { resolveForConsumer: target => ({ value: target.resolvedVariableModes.theme === 'dark'
    ? rgb(31, 31, 31) : rgb(95, 95, 95) }) });
  const unchanged = { ...grayPaint(95), boundVariables: { color: variableAlias('accent') } };
  const container = add(page, 'FRAME', { layoutMode: 'HORIZONTAL', x: 70, y: 21, width: 300, explicitVariableModes: { theme: 'dark' } });
  const source = add(container, 'FRAME', { width: 100, fills: [grayPaint(95), unchanged] });
  const sibling = add(container, 'FRAME', { width: 100, x: 130 });
  const changed = await optimize(request, source, [{ fromHex: '#5F5F5F', toHex: '#5A595A' }]);
  assert.equal(changed.type, 'optimize-done', changed.message);
  const copy = page.children.at(-1);
  assert.deepEqual(container.children.map(node => node.id), [source.id, sibling.id]);
  assert.equal(copy.parent, page);
  assert.deepEqual([copy.x, copy.y], [410, 21]);
  assert.deepEqual(structuredClone(copy.fills), [{ type: 'SOLID', color: rgb(90, 89, 90) }, unchanged]);
  assert.deepEqual(copy.resolvedVariableModes, { theme: 'dark' });
  assert.deepEqual(log.variableModes, [{ node: copy.id, collectionId: 'theme', modeId: 'dark' }]);
  assert.equal(log.undo, 1);
});

test('V2.3 opacity · 黑底三张 20% 卡片聚类，换色保留 Alpha 并解绑 Style 和 Variable', async () => {
  const { page, add, request, log, variables } = await initializedHarness();
  const source = add(page, 'FRAME', { name: '置顶提醒类型', fills: [grayPaint(0)] });
  const foreground = { type: 'SOLID', color: rgb(245, 213, 201), opacity: 0.2 };
  const plain = add(source, 'RECTANGLE', { name: '无绑定', fills: [foreground] });
  const styled = add(source, 'RECTANGLE', { name: '颜色样式', fills: [foreground], fillStyleId: 'notice-card-style' });
  const variablePaint = { ...grayPaint(113), opacity: 0.2, boundVariables: { color: variableAlias('notice-card') } };
  const bound = add(source, 'RECTANGLE', { name: '颜色变量', fills: [variablePaint] });
  const opaque = add(source, 'RECTANGLE', { name: '实色同色值', fills: [{ ...foreground, opacity: 1 }] });
  variables.set('notice-card', { resolveForConsumer: owner => {
    assert.equal(owner.id, bound.id);
    return { value: { ...foreground.color, a: 1 } };
  } });

  const initial = await scan(request, source);
  assert.equal(initial.type, 'scan-result', initial.message);
  assert.equal(initial.issues.length, 1);
  const [issue] = initial.issues;
  assert.equal(issue.issueKey, '#F5D5C9@20@#000000');
  assert.equal(issue.origOpacity, 0.2);
  assert.equal(issue.bgHex, '#000000');
  assert.equal(issue.displayOrigHex, '#312B28');
  assert.equal(issue.simHex, '#312829');
  assert.equal(issue.tintTag, '偏紫');
  assert.equal(issue.safeHex, '#F5DCCD');
  assert.equal(issue.safeOpacity, 0.2);
  assert.equal(issue.displaySafeHex, '#312C29');
  assert.equal(issue.layerCount, 3);
  assert.deepEqual(issue.nodeIds, [plain.id, styled.id, bound.id]);

  let styleUnlinked = false;
  const setFillStyleIdAsync = styled.setFillStyleIdAsync.bind(styled);
  styled.setFillStyleIdAsync = async value => {
    await setFillStyleIdAsync(value);
    if (value === '') styleUnlinked = true;
  };
  const fixed = await optimize(request, source, [replacementFor(issue)], false);
  assert.equal(fixed.type, 'optimize-done', fixed.message);
  assert.equal(fixed.affectedNodes, 3);
  assert.equal(fixed.replacedPaints, 3);
  assert.deepEqual(fixed.appliedHexes, [issue.issueKey]);
  const corrected = [{ type: 'SOLID', color: rgb(245, 220, 205), opacity: 0.2 }];
  for (const card of [plain, styled, bound]) assert.deepEqual(structuredClone(card.fills), corrected);
  assert.equal(styled.fillStyleId, '');
  assert.equal(styleUnlinked, true);
  assert.deepEqual(opaque.fills, [{ ...foreground, opacity: 1 }]);
  assert.equal(log.undo, 1);
  for (const mode of ['truncate', 'round']) {
    const after = await scan(request, source, mode);
    assert.equal(after.type, 'scan-result', after.message);
    // The unrelated opaque #F5D5C9 may be a problem under a different mode.
    assert.deepEqual(after.issues.filter(item => item.nodeIds.some(id => id !== opaque.id)), []);
  }
});

test('V2.3 opacity · 相同 20% 合成覆盖层级 Alpha、同层下方填充和描边，写入不改变原始 Alpha', async () => {
  const { page, add, request } = await initializedHarness();
  const black = grayPaint(0);
  const foreground = { type: 'SOLID', color: rgb(245, 213, 201) };
  const source = add(page, 'FRAME', { fills: [black] });
  const group = add(source, 'FRAME', { opacity: 0.5 });
  const nodeOnly = add(group, 'RECTANGLE', { opacity: 0.4, fills: [foreground] });
  const mixedAlpha = add(group, 'RECTANGLE', { fills: [{ ...foreground, opacity: 0.4 }] });
  const lightParent = add(source, 'FRAME', { fills: [grayPaint(255)] });
  const cover = add(lightParent, 'RECTANGLE', { fills: [black, { ...foreground, opacity: 0.2 }] });
  const stroke = add(lightParent, 'RECTANGLE', {
    fills: [black], strokes: [{ ...foreground, opacity: 0.2 }], strokeStyleId: 'notice-stroke',
  });
  const initial = await scan(request, source);
  assert.equal(initial.type, 'scan-result', initial.message);
  assert.equal(initial.issues.length, 1);
  const [issue] = initial.issues;
  assert.equal(issue.issueKey, '#F5D5C9@20@#000000');
  assert.deepEqual(issue.nodeIds, [nodeOnly.id, mixedAlpha.id, cover.id, stroke.id]);
  assert.equal(issue.safeOpacity, 0.2);
  const fixed = await optimize(request, source, [replacementFor(issue)], false);
  assert.equal(fixed.type, 'optimize-done', fixed.message);
  assert.deepEqual(fixed.appliedHexes, [issue.issueKey]);
  assert.equal(fixed.replacedPaints, 4);
  const fixedPaint = { type: 'SOLID', color: rgb(245, 220, 205) };
  assert.deepEqual(structuredClone(nodeOnly.fills), [fixedPaint]);
  assert.equal(nodeOnly.opacity, 0.4);
  assert.equal(group.opacity, 0.5);
  assert.deepEqual(structuredClone(mixedAlpha.fills), [{ ...fixedPaint, opacity: 0.4 }]);
  assert.deepEqual(structuredClone(cover.fills), [black, { ...fixedPaint, opacity: 0.2 }]);
  assert.deepEqual(structuredClone(stroke.strokes), [{ ...fixedPaint, opacity: 0.2 }]);
  assert.equal(stroke.strokeStyleId, '');
  const after = await scan(request, source);
  assert.equal(after.type, 'scan-result', after.message);
  assert.deepEqual(after.issues, []);
});

test('V2.3 opacity · 渐变底或图片底挡住黑色祖先，不产生同色半透明叠底匹配', async () => {
  const { page, add, request, log } = await initializedHarness();
  const originalPaint = { type: 'SOLID', color: rgb(245, 213, 201), opacity: 0.2 };
  const source = add(page, 'FRAME', { fills: [grayPaint(0)] });
  const gradient = linearGradient(
    { position: 0, color: { ...rgb(0, 0, 0), a: 1 } },
    { position: 1, color: { ...rgb(255, 255, 255), a: 1 } },
  );
  const image = { type: 'IMAGE', imageHash: 'background-image', scaleMode: 'FILL' };
  const gradientFrame = add(source, 'FRAME', { fills: [gradient] });
  const onGradient = add(gradientFrame, 'RECTANGLE', { fills: [originalPaint] });
  const imageFrame = add(source, 'FRAME', { fills: [image] });
  const onImage = add(imageFrame, 'RECTANGLE', { strokes: [originalPaint] });
  const sameStack = add(source, 'RECTANGLE', { fills: [image, originalPaint] });
  const grayOverlay = { ...grayPaint(31), opacity: 0.2 };
  const unknownGray = add(imageFrame, 'RECTANGLE', { fills: [grayOverlay] });
  const opaqueGray = add(source, 'RECTANGLE', { fills: [grayPaint(31)] });
  const known = add(source, 'RECTANGLE', { fills: [originalPaint] });
  const initial = await scan(request, source);
  assert.equal(initial.type, 'scan-result', initial.message);
  assert.equal(initial.hasGradient, true);
  const keys = new Map(initial.issues.map(issue => [issue.issueKey, issue.nodeIds]));
  assert.equal(keys.size, 2);
  assert.deepEqual(keys.get('#F5D5C9@20@#000000'), [known.id]);
  assert.deepEqual(keys.get('#1F1F1F'), [opaqueGray.id]);

  const fixed = await optimize(request, source, initial.issues.map(replacementFor), false);
  assert.equal(fixed.type, 'optimize-done', fixed.message);
  assert.equal(fixed.affectedNodes, 2);
  assert.deepEqual(new Set(fixed.appliedHexes), new Set(keys.keys()));
  assert.deepEqual(onGradient.fills, [originalPaint]);
  assert.deepEqual(onImage.strokes, [originalPaint]);
  assert.deepEqual(sameStack.fills, [image, originalPaint]);
  assert.deepEqual(unknownGray.fills, [grayOverlay]);
  assert.deepEqual(log.lookups, []);
  assert.deepEqual((await scan(request, source)).issues, []);
});

test('V2.3 opacity · 纯白 12% 的可写填充能接受推荐 Alpha，输出仍是半透明', async () => {
  const { page, add, request } = await initializedHarness();
  const source = add(page, 'FRAME', { fills: [grayPaint(0)] });
  const card = add(source, 'RECTANGLE', { fills: [{ ...grayPaint(255), opacity: 0.12 }] });
  const initial = await scan(request, source);
  assert.equal(initial.type, 'scan-result', initial.message);
  assert.equal(initial.issues.length, 1);
  const [issue] = initial.issues;
  assert.equal(issue.issueKey, '#FFFFFF@12@#000000');
  assert.equal(issue.displayOrigHex, '#1F1F1F');
  assert.equal(issue.tintTag, '偏绿');
  assert.ok(issue.safeOpacity > 0 && issue.safeOpacity < 1);
  const fixed = await optimize(request, source, [replacementFor(issue)], false);
  assert.equal(fixed.type, 'optimize-done', fixed.message);
  assert.equal(fixed.replacedPaints, 1);
  assert.deepEqual(fixed.appliedHexes, [issue.issueKey]);
  assert.equal(card.fills[0].opacity, issue.safeOpacity);
  for (const mode of ['truncate', 'round']) assert.deepEqual((await scan(request, source, mode)).issues, []);
});

test('V2.3 opacity · 受限图层返回首条失败原因并保留问题键', async () => {
  const { page, add, request } = await initializedHarness();
  const source = add(page, 'FRAME', { fills: [grayPaint(0)] });
  const fill = { type: 'SOLID', color: rgb(245, 213, 201), opacity: 0.2 };
  const blocked = add(source, 'RECTANGLE', { readonly: true, fillStyleId: 'restricted-style', fills: [fill] });
  const editable = add(source, 'RECTANGLE', { fills: [fill] });
  const initial = await scan(request, source);
  assert.equal(initial.type, 'scan-result', initial.message);
  assert.equal(initial.issues.length, 1);
  const [issue] = initial.issues;
  const fixed = await optimize(request, source, [replacementFor(issue)], false);
  assert.equal(fixed.type, 'optimize-done', fixed.message);
  assert.equal(fixed.skippedNodes, 1);
  assert.equal(fixed.affectedNodes, 1);
  assert.deepEqual(fixed.appliedHexes, []);
  assert.match(JSON.stringify(fixed.failure), /只读填充样式/);
  assert.deepEqual(blocked.fills, [fill]);
  assert.deepEqual(structuredClone(editable.fills), [{ ...fill, color: rgb(245, 220, 205) }]);
  const after = await scan(request, source);
  assert.deepEqual(after.issues.map(item => [item.issueKey, item.nodeIds]), [[issue.issueKey, [blocked.id]]]);
});

test('V2.3 opacity · 批次更改底色后不会沿用旧叠底推荐或把条目标为完成', async () => {
  const { page, add, request } = await initializedHarness();
  const backdrop = grayPaint(20);
  const foreground = { type: 'SOLID', color: rgb(245, 213, 201), opacity: 0.2 };
  const source = add(page, 'FRAME', { fills: [backdrop] });
  const nested = add(source, 'RECTANGLE', { fills: [foreground] });
  const stacked = add(source, 'RECTANGLE', { fills: [backdrop, foreground] });
  const initial = await scan(request, source);
  const overlay = initial.issues.find(issue => issue.issueKey === '#F5D5C9@20@#141414');
  assert.deepEqual(overlay.nodeIds, [nested.id, stacked.id]);

  const fixed = await optimize(request, source, initial.issues.map(replacementFor), false);
  assert.equal(fixed.replacedPaints, 2);
  assert.deepEqual(fixed.appliedHexes, ['#141414']);
  assert.deepEqual(structuredClone(source.fills[0]), grayPaint(16));
  assert.deepEqual(structuredClone(stacked.fills[0]), grayPaint(16));
  assert.deepEqual(nested.fills, [foreground]);
  assert.deepEqual(stacked.fills[1], foreground);
});

test('V2.2 · 首帧前等待 clientStorage 并把已保存的暗色和英文写入根元素', async () => {
  const reads = new Map();
  const sandbox = harness({
    getAsync: key => new Promise(resolve => { reads.set(key, resolve); }),
  }, panelHtml);
  assert.equal(sandbox.log.ui.length, 0);
  assert.deepEqual([...reads.keys()].sort(), ['rgb565-lang-v1', 'rgb565-theme-v1']);
  reads.get('rgb565-theme-v1')('dark');
  await tick();
  assert.equal(sandbox.log.ui.length, 0);
  reads.get('rgb565-lang-v1')('en');
  await sandbox.started;
  assert.equal(sandbox.log.ui.length, 1);
  const [html, options] = sandbox.log.ui[0];
  assert.match(html, /^<!doctype html>\s*<html lang="en" data-theme="dark" data-lang="en">/);
  assert.deepEqual(structuredClone(options), { width: 420, height: 652, themeColors: false });
  await sandbox.run([sandbox.add(sandbox.page, 'FRAME').id]);
  assert.match(sandbox.log.notifications.at(-1), /^Processed 1 frame · \d+ ms$/);
});

test('V2.2 · 一项存储读取失败时独立回退，系统语言就绪消息只更新当前会话', async () => {
  const writes = [];
  const storage = {
    getAsync: async key => { if (key.endsWith('theme-v1')) throw new Error('Unavailable'); return 'invalid-language'; },
    setAsync: async (...entry) => { writes.push(entry); },
  };
  const sandbox = await initializedHarness(storage, panelHtml);
  assert.match(sandbox.log.ui[0][0], /^<!doctype html>\s*<html lang="zh-CN" data-theme="light" data-lang="auto">/);
  sandbox.send({ type: 'ready', lang: 'en' });
  const source = sandbox.add(sandbox.page, 'FRAME');
  await sandbox.run([source.id]);
  assert.match(sandbox.log.notifications.at(-1), /^Processed 1 frame · \d+ ms$/);
  assert.deepEqual(writes, []);
  const failure = await sandbox.request({ type: 'scan-request', sourceId: 'missing', quantization: 'truncate' }, ['scan-error']);
  assert.deepEqual(failure.message, { zh: '请重新选择源画板', en: 'Select the source frame again' });
});

test('V2.2 · 主题和语言按到达顺序写入，写入异常后继续保存并在重启恢复', async () => {
  const values = new Map();
  const writes = [];
  const storage = {
    getAsync: async key => values.get(key),
    setAsync: (key, value) => new Promise((resolve, reject) => {
      writes.push({ key, value, reject, finish: () => { values.set(key, value); resolve(); } });
    }),
  };
  const sandbox = await initializedHarness(storage, panelHtml);
  sandbox.send({ type: 'save-theme', theme: 'light' });
  sandbox.send({ type: 'save-theme', theme: 'dark' });
  sandbox.send({ type: 'save-lang', lang: 'en' });
  sandbox.send({ type: 'save-lang', lang: 'auto' });
  await tick();
  assert.equal(writes.length, 1);
  assert.deepEqual([writes[0].key, writes[0].value], ['rgb565-theme-v1', 'light']);
  writes[0].reject(new Error('Storage unavailable'));
  await tick();
  assert.equal(writes.length, 2);
  assert.deepEqual([writes[1].key, writes[1].value], ['rgb565-theme-v1', 'dark']);
  writes[1].finish();
  await tick();
  assert.equal(writes.length, 3);
  assert.deepEqual([writes[2].key, writes[2].value], ['rgb565-lang-v1', 'en']);
  writes[2].finish();
  const reopened = await initializedHarness(storage, panelHtml);
  assert.match(reopened.log.ui[0][0], /^<!doctype html>\s*<html lang="en" data-theme="dark" data-lang="en">/);
});
