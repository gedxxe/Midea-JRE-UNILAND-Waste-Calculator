import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { PUBLIC_FILES, RUNTIME_FILES } from './assets.mjs';
import { readingMessages } from '../i18n/index.js';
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
const run = promisify(execFile);
const queue = await sources();
async function checkSyntax() {
  for (let file = queue.pop(); file; file = queue.pop())
    await run(process.execPath, ['--check', file]);
}
await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, checkSyntax));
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
// Limits everything the browser can download. Review what grew before raising it.
assert.ok(size < 1680509, `Static assets grew to ${size} bytes; review the footprint.`);
for (const file of RUNTIME_FILES) await readFile(resolve(root, file));
console.log(`Source checks passed. Public assets: ${size} bytes; version ${pkg.version}.`);
