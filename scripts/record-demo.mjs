// Records the demo videos in the real app. Opt-in; tests and CI never run it.
//
//   pnpm demo:record [--out <folder>] [--only highlight,booking] [--gifs] [--no-build]
//
// By default the app runs in mock mode: rules answer, no language model is called. Each
// video starts with a card that says so. The scenes about the paid modes talk to a stand-in
// for the provider on this machine, and a banner says so in every frame. A live take sends
// paid requests and needs:
//
//   pnpm demo:record --live --paid-gateway <host> --max-requests <n>
//
// It uses LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, LLM_API_PROTOCOL and LLM_REASONING_EFFORT.
// The API then talks to a proxy on this machine, which holds the key, passes on at most <n>
// requests, never retries, and writes the counts to live-audit.json. The evaluation ledger
// and .env are not touched. If any request fails or is refused, or if the model did not answer
// every typed message of every scene, no video is written. Videos and frames are written
// outside the repository; --gifs also refreshes the GIFs in docs/screenshots.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { startFakeUpstream } from '../apps/api/test/fake-upstream.ts';
import { assertLiveScene, recordedReply } from '../evaluations/src/live-take.ts';
import { fromDotEnv, isolatedEnv, prepare, run } from './e2e.mjs';

const { values: options } = parseArgs({
  options: {
    out: { type: 'string', default: '../DomainPilot-AI-Demo/English-v2' },
    only: { type: 'string' },
    gifs: { type: 'boolean', default: false },
    'no-build': { type: 'boolean', default: false },
    live: { type: 'boolean', default: false },
    'paid-gateway': { type: 'string' },
    'max-requests': { type: 'string' },
  },
});

const SIZE = { width: 1280, height: 800 };
const SCALE = 1.5;
const FPS = 30;
const out = resolve(options.out);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** What a person does: move the pointer, click, type, read. Every reply comes from the app. */
function actor(page, web) {
  const last = (id) => page.getByTestId(id).last();
  const point = async (target) => {
    await target.scrollIntoViewIfNeeded();
    await pause(250);
    const box = await target.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 24 });
    await pause(200);
  };
  const click = async (target, wait = 700) => {
    await point(target);
    await target.click();
    await pause(wait);
  };
  const settled = async () => {
    await page.getByTestId('stop-button').waitFor({ state: 'detached', timeout: 60_000 });
    await pause(300);
  };
  const ask = async (text, read = 2200) => {
    const input = page.getByTestId('chat-input');
    await click(input, 100);
    await input.pressSequentially(text, { delay: 32 });
    await pause(250);
    await input.press('Enter');
    await page
      .getByTestId('stop-button')
      .waitFor({ timeout: 2000 })
      .catch(() => {});
    await settled();
    await pause(read);
  };
  const open = async (path) => {
    await page.goto(web + path);
    await page.waitForLoadState('networkidle');
    await pause(500);
  };
  /** Scroll the message list slowly enough to read. */
  const scroll = async (by) => {
    const list = page.locator('[data-message-list]');
    const box = await list.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
    for (let i = 0; i < 20; i += 1) {
      await page.mouse.wheel(0, by / 20);
      await pause(25);
    }
    await pause(500);
  };
  return { page, last, click, ask, open, pause, point, scroll, settled };
}

/** What the owner runs to invite somebody. The code never appears in a recording. */
function issueInvitation() {
  const output = execFileSync(process.execPath, ['apps/api/dist/cli/ai-access.js', 'issue'], {
    encoding: 'utf8',
    env,
  });
  return /(?:[0-9A-Z]{5}-){4}[0-9A-Z]{5}/.exec(output)[0];
}

/** Redeem an invitation and use all turns but one, before the camera runs. */
async function almostUsedInvitation(page, web) {
  await page.goto(`${web}/settings`);
  await page.locator('#invitation-code').fill(issueInvitation());
  await page.getByTestId('ai-redeem').click();
  await page.getByTestId('ai-use-sponsored').click();
  await page.getByTestId('ai-open-chat').click();
  for (let left = 4; left >= 1; left -= 1) {
    await page.getByTestId('chat-input').fill('Is there parking at Moc Lan clinic?');
    await page.getByTestId('chat-input').press('Enter');
    await page
      .getByText(new RegExp(`${left} free AI turns? remaining`))
      .first()
      .waitFor();
    await page.getByTestId('stop-button').waitFor({ state: 'detached' });
  }
}

const SIMULATED = {
  subtitle: 'Recorded with a stand-in for the provider: no account, no key, no model, no cost',
  simulated: true,
  offlineOnly: true,
};

async function bookFirstSlot({ page, last, click, ask, pause, settled }) {
  await ask('Find a dermatologist in Cau Giay', 1800);
  await click(page.getByTestId('provider-card').first().getByTestId('slot-chip').first(), 100);
  await last('confirmation-card').waitFor();
  await settled();
  await pause(1000);
  await click(last('patient-name'), 100);
  await last('patient-name').fill('');
  await last('patient-name').pressSequentially('Alex Demo', { delay: 45 });
  await click(last('confirm-button'), 300);
  await last('reference-code').waitFor();
  await pause(2000);
}

const eligibleItem = (page) =>
  page.getByTestId('order-card').filter({ hasText: 'Relay Headset' }).getByTestId('return-button');

const SCENES = {
  highlight: {
    file: '00-DomainPilot-AI-Highlights',
    gif: 'domainpilot-highlights',
    title: 'DomainPilot AI',
    subtitle: 'One assistant, two separate demos: healthcare booking and store support',
    async play(a) {
      const { page, last, click, ask, pause } = a;
      await bookFirstSlot(a);
      await click(page.getByTestId('domain-store').first(), 1300);
      await ask('Show me wireless headphones under 2,000,000 VND', 1700);
      await ask('Compare the first two', 2200);
      await ask('Can I return an unopened headset?', 1500);
      await click(last('citations').getByRole('link').first(), 2600);
      await page.goBack();
      await page.getByTestId('chat-input').waitFor();
      await pause(700);
      await ask('I want to return an order', 900);
      await click(eligibleItem(page), 300);
      await last('return-card').waitFor();
      await pause(2600);
      await click(page.getByTestId('locale-vi').first(), 900);
      await click(page.getByTestId('new-chat').first(), 600);
      await ask('Tìm tai nghe không dây dưới 2 triệu', 2400);
    },
  },
  booking: {
    file: '01-Healthcare-booking',
    gif: 'healthcare-booking',
    title: 'Healthcare · Book an appointment',
    subtitle: 'Nothing is booked until the user confirms',
    start: '/assistant?domain=healthcare',
    async play(a) {
      await bookFirstSlot(a);
      await a.click(a.page.getByRole('link', { name: 'Appointments' }).first(), 2600);
    },
  },
  manage: {
    // No model takes part in it, so a live take could not be called live.
    offlineOnly: true,
    file: '05-Healthcare-reschedule-and-cancel',
    gif: 'healthcare-manage',
    title: 'Healthcare · Change an appointment',
    subtitle: 'Moving and cancelling each need a confirmation of their own',
    start: '/assistant?domain=healthcare',
    prepare: (a) => bookFirstSlot(a),
    begin: '/appointments',
    async play({ page, last, click, pause }) {
      const item = page.getByTestId('appointment-item').first();
      await pause(900);
      await click(item.getByRole('button', { name: 'Reschedule' }), 1200);
      await click(item.getByTestId('slot-time').last(), 1500);
      await click(item.getByTestId('confirm-button'), 2600);
      await click(item.getByRole('button', { name: 'Cancel', exact: false }).last(), 1500);
      await click(last('confirm-button'), 3000);
    },
  },
  doctors: {
    file: '06-Healthcare-comparison',
    gif: 'healthcare-comparison',
    title: 'Healthcare · Compare providers',
    subtitle: 'Fees, languages and opening hours; never a medical ranking',
    start: '/assistant?domain=healthcare',
    async play({ page, click, ask, pause, settled }) {
      await ask('Find a dentist', 1500);
      const boxes = page.getByTestId('provider-card').getByRole('checkbox');
      await click(boxes.nth(0), 400);
      await click(boxes.nth(1), 600);
      await click(page.getByTestId('compare-button'), 300);
      await page.getByTestId('comparison-card').waitFor();
      await settled();
      await pause(3600);
    },
  },
  limits: {
    // No model takes part in it, so a live take could not be called live.
    offlineOnly: true,
    file: '07-Limits-of-the-assistant',
    gif: 'assistant-limits',
    title: 'Limits of the assistant',
    subtitle: 'Fixed rules answer medical questions and emergencies before any model could',
    start: '/assistant?domain=healthcare',
    async play({ ask }) {
      await ask('What should I take for a headache?', 3200);
      await ask('My father has severe chest pain and cannot breathe', 3800);
    },
  },
  mobile: {
    file: '08-Mobile',
    gif: 'mobile',
    title: 'On a phone',
    subtitle: 'The same assistant in Vietnamese',
    start: '/assistant?domain=healthcare',
    size: { width: 392, height: 784 },
    async prepare({ page }) {
      await page.goto(`${env.WEB_ORIGIN}/settings`);
      await page.getByTestId('locale-vi').first().click();
      await pause(500);
    },
    begin: '/assistant?domain=healthcare',
    async play({ page, ask, click, last, settled }) {
      await ask('Tìm bác sĩ da liễu ở Cầu Giấy', 2200);
      await ask('Chỉ lấy bác sĩ nói tiếng Anh', 2200);
      await click(page.getByTestId('provider-card').last().getByTestId('slot-chip').first(), 100);
      await last('confirmation-card').waitFor();
      await settled();
      await pause(2600);
    },
  },
  invitation: {
    ...SIMULATED,
    file: '09-Invitation-and-turn-limit-simulated',
    gif: 'ai-mode-invitation',
    title: 'Live AI by invitation',
    prepare: ({ page }) => almostUsedInvitation(page, env.WEB_ORIGIN),
    begin: '/settings',
    async play({ page, click, ask, open }) {
      await pause(1600);
      await open('/assistant?domain=healthcare');
      await ask('Is there parking at Moc Lan clinic?', 3200);
      await click(page.getByTestId('ai-blocked').getByRole('button').first(), 1500);
      await ask('Is there parking at Moc Lan clinic?', 3000);
    },
  },
  byok: {
    ...SIMULATED,
    file: '10-Own-provider-account-simulated',
    gif: 'ai-mode-own-account',
    title: 'Paying with an own provider account',
    begin: '/settings',
    async play({ page, click, ask, open, point }) {
      await click(page.getByTestId('byok-connect'), 300);
      await page.getByTestId('byok-allow').waitFor();
      await pause(1800);
      const limit = page.locator('#byok-limit');
      await click(limit, 100);
      await limit.fill('');
      await limit.pressSequentially('0.50', { delay: 120 });
      await click(page.getByTestId('byok-accept'), 500);
      await click(page.getByTestId('byok-allow'), 900);
      await point(page.getByTestId('byok-usage'));
      await pause(2000);
      await click(page.getByTestId('ai-use-byok'), 600);
      await click(page.getByTestId('ai-open-chat'), 900);
      await ask('Is there parking at Moc Lan clinic?', 3200);
      await open('/settings');
      await point(page.getByTestId('byok-usage'));
      await pause(2200);
      await click(page.getByTestId('byok-disconnect'), 2800);
    },
  },
  compare: {
    file: '02-Store-search-and-comparison',
    gif: 'store-comparison',
    title: 'Store support · Search and compare',
    subtitle: 'Follow-up questions keep the price limit and the selected products',
    start: '/assistant?domain=store',
    async play({ ask }) {
      await ask('Show me wireless headphones under 2,000,000 VND', 3200);
      await ask('Compare the first two', 3800);
      await ask('Which one is in stock?', 3600);
    },
  },
  sources: {
    file: '03-Store-source-verification',
    gif: 'store-sources',
    title: 'Store support · Check the source',
    subtitle: 'Answers cite the store policy, or say that it has no answer',
    start: '/assistant?domain=store',
    async play({ page, last, click, ask, pause }) {
      await ask('Can I return an unopened headset?', 2400);
      await click(last('citations').getByRole('link').first(), 3600);
      await page.goBack();
      await page.getByTestId('chat-input').waitFor();
      await pause(900);
      await ask('Do you offer gift wrapping?', 3200);
    },
  },
  return: {
    file: '04-Store-confirmed-return',
    gif: 'store-return',
    title: 'Store support · Request a return',
    subtitle: 'Simulated: one request after the user confirms, no refund and no shipment',
    start: '/assistant?domain=store',
    async play({ page, last, click, ask, pause }) {
      await ask('I want to return an order', 2000);
      await click(eligibleItem(page), 300);
      await last('return-card').waitFor();
      await pause(2400);
      await click(last('unopened'), 600);
      await click(last('confirm-return'), 300);
      await last('return-result').waitFor();
      await pause(2600);
      await click(last('return-result').getByRole('link'), 500);
      await page.getByTestId('return-reference').waitFor();
      await page.getByTestId('return-reference').scrollIntoViewIfNeeded();
      await pause(2800);
    },
  },
};

/** The pointer is drawn into the page, because a screencast does not contain the real one. */
function drawPointer() {
  const add = () => {
    if (window.top !== window || document.getElementById('recording-pointer')) return;
    const pointer = document.createElement('div');
    pointer.id = 'recording-pointer';
    pointer.setAttribute('aria-hidden', 'true');
    pointer.style.cssText =
      'position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;' +
      `transform:translate(${sessionStorage.getItem('px') ?? 900}px,${sessionStorage.getItem('py') ?? 500}px)`;
    pointer.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 2l15 11-7 1-4 7z" fill="#111" stroke="#fff" stroke-width="1.6"/></svg>';
    document.documentElement.append(pointer);
    addEventListener(
      'mousemove',
      (event) => {
        sessionStorage.setItem('px', event.clientX);
        sessionStorage.setItem('py', event.clientY);
        pointer.style.transform = `translate(${event.clientX}px,${event.clientY}px)`;
      },
      { capture: true, passive: true },
    );
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', add);
  else add();
}

/** In every frame, because a GIF or a still picture is seen without its title card. */
function drawBanner() {
  const add = () => {
    if (window.top !== window || document.getElementById('recording-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'recording-banner';
    banner.textContent = 'Simulated provider\nNo real account, key or model';
    banner.style.cssText =
      'position:fixed;left:12px;bottom:12px;z-index:2147483646;pointer-events:none;background:#b45309;' +
      'color:#fff;font:600 14px/1.35 system-ui,sans-serif;padding:7px 14px;border-radius:8px;white-space:pre';
    document.documentElement.append(banner);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', add);
  else add();
}

const titleCard = ({ title, subtitle }, label) => `<!doctype html><meta charset="utf-8">
<body style="margin:0;height:100vh;display:grid;place-content:center;text-align:center;gap:18px;
background:#0f766e;color:#fff;font-family:system-ui,sans-serif">
<div style="font-size:52px;font-weight:700">${title}</div>
<div style="font-size:24px;opacity:.92">${subtitle}</div>
<div style="font-size:19px;margin-top:22px;padding:10px 20px;border:1px solid #ffffff80;border-radius:99px;justify-self:center">${label}</div>`;

async function record(browser, scene, web, label, frames) {
  const size = scene.size ?? SIZE;
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: SCALE,
    locale: 'en-US',
    timezoneId: 'Asia/Ho_Chi_Minh',
  });
  await context.addInitScript(drawPointer);
  if (scene.simulated) await context.addInitScript(drawBanner);
  const page = await context.newPage();
  // Load the app before the camera runs, so that no wait has to be cut.
  await page.goto(web + (scene.start ?? '/assistant?domain=healthcare'));
  await page.waitForLoadState('networkidle');
  await scene.prepare?.(actor(page, web));
  if (scene.begin) await actor(page, web).open(scene.begin);
  const replies = [];
  page.on('requestfinished', (request) => {
    if (new URL(request.url()).pathname !== '/api/chat') return;
    replies.push(
      request
        .response()
        .then((response) => response.text())
        .then((text) => recordedReply(request.postData(), text)),
    );
  });

  const card = await context.newPage();
  await card.setViewportSize(size);
  await card.setContent(titleCard(scene, label));
  await card.screenshot({ path: join(frames, 'title.jpg'), type: 'jpeg', quality: 95 });
  await card.close();

  const times = [];
  const writes = [];
  const cdp = await context.newCDPSession(page);
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const name = `f${String(times.length).padStart(5, '0')}.jpg`;
    times.push([name, metadata.timestamp]);
    writeFileSync(join(frames, name), Buffer.from(data, 'base64'));
    writes.push(cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {}));
  });
  await page.bringToFront();
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 95,
    maxWidth: size.width * SCALE,
    maxHeight: size.height * SCALE,
  });
  await pause(600);
  await scene.play(actor(page, web));
  await pause(400);
  const end = Date.now() / 1000;
  await cdp.send('Page.stopScreencast');
  await Promise.all(writes);
  const answered = await Promise.all(replies);
  await context.close();

  const list = [];
  times.forEach(([name, at], i) => {
    const next = times[i + 1]?.[1] ?? Math.max(end, at + 0.5);
    list.push(`file '${name}'`, `duration ${(next - at).toFixed(4)}`);
  });
  list.push(`file '${times.at(-1)[0]}'`);
  writeFileSync(join(frames, 'list.txt'), list.join('\n'));
  return answered;
}

function ffmpeg(...args) {
  return new Promise((done, fail) => {
    const child = spawn('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
    let errors = '';
    child.stderr.on('data', (data) => (errors += data));
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(`ffmpeg: ${errors}`))));
  });
}

const TITLE_SECONDS = 2.4;

function encode(frames, file, size = SIZE) {
  const picture = `scale=${size.width * SCALE}:${size.height * SCALE}:flags=lanczos,fps=${FPS},format=yuv420p,setsar=1`;
  return ffmpeg(
    ...['-loop', '1', '-t', String(TITLE_SECONDS), '-i', join(frames, 'title.jpg')],
    ...['-f', 'concat', '-safe', '0', '-i', join(frames, 'list.txt')],
    ...['-filter_complex', `[0]${picture}[title];[1]${picture}[app];[title][app]concat=n=2`],
    ...['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-movflags', '+faststart', file],
  );
}

/** The GIF leaves out the title card; the README says what it shows and how it was made. */
function encodeGif(video, file, size = SIZE) {
  return ffmpeg(
    ...['-ss', String(TITLE_SECONDS), '-i', video, '-filter_complex'],
    `fps=8,scale=${Math.min(960, size.width)}:-1:flags=lanczos,split[a][b];` +
      '[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
    ...['-loop', '0', file],
  );
}

async function liveSettings() {
  const setting = (name) => process.env[name] || fromDotEnv(name) || '';
  const baseUrl = setting('LLM_BASE_URL');
  const host = URL.canParse(baseUrl) ? new URL(baseUrl).host : null;
  if (!host || options['paid-gateway'] !== host)
    throw new Error('--live needs --paid-gateway <host> with the host of LLM_BASE_URL');
  if (!options['max-requests']) throw new Error('--live needs --max-requests <n>');
  const missing = ['LLM_API_KEY', 'LLM_MODEL'].filter((name) => !setting(name));
  if (missing.length > 0) throw new Error(`--live needs ${missing.join(' and ')}`);
  const { startBudgetProxy } = await import('../evaluations/src/budget-proxy.ts');
  const proxy = await startBudgetProxy({
    baseUrl,
    apiKey: setting('LLM_API_KEY'),
    maxRequests: Number(options['max-requests']),
  });
  return {
    proxy,
    model: setting('LLM_MODEL'),
    label: `Live recording · ${setting('LLM_MODEL')}`,
    env: {
      LLM_PROVIDER: 'openai-compatible',
      LLM_BASE_URL: proxy.url,
      LLM_API_KEY: 'held-by-the-recording-proxy',
      LLM_MODEL: setting('LLM_MODEL'),
      LLM_API_PROTOCOL: setting('LLM_API_PROTOCOL'),
      LLM_REASONING_EFFORT: setting('LLM_REASONING_EFFORT'),
      LLM_MAX_RETRIES: '0',
      EMBEDDING_PROVIDER: 'local',
      EMBEDDING_OFFLINE: 'true',
      RETRIEVAL_MODE: 'hybrid',
    },
  };
}

/** After a failed or refused request the rules answer: such a take is not a live recording. */
function assertModelAnswered({ sent, refused, statuses }) {
  const failed = Object.keys(statuses).filter((status) => !/^2\d\d$/.test(status));
  if (sent === 0 || refused > 0 || failed.length > 0)
    throw new Error(
      `No live video written: ${sent} requests sent, ${refused} refused, failed: ${failed.join(', ') || 'none'}`,
    );
}

async function waitFor(url) {
  for (let i = 0; i < 120; i += 1) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await pause(500);
  }
  throw new Error(`${url} did not start`);
}

const live = options.live ? await liveSettings() : null;
const stand = live ? null : await startFakeUpstream();
/** Only for the API: a made-up key, and every request goes to the stand-in on this machine. */
const simulation = stand && {
  NODE_ENV: 'test',
  AI_TEST_UPSTREAM: stand.url,
  AI_BYOK_ENABLED: 'true',
  AI_SPONSORED_ENABLED: 'true',
  SPONSORED_PROVIDER: 'openrouter',
  SPONSORED_MODEL: 'openai/gpt-6-luna',
  SPONSORED_API_KEY: 'sk-fake-owner',
  SPONSORED_MONTHLY_BUDGET_USD: '1',
};
if (stand)
  stand.onChat = (call) => ({
    tools: [
      { name: 'searchKnowledgeBase', args: { query: call.text.split('\n')[0], language: 'en' } },
    ],
    delayMs: 500,
    pieceMs: 45,
    answer: 'This is a simulated reply from the stand-in provider. The clinic has parking [1].',
  });
const env = { ...isolatedEnv(), ...live?.env };
const names =
  options.only?.split(',') ?? Object.keys(SCENES).filter((n) => !live || !SCENES[n].offlineOnly);
for (const name of names)
  if (!SCENES[name] || (live && SCENES[name].offlineOnly))
    throw new Error(`Unknown scene: ${name}`);
const labelOf = (scene) => {
  if (live) return live.label;
  return scene.simulated
    ? 'Offline recording · simulated provider, no language model'
    : 'Offline recording · rule-only mode, no language model';
};

if (!options['no-build']) prepare(env);
if (live) run('pnpm', ['ai:ingest', '--embeddings', 'local'], env);

if (stand) {
  // Earlier takes of today count towards the limits. The name of the database ends in "_test".
  const { createPrismaClient } = await import('../packages/database/dist/index.js');
  const db = createPrismaClient(env.DATABASE_URL);
  await db.$executeRaw`TRUNCATE ai_dispatches, ai_turns, ai_invitations, ai_switches`;
  await db.$executeRaw`DELETE FROM rate_windows WHERE bucket <> 'maintenance'`;
  await db.$disconnect();
}

const start = (command, args, cwd, more) =>
  spawn(command, args, { cwd, env: { ...env, ...more }, stdio: 'ignore' });
// Started directly, not through pnpm, so that stopping them leaves no child behind.
const servers = [
  start('node', ['dist/main.js'], 'apps/api', simulation),
  start('node', ['node_modules/next/dist/bin/next', 'start', '-p', env.E2E_WEB_PORT], 'apps/web'),
];

const stopServers = () => servers.forEach((server) => server.kill());
/** What was sent and paid for, whatever happens to the videos. */
function writeAudit() {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'live-audit.json'), `${JSON.stringify(live.proxy.audit, null, 2)}\n`);
  console.info('Paid requests:', live.proxy.audit);
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopServers();
    if (live) writeAudit();
    process.exit(1);
  });

const work = mkdtempSync(join(tmpdir(), 'domainpilot-recording-'));
try {
  await Promise.all([waitFor(`${env.API_ORIGIN}/api/health`), waitFor(env.WEB_ORIGIN)]);
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL });
  // Filmed one after another; encoded together afterwards, so that it cannot slow the app.
  for (const name of names) {
    mkdirSync(join(work, name));
    const scene = SCENES[name];
    const sent = stand?.chats.length;
    const replies = await record(browser, scene, env.WEB_ORIGIN, labelOf(scene), join(work, name));
    if (live) assertLiveScene(name, live.model, replies);
    else if (!scene.simulated && stand.chats.length !== sent)
      throw new Error(`Scene "${name}" is labelled rule-only but contacted the stand-in`);
    console.info(`filmed ${name}`);
  }
  await browser.close();
  stopServers();
  if (live) assertModelAnswered(live.proxy.audit);
  await Promise.all(
    names.map(async (name) => {
      const { file, gif, size } = SCENES[name];
      const video = join(out, `${file}${live ? '-live' : '-offline'}.mp4`);
      await encode(join(work, name), video, size);
      if (options.gifs) await encodeGif(video, resolve(`docs/screenshots/${gif}.gif`), size);
      console.info(video);
    }),
  );
} finally {
  stopServers();
  await stand?.close();
  rmSync(work, { recursive: true, force: true });
  if (live) {
    await live.proxy.close();
    writeAudit();
  }
}
