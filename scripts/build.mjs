import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
const buildTests = process.argv.includes('--tests');
const prod = !watch && !buildTests;

mkdirSync(resolve(root, 'dist'), { recursive: true });
mkdirSync(resolve(root, 'media'), { recursive: true });

function copyStatic() {
  copyFileSync(
    resolve(root, 'src/webview/styles.css'),
    resolve(root, 'media/styles.css')
  );
}

/** @type {import('esbuild').BuildOptions} */
const extensionConfig = {
  entryPoints: [resolve(root, 'src/extension/extension.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: resolve(root, 'dist/extension.js'),
  external: ['vscode', 'node:sqlite'],
  sourcemap: !prod,
  minify: prod,
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions} */
const webviewConfig = {
  entryPoints: [resolve(root, 'src/webview/main.ts')],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  outfile: resolve(root, 'media/webview.js'),
  sourcemap: !prod,
  minify: prod,
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions} */
const previewCoreConfig = {
  entryPoints: [resolve(root, 'src/core/controller.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: resolve(root, 'dist/core-controller.mjs'),
  external: ['node:sqlite'],
  sourcemap: true,
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions} */
const testConfig = {
  entryPoints: [resolve(root, 'test/core.test.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: resolve(root, 'dist/test/core.test.mjs'),
  external: ['node:sqlite', 'node:test', 'node:assert/strict'],
  sourcemap: true,
  logLevel: 'info',
};

async function run() {
  copyStatic();

  if (buildTests) {
    mkdirSync(resolve(root, 'dist/test'), { recursive: true });
    await esbuild.build(testConfig);
    return;
  }

  if (watch) {
    const [extCtx, webCtx, coreCtx] = await Promise.all([
      esbuild.context(extensionConfig),
      esbuild.context(webviewConfig),
      esbuild.context(previewCoreConfig),
    ]);
    await Promise.all([extCtx.watch(), webCtx.watch(), coreCtx.watch()]);
    console.log('Watching extension & webview sources...');
    return;
  }

  await Promise.all([
    esbuild.build(extensionConfig),
    esbuild.build(webviewConfig),
    esbuild.build(previewCoreConfig),
  ]);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

