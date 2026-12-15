import type { TintTag } from './optimize';

export type Lang = 'zh' | 'en';
export type Theme = 'light' | 'dark';
export type BilingualText = Record<Lang, string>;
export type MessageText = string | BilingualText;

const zh = {
  title: 'RGB565 预览助手', switchLanguage: 'English', switchLanguageLabel: '切换到英文',
  darkMode: '切换到深色模式', lightMode: '切换到浅色模式', preferences: '语言与主题',
  workMode: '工作模式', compare: '看差异', optimize: '去优化',
  previous: '上一页', next: '下一页', refresh: '刷新', refreshLabel: '刷新原稿和问题色',
  noFrame: '未选择画板', previewView: '预览视图', preview: '真机效果', split: '滑块对比', heatmap: '偏色分布',
  background: '预览底色', darkBackground: '暗室底', lightBackground: '亮色底', checkerBackground: '棋盘格',
  imagePreview: '图像预览', original: '原稿', simulated: 'RGB565 真机图', splitHandle: '对比分割线',
  originalTag: '原稿 888', simulatedTag: '真机 565', heatmapLegend: '偏色分布图例',
  safe: '正常', mild: '轻微', noticeable: '明显', high: '严重', hold: '按住看原稿', zoom: '预览缩放', fit: '适应',
  fitWidth: '适宽', fitHeight: '适高', minimap: '画面导航缩略图',
  settings: '模拟参数设置', done: '完成', quantize: '取色规则', truncate: '截断（真机）', round: '四舍五入',
  dither: '渐变抖动', off: '关闭', floyd: '柔化', bayer: '网点',
  modeLabel: '模拟方式',
  modeValue: (round: boolean, dither: string) => (round ? '四舍五入' : '真机默认') + ' · ' + dither,
  noDither: '无抖动', pickFrame: '在画布上选中一个手表页面', loadingPreview: '正在预览…',
  inspectFrame: '选中画板即可检查偏色', checking: '正在检查偏色…',
  noShift: '几乎无肉眼偏色，可直接出图',
  shifts: (n: number, tags: string) => ({ text: '发现 ' + n + ' 处易偏色', detail: '（' + tags + '）' }),
  banding: (n: number) => '偏色或色带较明显，建议优化' + (n ? '（' + n + ' 处易偏色）' : ''),
  scanVerdictError: '偏色扫描失败，请刷新', previewVerdictError: '无法检查光栅偏色，请刷新',
  meanDelta: (value: string) => '平均 ΔE ' + value, maxDelta: (value: string) => '最大 ΔE ' + value,
  noticeableDelta: (value: string) => '明显偏色 ' + value + '%',
  worstColor: (original: string, converted: string, encoded: string) => '最差色 ' + original + ' 至 ' + converted + ' (' + encoded + ')',
  oversizedSelection: (n: number) => n + ' 个超限画板仅支持缩放预览',
  previewScale: (percent: number) => '缩放预览 ' + percent + '%',
  ignoredCopies: (n: number) => '已忽略 ' + n + ' 个生成副本',
  selectToScan: '选中画板即可扫描问题色', scanning: '正在扫描问题色…',
  safePage: '当前页面各图层颜色均安全', readyToGenerate: '可以直接生成真机对比图',
  issueList: '问题色清单', gradientHint: '检测到渐变色带：纯改色值无法消除大面积渐变断层', tryDither: '试开抖动',
  rasterOptions: '光栅输出选项', overwrite: '覆盖旧对比图', includeHeatmap: '同时生成偏色分布图',
  generate: '生成真机对比图', generateBatch: (n: number) => '批量生成真机对比图 (' + n + ')',
  optimizeOptions: '优化输出选项', useCopy: '在右侧副本上优化（不改原稿）', directEdit: '直接改原稿',
  fixAll: (n: number) => '一键优化全部问题色 (' + n + ')', fixing: '优化中…', allOptimized: '本页问题色已全部优化',
  safeColor: '推荐', applied: '已应用', zeroShift: '零偏色', fix: '替换安全色', fixCompact: '替换', fixed: '已优化',
  layers: (n: number) => n + ' 层',
  copySafe: (hex: string) => '复制 565 安全色 ' + hex,
  locate: '定位图层', locateCount: (n: number) => '在画布中定位这 ' + n + ' 个图层',
  pending: (n: number) => '本页易偏色 · 待处理 ' + n + ' 项',
  optimized: (done: number, total: number) => '本页易偏色 · 已优化 ' + done + '/' + total,
  badgeCount: (n: number) => n + ' 个未优化问题色', badgeSafe: '当前没有待优化问题色',
  generating: '正在生成…', generateProgress: (current: number, total: number) => '正在生成 ' + current + ' / ' + total,
  preparing: '正在准备选中画板…', replacing: '正在替换问题色…',
  generated: (n: number) => '已生成 ' + n + ' 个画板的对比图', skipped: (n: number) => '跳过 ' + n + ' 个画板',
  fixedLayers: (n: number) => '已优化 ' + n + ' 个图层', alreadySafe: '副本已使用推荐安全色',
  nothingToFix: '未找到可替换的颜色，请刷新', restrictedLayers: (n: number) => n + ' 个图层受限',
  replacementFailure: (reason: string) => '首个失败原因：' + reason,
  copied: (hex: string) => '已复制 565 安全色 ' + hex, clipboardError: (hex: string) => '无法复制，请手动复制 ' + hex,
  located: (n: number) => '已在画布定位并选中 ' + n + ' 个图层', nothingLocated: '未找到对应的图层',
  previewError: (detail: string) => '无法预览：' + detail,
  exportError: (detail: string) => '无法导出原稿：' + detail, scanError: (detail: string) => '扫描失败：' + detail,
  missingControl: (id: string) => '缺少面板控件 ' + id, missingCanvas: '无法打开图像画布',
  sourceMissing: '请重新选择源画板', sourceHidden: '请在画布上显示源画板后再优化',
  copyHidden: '请在画布上显示优化副本后再继续', noOutputParent: '找不到可安全放置预览的父级',
  noParent: '源图层已离开当前页面', noPage: '找不到源图层所在的页面',
  exportLimit: '超过 1× 生成上限，请选中单个手表画板（最大 4096 px / 400 万像素）',
  missingHeatmap: '未收到色差图', missingImage: '图片无法读取', pixelTimeout: '面板图片处理超时',
  variableModes: '无法保留副本继承的变量模式', invalidSafeColor: '请选择有效的 RGB565 安全色',
  optimizeBusy: '当前操作正在处理，请稍后重试', runBusy: '当前批次正在处理，请稍后重试',
  frameRemoved: '画板已移除', sourceRemoved: '源画板已移除',
  generatedNote: (name: string) => name + '：已是生成结果',
  errorNote: (name: string, detail: string) => name + '：' + detail,
  optimizeToast: (nodes: number, colors: number) => '已在 ' + nodes + ' 个图层替换 ' + colors + ' 处颜色',
  alreadyFixedToast: '所选问题色已优化', noFixToast: '未替换任何颜色',
  batchToast: (n: number, elapsed: number) => '已处理 ' + n + ' 个页面 · ' + elapsed + ' ms',
  legacyPreview: '生成 565 预览', legacyInPlace: '转换原图层', legacyCopy: '复制并转换图层',
  legacyBatch: (mode: 'preview' | 'copy' | 'inPlace', n: number) => '批量'
    + ({ preview: '生成 565 预览', copy: '复制并转换', inPlace: '转换原图层' }[mode]) + ' (' + n + ')',
  tints: { 偏绿: '偏绿', 偏紫: '偏紫', 偏黄: '偏黄', 偏蓝: '偏蓝', 偏暗: '偏暗', 偏亮: '偏亮', 轻偏色: '轻偏色' } satisfies Record<TintTag, string>,
};

export type Dictionary = typeof zh;
export type StaticKey = { [Key in keyof Dictionary]: Dictionary[Key] extends string ? Key : never }[keyof Dictionary];

const en: Dictionary = {
  title: 'RGB565 Preview', switchLanguage: '中文', switchLanguageLabel: 'Switch to Chinese',
  darkMode: 'Switch to dark mode', lightMode: 'Switch to light mode', preferences: 'Language and theme',
  workMode: 'Workspace mode', compare: 'Compare', optimize: 'Optimize',
  previous: 'Previous frame', next: 'Next frame', refresh: 'Refresh', refreshLabel: 'Refresh original and color issues',
  noFrame: 'No frame selected', previewView: 'Preview view', preview: '565 Preview', split: 'Split', heatmap: 'Heatmap',
  background: 'Preview background', darkBackground: 'Dark background', lightBackground: 'Light background', checkerBackground: 'Checkerboard',
  imagePreview: 'Image preview', original: 'Original', simulated: 'RGB565 simulation', splitHandle: 'Comparison divider',
  originalTag: 'Original 888', simulatedTag: 'Simulated 565', heatmapLegend: 'Heatmap legend',
  safe: 'Safe', mild: 'Mild', noticeable: 'Noticeable', high: 'High', hold: 'Hold original', zoom: 'Preview zoom', fit: 'Fit',
  fitWidth: 'Fit W', fitHeight: 'Fit H', minimap: 'Preview minimap',
  settings: 'Simulation Settings', done: 'Done', quantize: 'Quantize', truncate: 'Truncate', round: 'Round',
  dither: 'Dither', off: 'Off', floyd: 'Floyd', bayer: 'Bayer',
  modeLabel: 'Simulation',
  modeValue: (round, dither) => (round ? 'Round' : 'Default') + ' · ' + dither,
  noDither: 'Off', pickFrame: 'Select a watch frame on the canvas', loadingPreview: 'Loading preview…',
  inspectFrame: 'Select a frame to inspect its colors', checking: 'Checking color shifts…',
  noShift: 'No visible color shift — ready to ship',
  shifts: (n, tags) => ({ text: n === 1 ? '1 color shift found' : `${n} color shifts found`, detail: ` (${tags})` }),
  banding: n => n ? `Gradient banding + ${n} color shift${n === 1 ? '' : 's'}` : 'Visible color shift or banding',
  scanVerdictError: 'Color scan failed. Try refreshing.', previewVerdictError: 'Preview unavailable. Try refreshing.',
  meanDelta: value => 'Mean ΔE ' + value, maxDelta: value => 'Max ΔE ' + value,
  noticeableDelta: value => 'Noticeable shift ' + value + '%',
  worstColor: (original, converted, encoded) => `Largest shift ${original} to ${converted} (${encoded})`,
  oversizedSelection: n => n === 1 ? '1 oversized frame · scaled preview only' : `${n} oversized frames · scaled preview only`,
  previewScale: percent => 'Preview scaled to ' + percent + '%',
  ignoredCopies: n => n === 1 ? 'Ignored 1 generated copy' : `Ignored ${n} generated copies`,
  selectToScan: 'Select a frame to scan for color shifts', scanning: 'Scanning colors…',
  safePage: 'All layer colors in this frame are safe', readyToGenerate: 'Ready to generate a 565 preview',
  issueList: 'Color issues', gradientHint: 'Gradient banding detected. Try dithering to reduce it.', tryDither: 'Try dither',
  rasterOptions: 'Preview output options', overwrite: 'Overwrite previous', includeHeatmap: 'Include heatmap',
  generate: 'Generate 565 Preview', generateBatch: n => `Generate ${n} Previews`,
  optimizeOptions: 'Optimization options', useCopy: 'Optimize on copy (keep original)', directEdit: 'Edits original',
  fixAll: n => `Fix All Colors (${n})`, fixing: 'Fixing…', allOptimized: 'All colors optimized',
  safeColor: 'Safe', applied: 'Applied', zeroShift: 'Zero shift', fix: 'Fix', fixCompact: 'Fix', fixed: 'Fixed',
  layers: n => n === 1 ? '1 layer' : `${n} layers`,
  copySafe: hex => 'Copy safe 565 color ' + hex,
  locate: 'Locate layers', locateCount: n => n === 1 ? 'Locate this layer on the canvas' : `Locate these ${n} layers on the canvas`,
  pending: n => n === 1 ? 'Color shifts · 1 to fix' : `Color shifts · ${n} to fix`,
  optimized: (done, total) => `Color shifts · ${done}/${total} fixed`,
  badgeCount: n => n === 1 ? '1 color issue remaining' : `${n} color issues remaining`, badgeSafe: 'No color issues remaining',
  generating: 'Generating…', generateProgress: (current, total) => `Generating ${current} / ${total}`,
  preparing: 'Preparing selected frames…', replacing: 'Replacing colors…',
  generated: n => n === 1 ? 'Generated preview for 1 frame' : `Generated previews for ${n} frames`,
  skipped: n => n === 1 ? 'Skipped 1 frame' : `Skipped ${n} frames`,
  fixedLayers: n => n === 1 ? 'Optimized 1 layer' : `Optimized ${n} layers`, alreadySafe: 'The copy already uses the recommended safe colors',
  nothingToFix: 'No matching colors found. Try refreshing.', restrictedLayers: n => n === 1 ? '1 restricted layer' : `${n} restricted layers`,
  replacementFailure: reason => 'First failure: ' + reason,
  copied: hex => 'Copied safe 565 color ' + hex, clipboardError: hex => 'Could not copy. Copy manually: ' + hex,
  located: n => n === 1 ? 'Located and selected 1 layer' : `Located and selected ${n} layers`, nothingLocated: 'No matching layers found',
  previewError: detail => 'Preview failed: ' + detail,
  exportError: detail => 'Original export failed: ' + detail, scanError: detail => 'Scan failed: ' + detail,
  missingControl: id => 'Missing panel control: ' + id, missingCanvas: 'Could not open the image canvas',
  sourceMissing: 'Select the source frame again', sourceHidden: 'Show the source frame on the canvas before optimizing',
  copyHidden: 'Show the optimized copy on the canvas before continuing', noOutputParent: 'No safe parent found for the preview',
  noParent: 'The source layer is no longer on this page', noPage: 'The source layer’s page could not be found',
  exportLimit: 'Exceeds the 1× export limit. Select a frame within 4096 px and 4 million pixels.',
  missingHeatmap: 'No heatmap was returned', missingImage: 'Could not read the image', pixelTimeout: 'Image processing timed out',
  variableModes: 'Could not preserve the copy’s inherited variable modes', invalidSafeColor: 'Choose a valid RGB565 safe color',
  optimizeBusy: 'An operation is already running. Try again shortly.', runBusy: 'A batch is already running. Try again shortly.',
  frameRemoved: 'Frame removed', sourceRemoved: 'Source frame removed',
  generatedNote: name => name + ': already a generated result',
  errorNote: (name, detail) => name + ': ' + detail,
  optimizeToast: (nodes, colors) => `Replaced ${colors} color${colors === 1 ? '' : 's'} in ${nodes} layer${nodes === 1 ? '' : 's'}`,
  alreadyFixedToast: 'Selected colors are already fixed', noFixToast: 'No colors were replaced',
  batchToast: (n, elapsed) => `Processed ${n} frame${n === 1 ? '' : 's'} · ${elapsed} ms`,
  legacyPreview: 'Generate 565 Preview', legacyInPlace: 'Convert Original Layers', legacyCopy: 'Duplicate and Convert Layers',
  legacyBatch: (mode, n) => ({ preview: 'Generate Previews', copy: 'Duplicate and Convert', inPlace: 'Convert Original Layers' }[mode]) + ` (${n})`,
  tints: { 偏绿: 'Green tint', 偏紫: 'Purple tint', 偏黄: 'Yellow tint', 偏蓝: 'Blue tint', 偏暗: 'Darker', 偏亮: 'Lighter', 轻偏色: 'Mild shift' },
};

export const messages: Record<Lang, Dictionary> = { zh, en };

export function isLang(value: unknown): value is Lang {
  return value === 'zh' || value === 'en';
}

export function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark';
}

export function detectLanguage(locale?: string): Lang {
  return locale?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function tintLabel(tag: TintTag, lang: Lang): string {
  return messages[lang].tints[tag];
}

export function bilingual(format: (dictionary: Dictionary, lang: Lang) => string): BilingualText {
  return { zh: format(messages.zh, 'zh'), en: format(messages.en, 'en') };
}

export function formatColorOpacity(hex: string, opacity?: number): string {
  if (opacity === undefined) return hex;
  const percent = Number((opacity * 100).toFixed(2));
  return hex + ' ' + percent + '%';
}

export function textFor(text: MessageText, lang: Lang): string {
  return typeof text === 'string' ? text : text[lang];
}

export function isMessageText(value: unknown): value is MessageText {
  return typeof value === 'string' || (typeof value === 'object' && value !== null
    && 'zh' in value && typeof value.zh === 'string' && 'en' in value && typeof value.en === 'string');
}

export class LocalizedError extends Error {
  constructor(readonly display: MessageText) {
    super(textFor(display, 'zh'));
  }
}

export function translatedError(key: StaticKey): LocalizedError {
  return new LocalizedError(bilingual(dictionary => dictionary[key]));
}
