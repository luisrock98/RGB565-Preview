import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const common = { bundle: true, target: 'es2017', legalComments: 'inline' };
await mkdir('dist', { recursive: true });
const [template, ui] = await Promise.all([
  readFile('src/ui.template.html', 'utf8'),
  build({ ...common, entryPoints: ['src/ui.ts'], format: 'iife', write: false }),
  build({ ...common, entryPoints: ['src/code.ts'], format: 'iife', outfile: 'dist/code.js' }),
]);
const marker = '<!-- INLINE_UI -->';
if (template.split(marker).length !== 2) throw new Error('UI 模板应包含一个脚本插入点');
const script = ui.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
await writeFile('dist/ui.html', template.replace(marker, () => '<script>' + script + '</script>'));

if (process.argv.includes('--test')) {
  await build({
    ...common,
    entryPoints: ['rgb565', 'heatmap', 'layout', 'protocol', 'preview', 'png', 'optimize', 'i18n'].map(name => 'src/' + name + '.ts'),
    outdir: '.test-build',
    outExtension: { '.js': '.cjs' },
    platform: 'node',
  });
}
