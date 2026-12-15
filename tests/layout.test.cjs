const test = require('node:test');
const assert = require('node:assert/strict');
const { placeRight, placementAncestor, outputName, previewScale } = require('../.test-build/layout.cjs');

test('FG-02 · 默认右侧 40 px 对齐并按同一行避让已有输出', () => {
  const source = { x: -50, y: 30, width: 466, height: 466 };
  const expected = { x: 456, y: 30, width: 466, height: 466 };
  assert.deepEqual(placeRight(source, source, []), expected);
  const occupied = [expected, { ...expected, x: 1500 }, { ...expected, x: 962, y: 520 }];
  assert.deepEqual(placeRight(source, source, occupied), { ...expected, x: 962 });
  assert.equal(outputName('圆屏', 'preview'), '圆屏 [RGB565]');
  assert.equal(outputName('圆屏', 'heatmap'), '圆屏 [RGB565 色差图]');
  assert.equal(outputName('圆屏', 'layer-copy'), '圆屏 [RGB565 图层]');
});

test('FG-03 · 保留自由父容器，横向、纵向与 Grid Auto Layout 回退 PAGE', () => {
  const frame = { type: 'FRAME', layoutMode: 'NONE' };
  const page = { type: 'PAGE' };
  assert.deepEqual(placementAncestor([page]), { parentIndex: 0, anchorIndex: -1 });
  assert.deepEqual(placementAncestor([{ type: 'SECTION' }, page]), { parentIndex: 0, anchorIndex: -1 });
  assert.deepEqual(placementAncestor([frame, page]), { parentIndex: 0, anchorIndex: -1 });
  for (const layoutMode of ['HORIZONTAL', 'VERTICAL', 'GRID']) {
    const auto = { type: 'FRAME', layoutMode };
    assert.deepEqual(placementAncestor([auto, page]), { parentIndex: 1, anchorIndex: 0 });
    assert.deepEqual(placementAncestor([frame, auto, { type: 'SECTION' }, page]), { parentIndex: 3, anchorIndex: 2 });
  }
});

test('V2.5 · 长页以 1× 导出，单边和总像素上限各自生效', () => {
  assert.equal(previewScale(466, 466), 1);
  assert.equal(previewScale(2000, 2000), 1);
  assert.equal(previewScale(390, 3193), 1);
  assert.equal(previewScale(4096, 10), 1);
  for (const [w, h] of [[4097, 10], [2001, 2001], [13000, 90], [4096, 4096], [10, 4096.1]]) {
    const scale = previewScale(w, h);
    assert.ok(scale > 0 && scale < 1);
    assert.ok(Math.ceil(w * scale) <= 4096 && Math.ceil(h * scale) <= 4096);
    assert.ok(Math.ceil(w * scale) * Math.ceil(h * scale) <= 4_000_000);
  }
});
