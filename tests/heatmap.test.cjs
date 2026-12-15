const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { convertRgbaBufferToRgb565 } = require('../.test-build/rgb565.cjs');
const { analyzeAndRenderHeatmap, deltaE76, srgbToLab, heatmapBand, rateRisk } = require('../.test-build/heatmap.cjs');

test('ALG-06 · D65 红色色度、相同像素、全透明画板', () => {
  const lab = srgbToLab(255, 0, 0);
  assert.ok(Math.abs(lab.l - 53.2408) < 0.001);
  assert.ok(Math.abs(lab.a - 80.0925) < 0.001);
  assert.ok(Math.abs(lab.b - 67.2032) < 0.001);
  assert.ok(Math.abs(deltaE76(srgbToLab(255, 255, 255), srgbToLab(0, 0, 0)) - 100) < 0.001);
  const safe = Uint8ClampedArray.of(132, 130, 132, 128);
  const same = analyzeAndRenderHeatmap(safe, convertRgbaBufferToRgb565(safe, 1, 1), 1, 1);
  assert.equal(same.metrics.avgDeltaE, 0);
  assert.equal(same.metrics.maxDeltaE, 0);
  assert.equal(same.metrics.riskLevel, 'low');
  assert.deepEqual(Array.from(same.heatmapRgba), [37, 37, 37, 128]);
  const invisible = Uint8ClampedArray.of(200, 5, 120, 0);
  const transparent = analyzeAndRenderHeatmap(invisible, safe, 1, 1);
  assert.deepEqual(transparent.metrics, {
    totalOpaquePixels: 0, avgDeltaE: 0, maxDeltaE: 0, noticeableRatio: 0, highRiskRatio: 0, riskLevel: 'low', worstPixel: null,
  });
  assert.deepEqual(Array.from(transparent.heatmapRgba), [0, 0, 0, 0]);
});

test('ALG-06 · 暗灰偏绿样本的 ΔE 数值、最差像素坐标和黄色叠层', () => {
  const source = Uint8ClampedArray.of(0, 0, 0, 255, 255, 180, 20, 0, 16, 16, 16, 255, 20, 20, 20, 91);
  const converted = convertRgbaBufferToRgb565(source, 2, 2);
  const { metrics, heatmapRgba } = analyzeAndRenderHeatmap(source, converted, 2, 2);
  assert.equal(metrics.totalOpaquePixels, 3);
  assert.ok(Math.abs(metrics.maxDeltaE - 2.97918637) < 0.000001);
  assert.ok(Math.abs(metrics.avgDeltaE - metrics.maxDeltaE / 3) < 0.000001);
  assert.deepEqual(metrics.worstPixel, { x: 1, y: 1, deltaE: metrics.maxDeltaE, originalHex: '#141414', convertedHex: '#101410', hex565: '0x10A2' });
  assert.deepEqual(Array.from(heatmapRgba.slice(-4)), [140, 115, 14, 91]);
  const single = analyzeAndRenderHeatmap(source.slice(-4), converted.slice(-4), 1, 1);
  assert.equal(single.metrics.riskLevel, 'medium');
});

test('ALG-06 · 色带阈值及高风险像素占比', () => {
  const levels = [0, 1.9999, 2, 4.4999, 4.5, 7.4999, 7.5, 11].map(value => heatmapBand(value).minimum);
  assert.deepEqual(levels, [0, 0, 2, 2, 4.5, 4.5, 7.5, 7.5]);
  const original = Uint8ClampedArray.of(0, 0, 0, 255, 0, 0, 0, 90, 0, 0, 0, 0);
  const converted = Uint8ClampedArray.of(16, 16, 16, 255, 255, 255, 255, 90, 255, 255, 255, 0);
  const { metrics, heatmapRgba } = analyzeAndRenderHeatmap(original, converted, 3, 1);
  assert.equal(metrics.noticeableRatio, 1);
  assert.equal(metrics.highRiskRatio, 0.5);
  assert.equal(metrics.riskLevel, 'high');
  assert.deepEqual(Array.from(heatmapRgba), [188, 110, 45, 255, 215, 61, 61, 90, 0, 0, 0, 0]);
});

test('ALG-06 · 整页评级 OR 条件包含阈值本身，高风险优先', () => {
  const values = { avgDeltaE: 2.199, maxDeltaE: 5.999, noticeableRatio: 0.0199, highRiskRatio: 0 };
  assert.equal(rateRisk(values), 'low');
  for (const update of [{ noticeableRatio: 0.02 }, { avgDeltaE: 2.2 }, { maxDeltaE: 6 }]) {
    assert.equal(rateRisk({ ...values, ...update }), 'medium');
  }
  for (const update of [{ noticeableRatio: 0.10 }, { highRiskRatio: 0.01 }, { maxDeltaE: 10 }]) {
    assert.equal(rateRisk({ ...values, ...update }), 'high');
  }
});

test('P1-5 · 标量热循环与 Lab 参考函数返回相同的色差、分档和像素值', () => {
  const width = 257;
  const original = new Uint8ClampedArray(width * 4);
  for (let p = 0; p < width; p++) {
    original.set([p % 256, (p * 31) % 256, (p * 71) % 256, p % 9 === 0 ? 0 : 19 + p % 237], p * 4);
  }
  for (const dither of ['none', 'floyd-steinberg', 'bayer4x4']) {
    const converted = convertRgbaBufferToRgb565(original, width, 1, { quantization: 'truncate', dither });
    const deltas = [];
    const expected = new Uint8ClampedArray(original.length);
    for (let i = 0; i < expected.length; i += 4) {
      const [r, g, b, alpha] = original.subarray(i, i + 4);
      if (!alpha) continue;
      const delta = deltaE76(srgbToLab(r, g, b), srgbToLab(...converted.subarray(i, i + 3)));
      deltas.push(delta);
      const band = heatmapBand(delta);
      const base = (0.2126 * r + 0.7152 * g + 0.0722 * b) * 0.28 * (1 - band.alpha);
      expected.set([...band.color.map(value => base + value * band.alpha), alpha], i);
    }
    const { heatmapRgba, metrics } = analyzeAndRenderHeatmap(original, converted, width, 1);
    assert.deepEqual(heatmapRgba, expected);
    assert.equal(metrics.totalOpaquePixels, deltas.length);
    assert.equal(metrics.maxDeltaE, Math.max(...deltas));
    assert.equal(metrics.avgDeltaE, deltas.reduce((sum, n) => sum + n, 0) / deltas.length);
    assert.equal(metrics.noticeableRatio, deltas.filter(delta => delta >= 4.5).length / deltas.length);
    assert.equal(metrics.highRiskRatio, deltas.filter(delta => delta >= 7.5).length / deltas.length);
  }
});

test('FG-07 · 466×466 转换和完整热力图分析每种抖动均低于 100 ms', t => {
  const width = 466, height = 466;
  const source = new Uint8ClampedArray(width * height * 4);
  let seed = 148349;
  for (let i = 0; i < source.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    source[i] = i % 4 === 3 ? 255 : seed >>> 24;
  }
  const warmup = source.subarray(0, 8 * 8 * 4);
  for (const dither of ['none', 'floyd-steinberg', 'bayer4x4']) {
    const options = { quantization: 'truncate', dither };
    analyzeAndRenderHeatmap(warmup, convertRgbaBufferToRgb565(warmup, 8, 8, options), 8, 8);
    const start = performance.now();
    const converted = convertRgbaBufferToRgb565(source, width, height, options);
    const { metrics } = analyzeAndRenderHeatmap(source, converted, width, height);
    const ms = performance.now() - start;
    t.diagnostic(dither + ' ' + ms.toFixed(2) + ' ms');
    assert.equal(metrics.totalOpaquePixels, width * height);
    assert.ok(ms < 100, dither + ' ' + ms.toFixed(2) + ' ms');
  }
});
