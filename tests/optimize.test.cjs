const assert = require('node:assert/strict');
const test = require('node:test');
const { srgbToLab, deltaE76 } = require('../.test-build/heatmap.cjs');
const { expandChannel, quantizeChannel, rgb888ToRgb565Pixel } = require('../.test-build/rgb565.cjs');
const {
  classifyTint, recommendSafeRgb565, diagnoseColor, buildColorIssues,
  compositeOver, recommendOpacitySafeColor, colorIssueKey,
} = require('../.test-build/optimize.cjs');

function channels(hex) {
  return [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map(channel => parseInt(channel, 16));
}

function rgb(hex) {
  const [r, g, b] = channels(hex);
  return { r, g, b };
}

function chroma(lab) {
  return Math.hypot(lab.a, lab.b);
}

function assertFixedPoint(rgb) {
  const original = srgbToLab(...rgb);
  for (const mode of ['truncate', 'round']) {
    const output = rgb888ToRgb565Pixel(...rgb, mode);
    assert.deepEqual([output.r, output.g, output.b], rgb);
    assert.equal(deltaE76(original, srgbToLab(output.r, output.g, output.b)), 0);
  }
}

test('偏色分类遵守红绿优先级、色调阈值和明度阈值', () => {
  const original = { l: 50, a: 0, b: 0 };
  const examples = [
    [{ l: 50, a: -1.6, b: 0 }, '偏绿'],
    [{ l: 50, a: 1.6, b: 0 }, '偏紫'],
    [{ l: 50, a: -1.7, b: 2 }, '偏绿'],
    [{ l: 50, a: 1.7, b: -2 }, '偏紫'],
    [{ l: 44, a: 1.69, b: 2 }, '偏黄'],
    [{ l: 56, a: -1.69, b: -2 }, '偏蓝'],
    [{ l: 48.19, a: 0, b: 0 }, '偏暗'],
    [{ l: 51.81, a: 0, b: 0 }, '偏亮'],
    [{ l: 49, a: 1.59, b: -1.99 }, '轻偏色'],
  ];
  for (const [simulated, expected] of examples) assert.equal(classifyTint(original, simulated), expected);
});

test('手表近中性灰的色偏方向与模式匹配，推荐色显著降低色度', () => {
  const examples = [
    ['#5F5F5F', 'round', '#635D63', '偏紫', '#5A595A'],
    ['#5F5F5F', 'truncate', '#5A5D5A', '偏绿', '#5A595A'],
    ['#1F1F1F', 'truncate', '#181C18', '偏绿', '#212021'],
    ['#2C2C2E', 'round', '#292C31', '偏蓝', '#292829'],
    ['#2C2C2E', 'truncate', '#292C29', '偏绿', '#292829'],
  ];
  for (const [hex, mode, simHex, tintTag, safeHex] of examples) {
    const rgb = channels(hex);
    const diagnosis = diagnoseColor(...rgb, mode);
    const safety = recommendSafeRgb565(...rgb);
    const original = srgbToLab(...rgb);
    const simulated = srgbToLab(...channels(simHex));
    const recommended = srgbToLab(safety.r, safety.g, safety.b);
    assert.deepEqual(diagnosis, { origHex: hex, simHex, safeHex, safeHex565: safety.hex565,
      deltaE: deltaE76(original, simulated), tintTag, isProblem: true });
    assert.equal(safety.hex888, safeHex);
    assert.equal(safety.deltaE, deltaE76(original, recommended));
    assert.ok(chroma(recommended) < chroma(simulated) * 0.45);
    assertFixedPoint([safety.r, safety.g, safety.b]);
  }
});

test('RGB565 网格中的颜色在两种模式下均不会误报', () => {
  for (const hex of ['#000000', '#FFFFFF', '#181818', '#5A595A', '#00FF00', '#FF00FF']) {
    for (const mode of ['truncate', 'round']) {
      const diagnosis = diagnoseColor(...channels(hex), mode);
      assert.equal(diagnosis.origHex, hex);
      assert.equal(diagnosis.simHex, hex);
      assert.equal(diagnosis.deltaE, 0);
      assert.equal(diagnosis.isProblem, false);
    }
  }
});

test('近中性灰在 ΔE 低于阈值时仍按模拟色度识别，有彩色应按 ΔE 筛选', () => {
  const neutral = diagnoseColor(0, 2, 8, 'truncate');
  assert.ok(neutral.deltaE < 1.8);
  assert.ok(chroma(srgbToLab(0, 2, 8)) < 2.5);
  assert.ok(chroma(srgbToLab(...channels(neutral.simHex))) >= 1.8);
  assert.equal(neutral.isProblem, true);

  const saturated = diagnoseColor(0, 0, 9, 'truncate');
  assert.ok(saturated.deltaE < 1.8);
  assert.ok(chroma(srgbToLab(0, 0, 9)) >= 2.5);
  assert.equal(saturated.isProblem, false);

  const mildGray = diagnoseColor(...channels('#1F1F1F'), 'round');
  assert.ok(chroma(srgbToLab(...channels(mildGray.simHex))) < 1.8);
  assert.equal(mildGray.isProblem, false);
});

test('有彩色与色域边缘推荐选取局部网格中的最小分数', () => {
  for (const hex of ['#FA0241', '#03FD23', '#0A18FE', '#FEC201']) {
    const rgb = channels(hex);
    const original = srgbToLab(...rgb);
    const recommended = recommendSafeRgb565(...rgb);
    const components = [recommended.r, recommended.g, recommended.b];
    const weight = [5, 6, 5];
    const centers = rgb.map((value, index) => quantizeChannel(value, weight[index], 'round'));
    const selected = components.map((value, index) => quantizeChannel(value, weight[index], 'round'));
    const radius = [2, 3, 2];
    assert.ok(selected.every((value, index) => Math.abs(value - centers[index]) <= radius[index]));
    assertFixedPoint(components);

    const score = (r5, g6, b5) => {
      const candidate = srgbToLab(expandChannel(r5, 5), expandChannel(g6, 6), expandChannel(b5, 5));
      return deltaE76(original, candidate) + Math.abs(chroma(candidate) - chroma(original)) * 0.25;
    };
    const selectedScore = score(...selected);
    for (let r5 = Math.max(0, centers[0] - 2); r5 <= Math.min(31, centers[0] + 2); r5++) {
      for (let g6 = Math.max(0, centers[1] - 3); g6 <= Math.min(63, centers[1] + 3); g6++) {
        for (let b5 = Math.max(0, centers[2] - 2); b5 <= Math.min(31, centers[2] + 2); b5++) {
          assert.ok(score(r5, g6, b5) >= selectedScore);
        }
      }
    }
  }
});

test('同色跨图层聚类去重，按 ΔE 和图层数量依次排序', () => {
  const usage = (origHex, nodeIds) => {
    const [r, g, b] = channels(origHex);
    return { origHex, r, g, b, nodeIds };
  };
  const rows = [
    usage('#000107', ['少量']),
    usage('#000507', ['同层', '同层', '另一层']),
    usage('#5F5F5F', ['第一层', '第一层']),
    usage('#1F1F1F', ['高风险']),
    usage('#5f5f5f', ['第一层', '第二层', '第三层']),
    usage('#000000', ['安全']),
  ];
  const issues = buildColorIssues(rows, 'truncate');
  assert.deepEqual(issues.map(issue => issue.origHex), ['#1F1F1F', '#5F5F5F', '#000507', '#000107']);
  assert.deepEqual(issues[1].nodeIds, ['第一层', '第二层', '第三层']);
  assert.equal(issues[1].layerCount, 3);
  assert.equal(issues[2].deltaE, issues[3].deltaE);
  assert.equal(issues[2].layerCount, 2);
  assert.equal(issues[3].layerCount, 1);
  assert.ok(issues[0].deltaE > issues[1].deltaE && issues[1].deltaE > issues[2].deltaE);
  assert.equal(Object.hasOwnProperty.call(issues[0], 'isProblem'), false);
});

test('20% 提醒卡片按实际叠底色诊断偏紫，反推前景保持原不透明度', () => {
  const foreground = rgb('#F5D5C9');
  const background = rgb('#000000');
  assert.equal(diagnoseColor(...channels('#F5D5C9'), 'truncate').isProblem, false);
  assert.deepEqual(compositeOver(foreground, background, 0.2), rgb('#312B28'));
  assert.deepEqual(compositeOver(foreground, background, -1), background);
  assert.deepEqual(compositeOver(foreground, background, 2), foreground);

  const recommendation = recommendOpacitySafeColor(foreground, 0.2, background, 'truncate');
  assert.equal(recommendation.isProblem, true);
  assert.equal(recommendation.displayOrigHex, '#312B28');
  assert.equal(recommendation.simHex, '#312829');
  assert.equal(recommendation.tintTag, '偏紫');
  assert.equal(recommendation.deltaE.toFixed(2), '3.21');
  assert.equal(recommendation.toHex, '#F5DCCD');
  assert.equal(recommendation.safeHex, '#F5DCCD');
  assert.equal(recommendation.toOpacity, 0.2);
  assert.equal(recommendation.safeOpacity, 0.2);
  assert.equal(recommendation.displaySafeHex, '#312C29');
  const recomposed = compositeOver(rgb(recommendation.toHex), background, recommendation.toOpacity);
  assert.deepEqual(recomposed, rgb('#312C29'));
  assertFixedPoint([recomposed.r, recomposed.g, recomposed.b]);
  const rounding = recommendOpacitySafeColor(foreground, 0.2, background, 'round');
  assert.equal(rounding.isProblem, false);
  assert.equal(rounding.displaySafeHex, '#312C29');
});

test('12% 半透明白色辨识为偏绿，优先微调填充不透明度并保留节点不透明度', () => {
  const foreground = rgb('#FFFFFF');
  const background = rgb('#000000');
  const recommendation = recommendOpacitySafeColor(foreground, 0.12, background, 'truncate');
  assert.equal(recommendation.isProblem, true);
  assert.equal(recommendation.displayOrigHex, '#1F1F1F');
  assert.equal(recommendation.simHex, '#181C18');
  assert.equal(recommendation.tintTag, '偏绿');
  assert.equal(recommendation.toOpacity, 0.13);
  assert.equal(recommendation.displaySafeHex, '#212021');
  const retained = recommendOpacitySafeColor(foreground, 0.12, background, 'truncate', 'node');
  assert.equal(retained.toOpacity, 0.12);
  assert.equal(retained.displaySafeHex, '#181818');
  const original = srgbToLab(...channels(recommendation.displayOrigHex));
  assert.ok(deltaE76(original, srgbToLab(...channels(recommendation.displaySafeHex)))
    < deltaE76(original, srgbToLab(...channels(retained.displaySafeHex))));
  for (const safe of [recommendation, retained]) {
    const displayed = compositeOver(rgb(safe.toHex), background, safe.toOpacity);
    assert.deepEqual(displayed, rgb(safe.displaySafeHex));
    assertFixedPoint([displayed.r, displayed.g, displayed.b]);
  }
});

test('同色按前景、不透明度与背景独立聚类，节点不透明度约束优先', () => {
  const usage = (hex, nodeIds, opacity, bg, opacityTarget) => ({
    ...rgb(hex), origHex: hex, nodeIds, opacity, bg: bg ? rgb(bg) : undefined, opacityTarget,
  });
  const foreground = '#F5D5C9';
  const original = usage(foreground, ['solid'], 1);
  const first = usage(foreground, ['one', 'one'], 0.2, '#000000', 'paint');
  const second = usage(foreground, ['two'], 0.2, '#000000', 'node');
  const differentBg = usage(foreground, ['three'], 0.2, '#050505', 'paint');
  assert.equal(colorIssueKey('#f5d5c9', 1, '#000000'), '#F5D5C9');
  assert.equal(colorIssueKey('#f5d5c9', 0.2, '#000000'), '#F5D5C9@20@#000000');
  assert.equal(colorIssueKey('#ffffff', 0.12, '#0a0a0a'), '#FFFFFF@12@#0A0A0A');

  const truncation = buildColorIssues([original, first, second], 'truncate');
  assert.deepEqual(truncation.map(issue => [issue.issueKey, issue.nodeIds, issue.layerCount]),
    [['#F5D5C9@20@#000000', ['one', 'two'], 2]]);
  const rounding = buildColorIssues([original, first, differentBg], 'round');
  assert.deepEqual(rounding.map(issue => issue.issueKey).sort(), ['#F5D5C9', '#F5D5C9@20@#050505']);
  const solid = rounding.find(issue => issue.issueKey === foreground);
  assert.equal(solid.displayOrigHex, solid.origHex);
  assert.equal(solid.displaySafeHex, solid.safeHex);
  const [mixed] = buildColorIssues([
    usage('#FFFFFF', ['paint'], 0.12, '#000000', 'paint'), usage('#FFFFFF', ['node'], 0.12, '#000000', 'node'),
  ], 'truncate');
  assert.equal(mixed.safeOpacity, 0.12);
  assert.equal(mixed.layerCount, 2);
});
