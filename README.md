# RGB565 Preview

Preview 16-bit RGB565 color shifts, gradient banding, and alpha edges directly in Figma Design — then replace shift-prone colors with hardware-safe RGB565 values.  
**100% local & offline** (`allowedDomains: ["none"]`) · Bilingual (English / 中文) · Light & Dark theme.

[English](#english) · [中文说明](#中文说明) · [Acknowledgements / 致谢](#acknowledgements--致谢)

---

## English

### Why RGB565 Preview?

Smartwatches, wearables, and memory-constrained embedded displays often render in **16-bit RGB565** (5-bit Red, 6-bit Green, 5-bit Blue — 65,536 colors) instead of Figma's 24-bit RGB888. Because Green has twice the precision of Red and Blue, subtle dark grays frequently shift **green or purple** on real hardware, and smooth dark gradients break into visible **banding**.

**RGB565 Preview** lets UI and watch-face designers catch and fix those color differences inside Figma before exporting assets or flashing to a device.

### Key Features

#### Compare (`看差异`)
- **Real-time 1:1 Hardware Preview**: Switch instantly between **565 Preview**, interactive **Split** comparison (with viewport-centered drag handle), **Heatmap** (CIELAB ΔE color-shift distribution), and **Hold original**.
- **Long-Page Navigation**: Tall or wide screens (e.g. `390×3193` scrolling lists, aspect ratio ≥ 2.2) automatically open in **Fit W / Fit H** aligned to the top/left screen, with smooth wheel/trackpad panning, `⌘/Ctrl + wheel` / pinch zoom, and a **Sketch-style floating Minimap** that mirrors heatmap hotspots for one-click jumping.
- **Stage & Simulation Controls**: Dark, light, and checkerboard preview stages for checking transparent rounded corners; toggle **Truncate (hardware default)** vs **Round** quantization and **Off / Floyd-Steinberg / Bayer 4×4** dithering.
- **Non-Destructive Canvas Export**: Export 1× `[RGB565]` comparison frames (and optional `[RGB565 色差图]` heatmaps) to the right of your source frame, supporting frames up to `4096 px` per side / `4,000,000 px` total, batch selection, Auto Layout safety, and overwrite-in-place updates.

#### Optimize (`去优化`)
- **Perceptual Color Diagnosis**: Scans fills, strokes, gradient stops, rich text ranges, drop/inner shadows, Color Styles, and Figma Color Variables — including **backdrop-composited semi-transparent layers** (e.g. `#F5D5C9 20%` over `#000000`).
- **Hardware-Safe Recommendations**: Recommends true RGB565 fixed-point colors that minimize hue tint (preventing green/purple cast on neutral watch grays) while **preserving original layer opacity** whenever possible.
- **Locate & Apply Safely**: Click **Locate** to highlight matching layers on the canvas without losing your active watch frame; apply colors individually or in one click with single-step Undo. Defaults to a reusable right-side `[RGB565 优化]` copy so originals and bound design tokens stay untouched.

### Development & Local Import

Requires **Node.js 22+**.

```sh
npm install
npm run typecheck
npm run lint
npm run build
npm run test
```

1. Open a Figma Design file in **Figma Desktop**.
2. Go to **Plugins → Development → Import plugin from manifest…**.
3. Select [`manifest.json`](./manifest.json) (keep `manifest.json` and the generated `dist/` folder in the same directory).

---

## 中文说明

### 为什么做 RGB565 Preview？

在 Figma 中设计智能手表、手环或嵌入式屏幕 UI 时，画布以 24-bit `RGB888` 渲染；但许多硬件受内存与屏驱带宽限制，实际只能显示 16-bit `RGB565`（红 5 bit、绿 6 bit、蓝 5 bit）。由于绿色通道精度是红、蓝的两倍，手表深灰卡片极易在真机上**发绿或发紫**，暗色渐变也常出现**阶梯断层（色带）**。

**RGB565 Preview** 让设计师无需反复切图刷机，在 Figma 里就能实时看到真机差异并一键优化问题色。

### 核心能力

#### 看差异
- **毫秒级真机模拟**：支持 **真机效果 / 滑块对比 / 偏色分布（CIELAB ΔE 热力图）** 与 **按住看原稿**；支持暗室底、亮色底、棋盘格切换，方便检查圆表盘透明边缘。
- **长页面顺滑浏览**：针对手表长列表页（如 `390×3193`，高宽比 ≥ 2.2）自动以 **适宽 / 适高** 对齐首屏打开；支持滚轮 / 触控板双指流畅平移、捏合缩放、**Sketch 风格悬浮鸟瞰小地图**（联动热力图热点，点拖瞬移）以及常驻视口中线的对比手柄。
- **灵活参数与非破坏出图**：支持「截断（真机默认）/ 四舍五入」取色与「关闭 / 柔化 / 网点」抖动；支持单边最大 `4096 px` / 总像素 `400 万` 的 1× 原分辨率导出 `[RGB565]` 对比图与 `[RGB565 色差图]`，默认避让放置于原画板右侧，兼容 Auto Layout 与批量处理。

#### 去优化
- **深度问题色扫描**：递归扫描纯色填充、描边、渐变色标、富文本、阴影以及颜色样式 / Figma Color Variable，**完整支持半透明色值叠底诊断**（例如黑底上 `20%` 不透明卡片的真实合成偏色）。
- **中性灰防偏色安全推荐**：推荐在截断与四舍五入下均为真机零偏色的 RGB565 不动点安全色，半透明图层优先反推前景保持原不透明度。
- **画布定位与副本安全替换**：一键在画布定位对应图层而不丢失当前工作画板；默认在右侧生成可编辑的 `[RGB565 优化]` 副本（连续替换自动复用同一副本），支持单步撤销。

### 本地开发与测试

建议使用 **Node.js 22** 或更高版本：

```sh
npm install
npm run typecheck
npm run lint
npm run build
npm run test
```

在 Figma 桌面端选择 **插件 → 开发 → 从清单导入插件（Import plugin from manifest…）**，选中本目录的 [`manifest.json`](./manifest.json) 即可运行。

---

## Project Structure / 项目结构

| Path | Description |
| --- | --- |
| `src/rgb565.ts`、`src/heatmap.ts`、`src/optimize.ts` | Single source of truth for RGB565 quantization/dithering, CIELAB ΔE analysis, backdrop compositing & safe-color recommendation |
| `src/code.ts`、`src/layout.ts`、`src/protocol.ts` | Figma sandbox worker, non-destructive output layout & typed message protocol |
| `src/ui.ts`、`src/ui.template.html`、`src/preview.ts`、`src/png.ts`、`src/i18n.ts` | Panel UI, minimap/zoom geometry, lossless PNG codec & bilingual dictionary |
| `scripts/build.mjs` | Bundles sandbox and inlines panel script into `dist/ui.html` via esbuild |
| `tests/*.test.cjs` | 83 automated Node unit tests, Figma sandbox mocks & `466×466` performance benchmarks |

---

## Acknowledgements / 致谢

- **[@GlyphMaude](https://github.com/GlyphMaude)** — Special thanks for the original open-source Figma plugin **[GlyphMaude/rgb565](https://github.com/GlyphMaude/rgb565)**, which sparked the initial idea for testing RGB888-to-RGB565 hardware color accuracy directly inside Figma! / 特别感谢原作者 [@GlyphMaude](https://github.com/GlyphMaude) 开源的 [GlyphMaude/rgb565](https://github.com/GlyphMaude/rgb565)，为我们提供了在 Figma 内验证硬件 565 色差最初的灵感与参考。
- **[IconPark](https://iconpark.oceanengine.com/home)** (ByteDance, Apache-2.0) — Outline icon system, inlined offline.
- **[fast-png](https://github.com/image-js/fast-png)** (MIT) — Lossless RGBA PNG decoding and encoding preserving low-alpha pixel precision.

## License

[MIT](./LICENSE) © 2026 [luisrock98](https://github.com/luisrock98)
