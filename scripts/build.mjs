#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const META_PATH = resolve(ROOT, 'src/meta.txt');
const PKG_PATH = resolve(ROOT, 'package.json');
const ENTRY_PATH = resolve(ROOT, 'src/index.js');
const OUT_PATH = resolve(ROOT, 'slab-toolkit.user.js');

const CHECK_MODE = process.argv.includes('--check');

export async function buildBundle(options = {}) {
  const pkg = JSON.parse(await readFile(PKG_PATH, 'utf8'));
  const version = typeof pkg.version === 'string' ? pkg.version.trim() : '';
  if (!version) {
    throw new Error('package.json must define a non-empty "version" string');
  }

  const rawMeta = (await readFile(META_PATH, 'utf8')).replace(/\r\n/g, '\n').trimEnd();
  if (!rawMeta.startsWith('// ==UserScript==') || !rawMeta.endsWith('// ==/UserScript==')) {
    throw new Error('src/meta.txt must start with "// ==UserScript==" and end with "// ==/UserScript=="');
  }
  const versionRe = /^(\/\/\s*@version\s+).*$/m;
  if (!versionRe.test(rawMeta)) {
    throw new Error('src/meta.txt must include a "// @version ..." header line');
  }
  const meta = rawMeta.replace(versionRe, `$1${version}`);
  const banner = `${meta}\n\n/* global ZXingWASM, GM, GM_xmlhttpRequest, GM_getValue, GM_setValue */\n`;

  const result = await esbuild.build({
    entryPoints: [options.entryPoint || ENTRY_PATH],
    bundle: true,
    format: 'iife',
    target: ['es2020'],
    minify: false,
    // Keep keepNames disabled: minify: false already preserves original function names,
    // whereas keepNames: true injects __name() calls inside function bodies that break
    // Function.prototype.toString() serialization for the Blob Web Worker.
    keepNames: false,
    legalComments: 'inline',
    charset: 'utf8',
    write: false,
    define: options.define || undefined,
    banner: { js: banner },
  });

  if (!result.outputFiles || result.outputFiles.length !== 1) {
    throw new Error('esbuild produced unexpected outputFiles');
  }

  let output = result.outputFiles[0].text.replace(/\r\n/g, '\n');

  // Preserve 'use strict'; immediately inside the outer IIFE wrapper.
  const iifeMarker = `${banner}\n(() => {\n`;
  if (!output.startsWith(iifeMarker)) {
    throw new Error('Expected IIFE wrapper immediately after metadata banner');
  }
  output = `${banner}\n(() => {\n  'use strict';\n${output.slice(iifeMarker.length)}`;

  // Keep CenteringEngine declaration recognizable as `const CenteringEngine = (() => {`
  // for local scratch/ benchmark extractors.
  const ceBefore = output;
  output = output.replace(
    /^(\s*)var CenteringEngine = (?:\/\* @__PURE__ \*\/ )?\(\(\) => \{/m,
    '$1const CenteringEngine = (() => {',
  );
  if (output === ceBefore || !output.includes('const CenteringEngine = (() => {')) {
    throw new Error('Expected `const CenteringEngine = (() => {` in bundled output');
  }

  // Guard against bundler helpers that would break Blob Web Worker .toString() serialization.
  if (/\b__name\s*\(/.test(output)) {
    throw new Error('Bundled output contains __name() helpers which break Blob Web Worker serialization');
  }

  return output;
}

function firstDiffSummary(expected, actual) {
  const expLines = expected.split('\n');
  const actLines = actual.split('\n');
  const max = Math.max(expLines.length, actLines.length);
  for (let i = 0; i < max; i++) {
    if (expLines[i] !== actLines[i]) {
      return [
        `First difference at line ${i + 1} (built: ${expLines.length} lines, committed: ${actLines.length} lines):`,
        `  expected: ${JSON.stringify(expLines[i])}`,
        `  actual:   ${JSON.stringify(actLines[i])}`,
      ].join('\n');
    }
  }
  return `Length mismatch (built: ${expected.length} chars, committed: ${actual.length} chars)`;
}

async function main() {
  const relOut = relative(ROOT, OUT_PATH);
  const built = await buildBundle();
  if (CHECK_MODE) {
    let existing;
    try {
      existing = (await readFile(OUT_PATH, 'utf8')).replace(/\r\n/g, '\n');
    } catch {
      console.error(`FAIL: ${relOut} does not exist. Run \`npm run build\`.`);
      process.exit(1);
    }
    if (existing !== built) {
      console.error(`FAIL: ${relOut} is out of date with src/. Run \`npm run build\`.`);
      console.error(firstDiffSummary(built, existing));
      process.exit(1);
    }
    const lineCount = built.split('\n').length - 1;
    console.log(`OK: ${relOut} is up to date (${built.length} bytes, ${lineCount} lines).`);
    return;
  }

  await writeFile(OUT_PATH, built, 'utf8');
  const lineCount = built.split('\n').length - 1;
  console.log(`Built ${relOut} (${built.length} bytes, ${lineCount} lines).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
