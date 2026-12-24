// Checks that the figures of the documents match their script. Needs Python 3.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
// On Windows `python3` can be a link to the store that only prints a hint, so each name is tried.
const python = [['python3'], ['python'], ['py', '-3']].find(([command, ...args]) => {
  const probe = 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 3)';
  return spawnSync(command, [...args, '-c', probe], { stdio: 'ignore' }).status === 0;
});
if (python) {
  const [command, ...args] = python;
  const { status } = spawnSync(command, [...args, 'docs/figures/generate.py', '--check'], {
    cwd: root,
    stdio: 'inherit',
  });
  process.exitCode = status ?? 1;
} else if (process.env.GITHUB_ACTIONS) {
  console.error('Figures: Python 3 is missing on the CI runner.');
  process.exitCode = 1;
} else console.log('Figures: not checked, because this computer has no Python 3.');
