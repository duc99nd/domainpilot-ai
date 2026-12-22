// Tests the production image on this computer, under the limits of a small free host:
//
//   docker build -t domainpilot:local . && node scripts/test-image.mjs domainpilot:local
//
// It starts its own empty PostgreSQL, fills it with the release command (twice), and removes
// both containers at the end. No key is involved and no model is called.
// This is a local test. It says nothing about the network or the processors of a real host.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    cpus: { type: 'string', default: '0.1' },
    memory: { type: 'string', default: '512m' },
    static: { type: 'boolean', default: false },
  },
});
const image = positionals[0] ?? 'domainpilot:local';
const DB = 'domainpilot-image-test-db';
const APP = 'domainpilot-image-test-app';
const DB_PORT = 54331;
const WEB_PORT = 10080;
const HOST = 'demo.example.com';
const password = randomBytes(12).toString('hex');
const secret = randomBytes(32).toString('hex');

const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryDocker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });
let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures += 1;
  console.info(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`);
}

function checkContents() {
  // Runs inside the image, so it sees exactly what would be shipped.
  const script = String.raw`
    const { readdirSync, readFileSync, statSync } = require('node:fs');
    const names = /^(\.env.*|\.git|\.private|\.cache|\.agents|\.claude|e2e|test-results|.*\.(test|spec)\.[jt]s|.*\.tsbuildinfo|.*\.dump|.*\.har)$/;
    const heavy = /^(prisma|typescript|onnxruntime-.*|sharp|playwright.*|vitest|npm|pnpm)$/;
    const secrets = /sk-(or-v1-|proj-|ant-)?[A-Za-z0-9]{24,}|AIza[\w-]{30,}|gh[pousr]_\w{30,}|-----BEGIN [A-Z ]*PRIVATE KEY/;
    const found = { names: [], heavy: [], secrets: [] };
    (function walk(dir, inPackages) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = dir + '/' + entry.name;
        if (!inPackages && (names.test(entry.name) || /^\/app\/(\w+\/)?evaluations$/.test(path))) found.names.push(path);
        if (dir.endsWith('/node_modules') && heavy.test(entry.name)) found.heavy.push(path);
        if (entry.isDirectory()) walk(path, inPackages || entry.name === 'node_modules');
        else if (entry.isFile() && /\.(m?js|cjs|json|html|txt|md|yaml|env)$/.test(path) &&
          statSync(path).size < 5e6 && secrets.test(readFileSync(path, 'utf8'))) found.secrets.push(path);
      }
    })('/app', false);
    console.log(JSON.stringify({ found, uid: process.getuid() }));`;
  const { found, uid } = JSON.parse(
    docker('run', '--rm', '--network', 'none', '--entrypoint', 'node', image, '-e', script),
  );
  check('no private files or tests in the image', found.names.length === 0, found.names.join(' '));
  check('no build tools or model runtime', found.heavy.length === 0, found.heavy.join(' '));
  check('nothing that looks like a key', found.secrets.length === 0, found.secrets.join(' '));
  check('does not run as root', uid !== 0, `uid ${uid}`);
  const recorded = `${docker('history', '--no-trunc', '--format', '{{.CreatedBy}}', image)}\n${docker('inspect', '-f', '{{json .Config.Env}}', image)}`;
  check(
    'no address of a database and no key in layers or settings',
    !/postgres(ql)?:\/\/|(API_KEY|SECRET\w*|PASSWORD)=\S/.test(recorded),
  );
  const bytes = Number(docker('image', 'inspect', '-f', '{{.Size}}', image));
  console.info(`     image size: ${Math.round(bytes / 1e6)} MB`);
}

/** One request as the proxy of the host would send it. Resolves with timings. */
function request(path, { method = 'GET', headers = {}, body, stopAfterFirst = false } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const req = http.request(
      { host: '127.0.0.1', port: WEB_PORT, path, method, timeout: 90_000 },
      (res) => {
        let text = '';
        let firstMs = 0;
        let chunks = 0;
        const done = () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            firstMs,
            chunks,
            ms: performance.now() - started,
          });
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          chunks += 1;
          text += chunk;
          if (chunks === 1) {
            firstMs = performance.now() - started;
            if (stopAfterFirst) {
              req.destroy();
              done();
            }
          }
        });
        res.on('end', done);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${path} took too long`)));
    req.on('error', (error) => (stopAfterFirst ? undefined : reject(error)));
    req.setHeader('Host', HOST);
    if (body) req.setHeader('Content-Type', 'application/json');
    for (const [name, value] of Object.entries(headers)) req.setHeader(name, value);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
const chat = (cookie, text, options = {}) =>
  request('/api/chat', {
    method: 'POST',
    headers: { cookie, origin: `https://${HOST}`, ...options.headers },
    body: { conversationId: options.id ?? randomUUID(), locale: 'en', text },
    stopAfterFirst: options.stopAfterFirst,
  });
const newCookie = async () =>
  (await request('/api/ai/status')).headers['set-cookie'][0].split(';')[0];

const MB = (bytes) => Math.round(Number(bytes) / 1024 / 1024);
function memory() {
  const [current, peak, stat] = docker(
    'exec',
    APP,
    'sh',
    '-c',
    'cd /sys/fs/cgroup; cat memory.current; cat memory.peak; grep "^anon " memory.stat',
  ).split('\n');
  return { current: MB(current), peak: MB(peak), processes: MB(stat.split(' ')[1]) };
}
const query = (sql) => docker('exec', DB, 'psql', '-tAU', 'postgres', '-d', 'demo', '-c', sql);

function startApp(extra = []) {
  tryDocker('rm', '-f', APP);
  docker(
    'run',
    '-d',
    '--name',
    APP,
    '--network',
    `container:${DB}`,
    '--memory',
    values.memory,
    '--memory-swap',
    values.memory,
    '--cpus',
    values.cpus,
    '-e',
    `DATABASE_URL=postgresql://postgres:${password}@127.0.0.1:5432/demo`,
    '-e',
    `SESSION_SECRET=${secret}`,
    '-e',
    'PUBLIC_MODE=true',
    '-e',
    `WEB_ORIGIN=https://${HOST}`,
    '-e',
    'CHAT_RATE_LIMIT_PER_MINUTE=5',
    '-e',
    'TRUSTED_PROXY_HOPS=1',
    '-e',
    'PORT=10000',
    ...extra,
    image,
  );
}
async function untilReady() {
  const started = performance.now();
  for (;;) {
    const ok = await request('/api/ready').then(
      (r) => r.status === 200,
      () => false,
    );
    if (ok) return (performance.now() - started) / 1000;
    const state = docker('inspect', '-f', '{{.State.Running}} {{.State.OOMKilled}}', APP);
    if (!state.startsWith('true') || performance.now() - started > 170_000)
      throw new Error(
        `The app is not ready (${state}).\n${tryDocker('logs', '--tail', '20', APP).stderr}`,
      );
    await sleep(250);
  }
}

async function prepareDatabase() {
  tryDocker('rm', '-f', APP, DB);
  docker(
    'run',
    '-d',
    '--name',
    DB,
    '-e',
    `POSTGRES_PASSWORD=${password}`,
    '-e',
    'POSTGRES_DB=demo',
    '-p',
    `127.0.0.1:${DB_PORT}:5432`,
    '-p',
    `127.0.0.1:${WEB_PORT}:10000`,
    'pgvector/pgvector:pg17',
  );
  // The first start of the image runs a temporary server that does not listen on TCP.
  for (let i = 0; i < 120; i += 1) {
    if (tryDocker('exec', DB, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres').status === 0)
      break;
    await sleep(500);
  }
  const env = {
    ...process.env,
    RELEASE_DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${DB_PORT}/demo`,
  };
  for (const time of ['first', 'second']) {
    const run = spawnSync('node', ['scripts/release-db.mjs', '--confirm', '127.0.0.1'], {
      env,
      encoding: 'utf8',
    });
    check(
      `${time} run of the release command`,
      run.status === 0 && run.stdout.includes('The database is ready.'),
    );
    if (run.status !== 0) throw new Error(`${run.stdout}\n${run.stderr}`.slice(-3000));
  }
  console.info(
    `     size of the new database: ${MB(query('select pg_database_size(current_database())'))} MB`,
  );
}

async function checkRunning() {
  startApp();
  console.info(`     cold start until ready: ${(await untilReady()).toFixed(1)} s`);
  await sleep(3000);
  console.info(`     memory when idle: ${JSON.stringify(memory())} MB`);

  const page = await request('/assistant');
  check('a page opens', page.status === 200, `${Math.round(page.ms)} ms, first time`);
  const again = await request('/assistant');
  check('and again', again.status === 200, `${Math.round(again.ms)} ms`);
  check(
    'pages carry a script policy and HSTS',
    /nonce-/.test(page.headers['content-security-policy'] ?? '') &&
      Boolean(page.headers['strict-transport-security']),
  );

  const other = await request('/assistant', { headers: { Host: 'domainpilot.onrender.example' } });
  check(
    'another host leads to the right one',
    other.status === 308 && other.headers.location === `https://${HOST}/assistant`,
  );
  check('no API description', (await request('/api/docs')).status === 404);
  const resized = await request('/_next/image?url=%2Ficon.png&w=64&q=75');
  check('nobody can make it resize images', resized.status === 404, `status ${resized.status}`);

  const status = await request('/api/ai/status');
  const setCookie = status.headers['set-cookie']?.[0] ?? '';
  check(
    'strict session cookie',
    /^__Host-cg_session=.*HttpOnly.*Secure.*SameSite=Lax/i.test(setCookie),
  );
  const cookie = setCookie.split(';')[0];
  const foreign = await chat(cookie, 'Hello', { headers: { origin: 'https://elsewhere.example' } });
  check('a write from another site is refused', foreign.status === 403);

  const words = 'Find a dermatologist in Cau Giay';
  const one = await chat(cookie, words);
  check(
    'a chat streams through the web app',
    one.status === 200 && one.chunks > 2 && one.text.includes('data-providers'),
    `first part after ${Math.round(one.firstMs)} ms, end after ${Math.round(one.ms)} ms, ${one.chunks} parts`,
  );
  const warm = await chat(cookie, 'Which one speaks English?');
  check(
    'a second question',
    warm.status === 200,
    `${Math.round(warm.firstMs)} / ${Math.round(warm.ms)} ms`,
  );

  const cookies = [await newCookie(), await newCookie()];
  const pair = await Promise.all(cookies.map((c) => chat(c, words)));
  check(
    'two chats at the same time',
    pair.every((r) => r.status === 200 && r.text.includes('data-providers')),
    pair.map((r) => `${Math.round(r.firstMs)} / ${Math.round(r.ms)} ms`).join(', '),
  );

  // A visitor who leaves must not leave a half-written answer behind.
  const id = randomUUID();
  await chat(await newCookie(), words, { id, stopAfterFirst: true });
  await sleep(4000);
  const answers = Number(
    query(`select count(*) from messages where conversation_id = '${id}' and role = 'assistant'`),
  );
  console.info(`     answers saved after leaving at the first part: ${answers}`);
  check('the app still answers after that', (await request('/api/ready')).status === 200);

  let limited = 0;
  for (let i = 0; i < 6; i += 1) if ((await chat(cookies[0], 'Hello')).status === 429) limited += 1;
  check('the sixth message in a minute is refused', limited > 0);

  const used = memory();
  check('peak memory of the container below 400 MB', used.peak < 400, `${JSON.stringify(used)} MB`);

  // Everything in the settings of the web process is readable for a flaw in it.
  const names = docker(
    'exec',
    APP,
    'sh',
    '-c',
    'for p in /proc/[0-9]*; do if tr "\\0" "\\n" < $p/environ 2>/dev/null | grep -q "^HOSTNAME=0.0.0.0"; then tr "\\0" "\\n" < $p/environ | cut -d= -f1; fi; done',
  ).split('\n');
  check(
    'the web process has no secrets',
    names.includes('WEB_ORIGIN') && !names.some((n) => /DATABASE|SECRET|KEY|SPONSORED/.test(n)),
  );

  const logs = tryDocker('logs', APP);
  const text = logs.stdout + logs.stderr;
  check(
    'no secret, cookie or message in the logs',
    ![password, secret, cookie.split('=')[1], words].some((s) => text.includes(s)),
  );
}

async function checkEndings() {
  const stopped = performance.now();
  docker('stop', '-t', '25', APP);
  const code = docker('inspect', '-f', '{{.State.ExitCode}}', APP);
  check(
    'stops cleanly when asked',
    code === '0',
    `code ${code}, ${((performance.now() - stopped) / 1000).toFixed(1)} s`,
  );

  startApp(['-e', 'PORT=4000']);
  check('refuses the port of the API', docker('wait', APP) === '1');

  const cpus = values.cpus;
  values.cpus = '1'; // Only the behaviour matters here, not the time.
  startApp();
  values.cpus = cpus;
  await untilReady();
  docker(
    'exec',
    APP,
    'sh',
    '-c',
    'for p in /proc/[0-9]*; do if tr "\\0" " " < $p/cmdline | grep -q "[a]pps/api/dist/main.js"; then kill -9 ${p#/proc/}; fi; done',
  );
  const after = docker('wait', APP);
  check('ends with an error when one process dies', after === '1', `code ${after}`);
}

try {
  checkContents();
  if (!values.static) {
    await prepareDatabase();
    await checkRunning();
    await checkEndings();
  }
} catch (error) {
  failures += 1;
  console.error(String(error.stderr || error.message || error).replaceAll(password, '…'));
} finally {
  if (!values.static) tryDocker('rm', '-f', '-v', APP, DB);
}
console.info(failures === 0 ? '\nAll checks passed.' : `\n${failures} failed.`);
process.exit(failures === 0 ? 0 : 1);
