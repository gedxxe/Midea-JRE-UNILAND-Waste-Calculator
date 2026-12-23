// Build the figures: node docs/figures/build.mjs [name ...]
// Needs `latex` with TikZ, and `dvisvgm` (MiKTeX or TeX Live).
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const folder = fileURLToPath(new URL('.', import.meta.url));
const MAX_BYTES = 120 * 1024;
const options = { cwd: folder, timeout: 55000, maxBuffer: 1 << 24 };
const escape = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

async function build(name) {
  const source = await readFile(join(folder, name + '.tex'), 'utf8');
  const [title, desc] = ['Title', 'Desc'].map((key) => {
    const line = source.match(new RegExp(`^% ${key}: (.+)$`, 'm'));
    if (!line) throw new Error(`${name}.tex has no "% ${key}:" line`);
    return escape(line[1].trim());
  });
  // Intermediate files stay outside the repository.
  const work = await mkdtemp(join(tmpdir(), 'figure-'));
  try {
    await run(
      'latex',
      ['-interaction=nonstopmode', '-halt-on-error', `-output-directory=${work}`, name + '.tex'],
      options,
    ).catch((error) => {
      const lines = (error.stdout || error.message).split('\n');
      const first = Math.max(
        lines.findIndex((line) => line.startsWith('!')),
        0,
      );
      throw new Error(`${name}: ${lines.slice(first, first + 8).join('\n')}`);
    });
    await run(
      'dvisvgm',
      ['--no-fonts', '--bbox=papersize', '--precision=2', `--output=${name}.svg`, name + '.dvi'],
      { ...options, cwd: work },
    );
    const svg = (await readFile(join(work, name + '.svg'), 'utf8'))
      .replaceAll('\r\n', '\n')
      .replace(/<\?xml[^>]*\?>\s*/, '')
      .replace(/<!--[\s\S]*?-->\s*/g, '')
      .replace(
        /<svg([^>]*)>/,
        (_, attributes) =>
          `<svg${attributes} role='img' aria-labelledby='title desc'>\n` +
          `<title id='title'>${title}</title>\n<desc id='desc'>${desc}</desc>`,
      );
    const bytes = Buffer.byteLength(svg);
    if (bytes > MAX_BYTES) throw new Error(`${name}.svg has ${bytes} bytes, limit ${MAX_BYTES}`);
    await writeFile(join(folder, name + '.svg'), svg);
    return `${name}.svg ${(bytes / 1024).toFixed(1)} KB`;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

let names = process.argv.slice(2);
if (!names.length)
  names = (await readdir(folder))
    .filter((file) => file.endsWith('.tex') && file !== 'style.tex')
    .map((file) => file.slice(0, -4));
const results = await Promise.allSettled(names.map(build));
for (const { value, reason } of results) console.log(value ?? reason.message);
if (results.some(({ status }) => status === 'rejected')) process.exitCode = 1;
