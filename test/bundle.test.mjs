import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle } from '../scripts/build.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const BUNDLE_PATH = resolve(ROOT, 'slab-toolkit.user.js');
const META_PATH = resolve(ROOT, 'src/meta.txt');
const PKG_PATH = resolve(ROOT, 'package.json');
const SRC_DIR = resolve(ROOT, 'src');

function listJsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = resolve(dir, name);
    if (statSync(p).isDirectory()) out.push(...listJsFiles(p));
    else if (p.endsWith('.js')) out.push(p);
  }
  return out.sort();
}

describe('bundle & static architecture invariants', () => {
  it('committed slab-toolkit.user.js matches deterministic scripts/build.mjs output', async () => {
    const built1 = await buildBundle();
    const built2 = await buildBundle();
    assert.equal(built1, built2, 'buildBundle() must be byte-deterministic');

    const committed = readFileSync(BUNDLE_PATH, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(committed, built1, 'slab-toolkit.user.js is stale; run `npm run build`');
  });

  it('starts at line 1 with ==UserScript== header synced to package.json version and passes `node --check`', () => {
    const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf8'));
    assert.ok(typeof pkg.version === 'string' && pkg.version.trim().length > 0, 'package.json version must be non-empty');

    const rawMeta = readFileSync(META_PATH, 'utf8').replace(/\r\n/g, '\n').trimEnd();
    const expectedMeta = rawMeta.replace(/^(\/\/\s*@version\s+).*$/m, `$1${pkg.version}`);
    const bundle = readFileSync(BUNDLE_PATH, 'utf8').replace(/\r\n/g, '\n');

    assert.ok(bundle.startsWith(`${expectedMeta}\n`), 'bundle must start with src/meta.txt header with @version synced from package.json');
    assert.match(bundle, /^\/\/\s*@name\s+Slab Toolkit$/m);
    assert.match(bundle, /^\/\/\s*@namespace\s+https:\/\/github\.com\/jdmoorman\/slab-toolkit$/m);
    const versionMatch = bundle.match(/^\/\/\s*@version\s+(\S+)$/m);
    assert.ok(versionMatch, 'bundle must contain a // @version header');
    assert.equal(versionMatch[1], pkg.version, '@version in bundle must match package.json version');
    assert.doesNotThrow(() => {
      execFileSync(process.execPath, ['--check', BUNDLE_PATH], { stdio: 'pipe' });
    });
  });

  it('preserves `const CenteringEngine = (() => {` and contains zero `__name(` helper injections', () => {
    const bundle = readFileSync(BUNDLE_PATH, 'utf8');
    assert.ok(bundle.includes('const CenteringEngine = (() => {'));
    assert.equal(/\b__name\s*\(/.test(bundle), false, 'bundle must not contain __name() helpers');
  });

  it('contains zero unsafe HTML DOM sinks in src/ and built bundle', () => {
    const files = [...listJsFiles(SRC_DIR), BUNDLE_PATH];
    const unsafeRe = /\.(?:innerHTML|insertAdjacentHTML)\b|\bdocument\.write\s*\(|\.outerHTML\s*[+]?=/;
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        // Skip pure comment lines
        if (/^\s*\/\//.test(lines[i])) continue;
        assert.equal(
          unsafeRe.test(lines[i]),
          false,
          `Unsafe DOM sink in ${relative(ROOT, f)}:${i + 1}: ${lines[i].trim()}`,
        );
      }
    }
  });

  it('has strictly acyclic ESM imports across src/', () => {
    const files = listJsFiles(SRC_DIR);
    const graph = new Map();
    for (const f of files) {
      const txt = readFileSync(f, 'utf8');
      const deps = [...txt.matchAll(/^import\s+[\s\S]*?from\s+['"](.+?)['"]/gm)].map((m) => resolve(dirname(f), m[1]));
      graph.set(f, deps);
    }
    const visiting = new Set();
    const visited = new Set();
    const cycles = [];
    const dfs = (node, stack) => {
      visiting.add(node);
      for (const dep of graph.get(node) || []) {
        if (visiting.has(dep)) cycles.push([...stack, dep].map((x) => relative(ROOT, x)));
        else if (!visited.has(dep)) dfs(dep, [...stack, dep]);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const f of files) if (!visited.has(f)) dfs(f, [f]);
    assert.deepEqual(cycles, [], `Circular imports detected: ${JSON.stringify(cycles)}`);
  });

  it('dead-code-eliminates all scanner modules from the production slab-toolkit.user.js bundle', () => {
    const prod = readFileSync(BUNDLE_PATH, 'utf8');
    for (const forbidden of [
      'openSlabScannerOverlay',
      'SCANNER_OVERLAY_CSS',
      'mountCollectionScanner',
      'mountQuickCompsScanner',
      'automateCardLadderCertCsvUpload',
      'buildCardLadderCertCsv',
      'detectCandidateLabels',
      'demuxMp4',
      'createMultiSlabScannerRaw',
      'parseScannerBarcode',
      'extractLuckyVideoFrames',
    ]) {
      assert.equal(
        prod.includes(forbidden),
        false,
        `Production bundle must not contain scanner symbol "${forbidden}"`,
      );
    }
  });

  it('builds experimental bundle cleanly with scanner modules, adjusted metadata, zero __name(, zero unsafe sinks, and valid JS syntax', async () => {
    const exp1 = await buildBundle({ experimental: true });
    const exp2 = await buildBundle({ experimental: true });
    assert.equal(exp1, exp2, 'buildBundle({ experimental: true }) must be byte-deterministic');

    assert.match(exp1, /^\/\/\s*@name\s+Slab Toolkit \(Experimental\)$/m);
    assert.equal(/^\/\/\s*@updateURL\b/m.test(exp1), false, 'experimental build must strip @updateURL');
    assert.equal(/^\/\/\s*@downloadURL\b/m.test(exp1), false, 'experimental build must strip @downloadURL');
    assert.ok(exp1.includes('const CenteringEngine = (() => {'));
    assert.equal(/\b__name\s*\(/.test(exp1), false, 'experimental bundle must not contain __name() helpers');

    for (const expected of [
      'openSlabScannerOverlay',
      'SCANNER_OVERLAY_CSS',
      'mountCollectionScanner',
      'mountQuickCompsScanner',
      'buildCardLadderCertCsv',
      'detectCandidateLabels',
      'demuxMp4',
    ]) {
      assert.equal(
        exp1.includes(expected),
        true,
        `Experimental bundle must include scanner symbol "${expected}"`,
      );
    }

    const unsafeRe = /\.(?:innerHTML|insertAdjacentHTML)\b|\bdocument\.write\s*\(|\.outerHTML\s*[+]?=/;
    const lines = exp1.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*\/\//.test(lines[i])) continue;
      assert.equal(unsafeRe.test(lines[i]), false, `Unsafe DOM sink in experimental bundle:${i + 1}`);
    }

    assert.doesNotThrow(() => {
      execFileSync(process.execPath, ['--check'], { input: exp1, stdio: ['pipe', 'pipe', 'pipe'] });
    });
  });
});

