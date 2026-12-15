const test = require('node:test');
const assert = require('node:assert/strict');
const {
  quantizeChannel, expandChannel, rgb888ToRgb565Pixel, convertNormalizedRgbToRgb565, convertRgbaBufferToRgb565,
} = require('../.test-build/rgb565.cjs');

const ditherModes = ['none', 'floyd-steinberg', 'bayer4x4'];

test('ALG-01 · R/B 各 32 阶，G 独立 64 阶，最低绿位有效', () => {
  for (const mode of ['truncate', 'round']) {
    const levels = Array.from({ length: 256 }, (_, value) => rgb888ToRgb565Pixel(value, value, value, mode));
    assert.equal(new Set(levels.map(color => color.r)).size, 32);
    assert.equal(new Set(levels.map(color => color.g)).size, 64);
    assert.equal(new Set(levels.map(color => color.b)).size, 32);
  }
  assert.equal(rgb888ToRgb565Pixel(0, 4, 0).hex565, '0x0020');
  assert.equal(rgb888ToRgb565Pixel(0, 12, 0).hex565, '0x0060');
});

test('ALG-02 · 纯色端点与大写 Hex，逐阶验证高位回填', () => {
  const cases = [
    [[0, 0, 0], '0x0000', '#000000'], [[255, 255, 255], '0xFFFF', '#FFFFFF'],
    [[255, 0, 0], '0xF800', '#FF0000'], [[0, 255, 0], '0x07E0', '#00FF00'], [[0, 0, 255], '0x001F', '#0000FF'],
  ];
  for (const [rgb, hex565, hex888] of cases) {
    for (const mode of ['truncate', 'round']) {
      const { r, g, b, ...encoded } = rgb888ToRgb565Pixel(...rgb, mode);
      assert.deepEqual([r, g, b], rgb);
      assert.equal(encoded.hex565, hex565);
      assert.equal(encoded.hex888, hex888);
    }
  }
  for (const bits of [5, 6]) {
    for (let value = 0; value < 1 << bits; value++) {
      const expanded = expandChannel(value, bits);
      assert.equal(expanded, bits === 5 ? (value << 3) | (value >> 2) : (value << 2) | (value >> 4));
      assert.equal(quantizeChannel(expanded, bits, 'truncate'), value);
    }
  }
});

test('ALG-03 · (7,3,7) 的截断和四舍五入不同', () => {
  assert.equal(rgb888ToRgb565Pixel(7, 3, 7).hex888, '#000000');
  const rounded = rgb888ToRgb565Pixel(7, 3, 7, 'round');
  assert.equal(rounded.hex888, '#080408');
  assert.equal(rounded.hex565, '0x0821');
});

test('ALG-04 · 256×32 深灰渐变抖动降低列平均误差，保留 RGB565 合法色', () => {
  const width = 256, height = 32;
  const original = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < original.length; i += 4) {
    const value = Math.round(54 + ((i / 4) % width) / 255 * 26);
    original.set([value, value, value, 255], i);
  }
  const checkGradient = data => {
    let error = 0, dithered = 0;
    for (let x = 0; x < width; x++) {
      const column = new Set();
      let r = 0, g = 0, b = 0;
      for (let y = 0; y < height; y++) {
        const i = (y * width + x) * 4;
        const [red, green, blue] = data.subarray(i, i + 3);
        r += red; g += green; b += blue;
        column.add(red);
        assert.equal(quantizeChannel(red, 5, 'truncate'), quantizeChannel(red, 5, 'round'));
        assert.equal(red, expandChannel(red >> 3, 5));
        assert.equal(green, expandChannel(green >> 2, 6));
        assert.equal(blue, expandChannel(blue >> 3, 5));
      }
      const expected = original[x * 4];
      error += Math.abs(r / height - expected) + Math.abs(g / height - expected) + Math.abs(b / height - expected);
      if (column.size > 1) dithered++;
    }
    return { error, dithered };
  };
  for (const quantization of ['truncate', 'round']) {
    const baseline = checkGradient(convertRgbaBufferToRgb565(original, width, height, { quantization, dither: 'none' }));
    assert.equal(baseline.dithered, 0);
    for (const dither of ditherModes.slice(1)) {
      const result = checkGradient(convertRgbaBufferToRgb565(original, width, height, { quantization, dither }));
      assert.ok(result.error < baseline.error, quantization + ' ' + dither);
      assert.ok(result.dithered > width / 3);
    }
  }
});

test('ALG-04 · Bayer 每个阈值遵循矩阵与各通道步长', () => {
  const matrix = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const source = new Uint8ClampedArray(Array.from({ length: 16 }, () => [8, 4, 8, 127]).flat());
  const result = convertRgbaBufferToRgb565(source, 4, 4, { quantization: 'truncate', dither: 'bayer4x4' });
  assert.deepEqual(Array.from(result), matrix.flatMap(t => t < 8 ? [0, 0, 0, 127] : [8, 4, 8, 127]));
});

test('ALG-05 · 透明圆角、半透明边缘、输入数组均完整保留', () => {
  const width = 9;
  const original = new Uint8ClampedArray(width * width * 4);
  const alternate = new Uint8ClampedArray(original.length);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const radius = Math.hypot(x - 4, y - 4);
      const alpha = radius > 4.5 ? 0 : radius > 3.5 ? 89 : 255;
      original.set([127, 126, 125, alpha], i);
      alternate.set(alpha ? [127, 126, 125, alpha] : [0, 255, 0, 0], i);
    }
  }
  const snapshot = original.slice();
  for (const dither of ditherModes) {
    const result = convertRgbaBufferToRgb565(original, width, width, { quantization: 'truncate', dither });
    const changedInvisible = convertRgbaBufferToRgb565(alternate, width, width, { quantization: 'truncate', dither });
    assert.notEqual(result, original);
    assert.deepEqual(original, snapshot);
    for (let i = 0; i < result.length; i += 4) {
      assert.equal(result[i + 3], original[i + 3]);
      assert.deepEqual(result.subarray(i, i + 4), (original[i + 3] ? changedInvisible : original).subarray(i, i + 4));
    }
  }
});

test('ALG-05 · Floyd-Steinberg 跳过透明邻域并按 7/16 扩散到可见邻域', () => {
  const source = Uint8ClampedArray.of(7, 3, 7, 255, 0, 0, 0, 0, 6, 3, 6, 128, 6, 3, 6, 255);
  const result = convertRgbaBufferToRgb565(source, 4, 1, { quantization: 'truncate', dither: 'floyd-steinberg' });
  assert.deepEqual(Array.from(result), [0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 128, 8, 4, 8, 255]);
});

test('ALG-07 · 归一化先取整，保持通道范围且仅返回 RGB', () => {
  const rgb = convertNormalizedRgbToRgb565({ r: 0.5, g: 0.5, b: 0.5, a: 0.2 });
  assert.deepEqual(rgb, { r: 132 / 255, g: 130 / 255, b: 132 / 255 });
  assert.deepEqual(convertNormalizedRgbToRgb565({ r: -0.01, g: 1.1, b: 7.5 / 255 }), { r: 0, g: 1, b: 8 / 255 });
  assert.throws(() => convertRgbaBufferToRgb565(Uint8ClampedArray.of(255), 1, 1), RangeError);
});
