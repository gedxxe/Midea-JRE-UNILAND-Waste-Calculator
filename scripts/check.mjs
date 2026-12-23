import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { PUBLIC_FILES, RUNTIME_FILES } from './assets.mjs';
import { readingMessages } from '../i18n/reading-feedback.js';
import { catalog } from '../i18n/catalog.js';
import { guideMessages } from '../i18n/guide.js';

const root = resolve(import.meta.dirname, '..');
const skip = new Set([
  '.git',
  'node_modules',
  'dist',
  '.vercel',
  '.private',
  'playwright-report',
  'test-results',
]);
async function sources(path = root) {
  const files = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const file = resolve(path, entry.name);
    if (entry.isDirectory()) files.push(...(await sources(file)));
    else if (/\.(?:m?js)$/.test(file)) files.push(file);
  }
  return files;
}
for (const file of await sources()) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${file}\n${result.stderr}`);
}
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const lock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8'));
assert.match(pkg.version, /^0\.\d+\.\d+-alpha$/);
assert.equal(lock.version, pkg.version);
assert.equal(lock.packages[''].version, pkg.version);
assert.deepEqual(
  Object.keys(pkg.dependencies || {}).sort(),
  ['@node-rs/argon2', 'pg'],
  'Review every server dependency. Browser modules must stay dependency-free.',
);
for (const version of Object.values(pkg.dependencies)) assert.match(version, /^\d+\.\d+\.\d+$/);
const changelog = await readFile(resolve(root, 'CHANGELOG.md'), 'utf8');
assert.ok(changelog.includes(`## v${pkg.version}`), 'Add release notes when bumping the version.');
const readme = await readFile(resolve(root, 'README.md'), 'utf8');
const readmeVersions = [...readme.matchAll(/\*\*v(0\.\d+\.\d+-alpha)\*\*/g)].map((m) => m[1]);
assert.equal(readmeVersions.length, 3, 'Keep one current release label in each README language.');
assert.ok(
  readmeVersions.every((version) => version === pkg.version),
  'README release labels must match package.json.',
);
const agents = await readFile(resolve(root, 'AGENTS.md'), 'utf8');
assert.ok(
  agents.includes(`Current development milestone: v${pkg.version}`),
  'Update the AGENTS milestone with the package version.',
);
for (const [key, messages] of Object.entries({
  ...catalog,
  ...guideMessages,
  ...readingMessages,
})) {
  assert.equal(messages.length, 3, key);
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const text of messages) {
    assert.ok(text.trim(), key);
    assert.deepEqual(placeholders(text), placeholders(messages[0]), key);
    assert.ok(!text.includes('\u2014'), `Avoid em dashes: ${key}`);
  }
}
let size = 0;
for (const file of PUBLIC_FILES) {
  const content = await readFile(resolve(root, file));
  size += content.length;
  if (file.endsWith('.js')) {
    for (const match of content.toString().matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const imported = resolve(root, file, '..', match[1]);
      assert.ok(
        PUBLIC_FILES.some((item) => resolve(root, item) === imported),
        `Missing public module ${match[1]} in ${file}`,
      );
    }
  }
}
// Bound total allowlisted static bytes, including calibration tables and optional effects.
// Keep historical footprint changes in CHANGELOG.md; review any increase to this limit.
// Diagnostic meter controls/cards add translations and UI without a browser dependency.
// On-demand meter controls add a bounded status channel and cooldown animation.
// Reversible card management adds bounded forms and three-language labels.
// Cumulative air flow, shared utility UI and import feedback add no browser dependency.
// Adjacent import previews and recorded-daily graph notices reuse existing modules.
// Two local OFL variable subsets replace the original 106 KB greeting face.
// Gas cards add viewer polling, an hourly chart, and localized labels.
// The standard-flow gauge adds a small pure scale module, dial markup and labels.
// Gauge sweep, count-up and the navigation hover glide add a little presentation code.
// Gas history adds a trend chart, range controls and an hourly table; the shared
// contract module also carries the trend validator.
// The resolved meter model, browser catalog and consumers measured 1,486,921 bytes total.
// This includes the inherited equipment hover and localized step-up dialog.
// The meter configuration editor adds 97,473 bytes (ui/meter-config-editor.js,
// meter-config-editor.css, i18n/meter-config.js). It is imported only when the
// power-engineer opens it, so other sessions never download it. Measured total 1,585,123.
// v0.12.1 keeps the editor entry visible while the catalog loads and shows a notice with an
// Apply button when a saved draft predates the version in force (measured 1,588,889).
// v0.12.2 adopts the version in force automatically, gates the table while the catalog loads,
// retries the catalog and times IoT freshness by server receipt.
// v0.12.3 documents the wider trend window in the shared contract (measured 1,592,626).
// v0.12.4 waits for the catalog in the signed-in template and graphs (measured 1,593,743).
// v0.12.5 adds Delete permanently for removed IoT cards in three languages (measured 1,599,161).
// v0.12.6 adds the re-downloadable firmware header in three languages (measured 1,603,317).
// v0.12.7 adds the workspace shell: shell.css, page views and the tab bar (measured 1,625,570).
// v0.12.8 adds Excel letter editing, including combining a pending edit with a pointer action.
// v0.13.0 adds Gateway cards, pairing details and transport status in all three languages.
// v0.13.0 sync diagnostics adds the admin card's counters and translated labels.
// v0.13.1 keeps coincident gas endpoints independent (measured 1,654,126).
// v0.13.3 allows 3,517 bytes for workspace-panels.css.
// v0.13.4 adds 378 bytes to validate private provisioning endpoints in the shared IoT contract.
// v0.13.5 adds chart statistics, gradient rendering and workspace styling, and merges
// another device's edits field by field instead of raising a conflict, and explains a date
// change a real conflict refuses; Clear also clears shared gas and Water (measured 1,674,524).
// v0.13.6 replaces the guide illustrations with a spotlight tour of the real controls; the
// guide loads on demand (measured 1,680,966).
assert.ok(size < 1681000, `Static assets grew to ${size} bytes; review the footprint.`);
for (const file of RUNTIME_FILES) await readFile(resolve(root, file));
console.log(`Source checks passed. Public assets: ${size} bytes; version ${pkg.version}.`);
