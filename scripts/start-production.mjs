// Entry point of the container: runs the API and the web app, and ends when one of them ends.
//
//   PORT (set by the host) -> Next.js, reachable from outside
//   127.0.0.1:4000         -> API, reachable only through the web app
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

// Written into the web build as the target of /api; see Dockerfile.
const API_PORT = '4000';
const PORT = process.env.PORT || '10000';
const GRACE_MS = 20_000;
const START_MS = 180_000;

if (PORT === API_PORT) {
  console.error(`PORT must not be ${API_PORT}: the API uses it inside the container.`);
  process.exit(1);
}

/** The web app gets no database address, no session secret and no key: it needs none. */
const forWeb = [
  'PATH',
  'HOME',
  'TZ',
  'NODE_ENV',
  'PUBLIC_MODE',
  'WEB_ORIGIN',
  'NEXT_TELEMETRY_DISABLED',
];
const webEnv = {
  ...Object.fromEntries(
    forWeb.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
  ),
  PORT,
  HOSTNAME: '0.0.0.0',
  API_ORIGIN: `http://127.0.0.1:${API_PORT}`,
  NODE_OPTIONS: process.env.WEB_NODE_OPTIONS ?? '--max-old-space-size=128',
};
const { PORT: _port, WEB_NODE_OPTIONS: _web, API_NODE_OPTIONS, ...shared } = process.env;
const apiEnv = {
  ...shared,
  API_PORT,
  NODE_OPTIONS: API_NODE_OPTIONS ?? '--max-old-space-size=192',
};

const children = new Map();
let stopping = false;

function start(name, file, env) {
  const child = spawn(process.execPath, [file], { env, stdio: 'inherit' });
  children.set(name, child);
  child.on('error', () => stop(1));
  child.on('exit', (code, signal) => {
    children.delete(name);
    if (!stopping) {
      console.error(`${name} ended unexpectedly (${signal ?? code}); stopping the container.`);
      stop(1);
    }
  });
}

async function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children.values()) child.kill('SIGTERM');
  const deadline = Date.now() + GRACE_MS;
  while (children.size > 0 && Date.now() < deadline) await sleep(50);
  for (const child of children.values()) child.kill('SIGKILL');
  process.exit(code);
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => void stop(0));

start('API', 'api/apps/api/dist/main.js', apiEnv);
// The web app starts second, so an open port means that both are there.
const deadline = Date.now() + START_MS;
while (!stopping) {
  const up = await fetch(`http://127.0.0.1:${API_PORT}/api/health`).then(
    (r) => r.ok,
    () => false,
  );
  if (up) {
    start('web', 'web/apps/web/server.js', webEnv);
    break;
  }
  if (Date.now() > deadline) {
    console.error('The API did not start in time.');
    await stop(1);
  }
  await sleep(200);
}
