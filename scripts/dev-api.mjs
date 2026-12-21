// Development runner for the NestJS API: TypeScript in watch mode plus `node --watch`.
// Nest relies on decorator metadata, so the API is compiled with tsc rather than a transpile-only loader.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const cwd = process.cwd();
const children = [];
const run = (command, args) => {
  const child = spawn(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  children.push(child);
  child.on('exit', (code) => {
    if (code && code !== 0) shutdown(code);
  });
  return child;
};

function shutdown(code = 0) {
  for (const child of children) child.kill('SIGTERM');
  process.exit(code);
}
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

run('pnpm', ['exec', 'tsc', '-p', 'tsconfig.build.json', '--watch', '--preserveWatchOutput']);
while (!existsSync('dist/main.js')) await sleep(300);
run(process.execPath, ['--watch', '--enable-source-maps', 'dist/main.js']);
