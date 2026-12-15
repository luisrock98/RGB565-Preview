const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { bilingual, detectLanguage, isLang, isTheme, messages, textFor, tintLabel } = require('../.test-build/i18n.cjs');
const { comparisonAction, previewConclusion } = require('../.test-build/preview.cjs');

test('V2.2 · 两份字典的键和类型对等，静态字符串与全部 DOM 翻译键完整', () => {
  function checkKeys(zh, en) {
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
    for (const [key, value] of Object.entries(zh)) {
      const translation = en[key];
      assert.equal(typeof translation, typeof value, key);
      if (typeof value === 'string') assert.ok(value.trim() && translation.trim(), key);
      else if (typeof value === 'object') checkKeys(value, translation);
    }
  }
  checkKeys(messages.zh, messages.en);
  const template = readFileSync('src/ui.template.html', 'utf8');
  const keys = Array.from(template.matchAll(/data-i18n(?:-label|-title)?="(\w+)"/g), ([, key]) => key);
  assert.ok(keys.length >= 45);
  for (const key of keys) {
    for (const lang of ['zh', 'en']) assert.equal(typeof messages[lang][key], 'string', lang + ': ' + key);
  }
});

test('V2.2 · 七种偏向在两种语言中均有明确映射', () => {
  const labels = { 偏绿: 'Green tint', 偏紫: 'Purple tint', 偏黄: 'Yellow tint', 偏蓝: 'Blue tint', 偏暗: 'Darker', 偏亮: 'Lighter', 轻偏色: 'Mild shift' };
  assert.deepEqual(Object.keys(messages.zh.tints), Object.keys(labels));
  for (const [tag, label] of Object.entries(labels)) {
    assert.equal(tintLabel(tag, 'zh'), tag);
    assert.equal(tintLabel(tag, 'en'), label);
  }
});

test('V2.2 · 首次打开时按系统语言匹配，保存值只接受明确的语言和主题', () => {
  for (const locale of ['zh-CN', 'zh-TW', 'ZH-hant', 'zh']) assert.equal(detectLanguage(locale), 'zh');
  for (const locale of ['en-US', 'ja-JP', '', undefined]) assert.equal(detectLanguage(locale), 'en');
  assert.equal(isLang('auto'), false);
  assert.ok(isLang('zh') && isLang('en'));
  assert.ok(isTheme('light') && isTheme('dark'));
  assert.equal(isTheme('system'), false);
});

test('V2.2 · 批量按钮、模式、结论与现有动态通知可以重新格式化为另一种语言', () => {
  const frame = { isGeneratedPreview: false, isOversized: false };
  assert.equal(comparisonAction([frame, frame], 'en').label, 'Generate 2 Previews');
  assert.equal(messages.en.modeValue(false, messages.en.noDither), 'Default · Off');
  assert.equal(previewConclusion([], 'low', false, 'none', 'en').text, 'No visible color shift — ready to ship');
  const issues = [{ tintTag: '偏黄' }, { tintTag: '偏绿' }];
  const { text, detail } = previewConclusion(issues, 'medium', false, 'none', 'en');
  assert.equal(text + detail, '2 color shifts found (Yellow tint · Green tint)');
  assert.equal(previewConclusion(issues, 'high', true, 'none', 'en').text, 'Gradient banding + 2 color shifts');
  const status = bilingual(copy => copy.optimizeToast(2, 3));
  assert.equal(textFor(status, 'zh'), '已在 2 个图层替换 3 处颜色');
  assert.equal(textFor(status, 'en'), 'Replaced 3 colors in 2 layers');
  assert.equal(textFor('Unexpected error', 'en'), 'Unexpected error');
});

test('V2.4 · 模拟方式检查器的短文案和优化完成态完整覆盖中英文', () => {
  const { zh, en } = messages;
  assert.equal(zh.modeLabel, '模拟方式');
  assert.equal(zh.modeValue(false, zh.noDither), '真机默认 · 无抖动');
  assert.equal(zh.modeValue(true, zh.floyd), '四舍五入 · 柔化');
  assert.equal(zh.allOptimized, '本页问题色已全部优化');
  assert.equal(en.modeLabel, 'Simulation');
  assert.equal(en.modeValue(true, en.bayer), 'Round · Bayer');
  assert.equal(en.allOptimized, 'All colors optimized');
});
