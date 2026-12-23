import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { startFakeUpstream, type FakeUpstream } from '../apps/api/test/fake-upstream';
import { createPrismaClient } from '../packages/database/dist/index.js';
import { ask, chooseLanguage, openAssistant } from './helpers';

/** The three AI modes in the browser, against stand-ins for every outside service. */

// Codes and keys are typed here. They are made up, but recordings of such forms are a habit
// that nobody should copy.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const PARKING = 'Is there parking at Moc Lan clinic?';
const KEY_API_PORT = process.env['E2E_KEY_API_PORT'] ?? '4101';
let fake: FakeUpstream;
let outside: string[];

test.beforeAll(async () => {
  // Earlier runs of today count towards the limits of the owner.
  const db = createPrismaClient(process.env['DATABASE_URL']);
  await db.$executeRaw`TRUNCATE ai_dispatches, ai_turns, ai_invitations, ai_switches`;
  await db.$executeRaw`DELETE FROM rate_windows WHERE bucket <> 'maintenance'`;
  await db.$disconnect();
  fake = await startFakeUpstream(Number(process.env['E2E_UPSTREAM_PORT'] ?? 4998));
});
test.afterAll(() => fake.close());
test.beforeEach(async ({ context }) => {
  fake.reset();
  outside = [];
  // Each test is another visitor, so none uses up the daily limit of the others.
  const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': ip });
  await context.route(/^https:/, (route) => {
    const url = route.request().url();
    outside.push(new URL(url).host);
    if (!url.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js'))
      return route.abort();
    return route.fulfill({
      contentType: 'text/javascript',
      body: `window.turnstile = {
        render(box, o) {
          box.textContent = 'stand-in';
          setTimeout(() => o.callback('human:' + o.action + ':' + crypto.randomUUID()), 50);
          return 'w';
        },
        remove() {},
      };`,
    });
  });
});

/** What the owner runs to invite somebody. */
function issueInvitation(): string {
  const output = execFileSync(process.execPath, ['apps/api/dist/cli/ai-access.js', 'issue'], {
    encoding: 'utf8',
  });
  return /(?:[0-9A-Z]{5}-){4}[0-9A-Z]{5}/.exec(output)![0];
}

async function redeem(page: Page, code = issueInvitation()) {
  await page.goto('/settings');
  await page.locator('#invitation-code').fill(code);
  await page.getByTestId('ai-redeem').click();
}

/** Forward the API of the web app to the installation that accepts pasted keys. */
async function useKeyInstallation(page: Page) {
  await page.context().route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    url.port = KEY_API_PORT;
    return route.continue({ url: url.href });
  });
}

test('starts in the demo mode, where neither chat nor settings contact anybody @mobile', async ({
  page,
}) => {
  await openAssistant(page);
  await expect(page.getByTestId('ai-mode')).toHaveAttribute('data-mode', 'demo');
  await expect(page.getByTestId('ai-line')).toHaveText('Demo · Nobody pays');
  await ask(page, PARKING);
  await expect(page.getByTestId('source-badge')).toHaveAttribute('data-source', 'rules');
  await page.goto('/settings');
  await expect(page.getByTestId('ai-problem-sponsored')).toHaveText(
    'Enter an invitation code first.',
  );
  await expect(page.locator('#invitation-hint')).toContainText('You get 5 AI turns');
  await expect(page.locator('#invitation-hint')).toContainText('15 minutes');
  expect([fake.chats.length, fake.others.length, outside.length]).toEqual([0, 0, 0]);
});

test('an invitation gives five turns across domains, languages and reloads @mobile', async ({
  page,
}) => {
  await redeem(page, 'WRONG-WRONG-WRONG-WRONG-WRONG');
  await expect(page.getByTestId('ai-message').first()).toContainText('This code is not valid');
  // A typing error can be corrected.
  await expect(page.locator('#invitation-code')).toHaveValue('WRONG-WRONG-WRONG-WRONG-WRONG');
  await redeem(page);
  const quota = page.getByTestId('ai-quota-sponsored');
  await expect(quota).toContainText('5 free AI turns remaining');
  await expect(quota).toContainText(/14:\d\d left/);
  // Redeeming does not switch: the visitor decides when to use it.
  await expect(page.getByTestId('ai-card-demo')).toContainText('In use');
  await page.getByTestId('ai-use-sponsored').click();
  await page.getByTestId('ai-open-chat').click();

  const line = page.getByTestId('ai-line');
  await expect(line).toContainText('Live AI · The site owner pays · 5 free AI turns remaining');
  await ask(page, PARKING);
  await expect(page.getByTestId('assistant-text')).toContainText('stand-in model');
  await expect(page.getByTestId('source-badge')).toHaveAttribute('data-source', 'llm');
  await expect(page.getByTestId('turn-cost')).toHaveText(
    'Paid by the site owner · 2 model requests · $0.00024',
  );
  await expect(line).toContainText('4 free AI turns remaining');

  // Another answer is another turn, and the button says so.
  await page.getByRole('button', { name: 'New answer (uses a turn)' }).click();
  await expect(line).toContainText('3 free AI turns remaining');
  await page.reload();
  await expect(line).toContainText('3 free AI turns remaining');
  await expect(page.getByTestId('assistant-message').first()).toBeVisible();

  await page.goto('/assistant?domain=store');
  await chooseLanguage(page, 'vi');
  await expect(line).toContainText('AI trực tiếp · Chủ trang trả tiền · Còn 3 lượt AI miễn phí');
  await ask(page, 'Chính sách đổi trả thế nào?');
  await expect(line).toContainText('Còn 2 lượt');
  await chooseLanguage(page, 'en');
  await ask(page, 'What is the return policy?');
  await expect(line).toContainText('1 free AI turn remaining');

  // The last turn repairs a failed tool call: three requests, one turn.
  fake.reset();
  fake.onChat = (call) =>
    call.streaming || call.text.includes('Previous tool errors')
      ? undefined
      : { tools: [{ name: 'searchProducts', args: { category: 42 } }] };
  await ask(page, 'And how long does a refund take?');
  await expect(line).toContainText('0 free AI turns remaining');
  expect(fake.chats).toHaveLength(3);

  // No sixth turn: nothing can be sent before the visitor chooses.
  const blocked = page.getByTestId('ai-blocked');
  await expect(blocked).toContainText('All turns of this invitation are used.');
  await expect(page.getByTestId('chat-input')).toBeDisabled();
  await expect(blocked.getByRole('link', { name: 'Use my own key' })).toBeVisible();
  await blocked.getByRole('button', { name: 'Continue in Demo' }).click();
  await expect(page.getByTestId('chat-empty')).toBeVisible();
  await ask(page, 'What is the return policy?');
  await expect(page.getByTestId('source-badge')).toHaveAttribute('data-source', 'rules');
  expect(fake.chats).toHaveLength(3);
  expect(fake.chats.every((c) => c.credential === 'sk-fake-owner')).toBe(true);
});

test('an own account works by sign-in, after a separate consent @mobile', async ({ page }) => {
  await page.goto('/settings');
  const card = page.getByTestId('ai-card-byok');
  await expect(card).toContainText('The provider can charge your account');
  await expect(page.locator('#byok-key')).toHaveCount(0);
  await page.getByTestId('byok-connect').click();
  await expect(page.getByTestId('turnstile-connect')).toHaveText('stand-in');
  await expect(page.getByTestId('byok-connect')).toBeEnabled();
  await page.getByTestId('byok-connect').click();
  await expect(card).toContainText('Connected. Nothing has been charged.');
  await expect(card.getByRole('heading', { name: 'Your own key' })).toBeInViewport();
  await expect(card).toContainText('Limit at the provider: $1.00');
  // Neither code nor state stays in the address bar or the history.
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByTestId('ai-problem-byok')).toContainText('allow paid requests first');
  await expect(page.getByTestId('ai-use-byok')).toHaveCount(0);

  await page.locator('#byok-model').selectOption('anthropic/claude-haiku-5.5');
  await expect(page.getByTestId('byok-allow')).toBeDisabled();
  await page.locator('#byok-limit').fill('9');
  await page.getByTestId('byok-accept').check();
  await expect(page.getByTestId('byok-allow')).toBeDisabled();
  await page.locator('#byok-limit').fill('0.5');
  await page.getByTestId('byok-allow').click();
  await expect(page.getByTestId('ai-quota-byok')).toContainText('20 requests left');
  await expect(card).not.toContainText('Choose a model and a limit to continue');
  await page.getByTestId('byok-test').click();
  await expect(card).toContainText('does not call a model');
  expect(fake.chats).toHaveLength(0);

  await page.getByTestId('ai-use-byok').click();
  await page.getByTestId('ai-open-chat').click();
  await ask(page, PARKING);
  await expect(page.getByTestId('turn-cost')).toHaveText(
    'Paid by you · 2 model requests · $0.00024',
  );
  await expect(page.getByTestId('ai-line')).toContainText('You pay · 18 requests left');
  expect(new Set(fake.chats.map((c) => c.body['model']))).toEqual(
    new Set(['anthropic/claude-haiku-5.5']),
  );

  // A missing report is unknown, not zero.
  fake.onChat = () => ({ usage: null });
  await ask(page, 'And bicycles?');
  await expect(page.getByTestId('turn-cost').last()).toContainText('cost unknown');

  await page.goto('/settings');
  await expect(page.getByTestId('byok-usage')).toContainText('without a reported cost');
  // It needs a new consent before anything else is sent.
  await expect(page.getByTestId('ai-problem-byok')).toBeVisible();
  await page.getByTestId('byok-disconnect').click();
  await expect(card).toContainText('until you revoke it there');
  await expect(page.getByTestId('byok-revoke')).toBeVisible();
  await expect(page.getByTestId('ai-card-demo')).toContainText('In use');
});

test('a conversation stays with its payer and is only readable in another mode', async ({
  page,
}) => {
  await redeem(page);
  await page.getByTestId('ai-use-sponsored').click();
  await page.getByTestId('ai-open-chat').click();
  await ask(page, PARKING);
  const held = page.url();

  // Changing the payer in the middle of an answer cancels it and starts empty.
  fake.onChat = (call) =>
    call.streaming ? { answer: 'word '.repeat(400), pieceMs: 20 } : undefined;
  await page.getByTestId('chat-input').fill('How much is parking at Moc Lan clinic?');
  await page.getByTestId('chat-input').press('Enter');
  await expect(page.getByTestId('assistant-text').last()).toContainText('word');
  await page.getByTestId('ai-mode').click();
  await expect(page.getByTestId('ai-pick-byok')).toBeDisabled();
  await page.getByTestId('ai-pick-demo').check();
  await page.getByTestId('ai-apply').click();
  await expect(page.getByTestId('chat-empty')).toBeVisible();
  await expect.poll(() => fake.chats.at(-1)!.cancelled).toBe(true);
  const sent = fake.chats.length;
  await ask(page, PARKING);
  await expect(page.getByTestId('source-badge')).toHaveAttribute('data-source', 'rules');

  await page.goto(held);
  await expect(page.getByTestId('assistant-text').first()).toContainText('stand-in model');
  await expect(page.getByTestId('ai-blocked')).toContainText('held in the mode “Live AI”');
  await expect(page.getByTestId('chat-input')).toBeDisabled();
  await page.getByRole('button', { name: 'Start a new conversation' }).click();
  await expect(page.getByTestId('chat-input')).toBeEnabled();
  expect(fake.chats).toHaveLength(sent);
});

test('a pasted key is masked, cleared and kept nowhere, with the keyboard only @mobile', async ({
  page,
}) => {
  await useKeyInstallation(page);
  const key = `sk-fake-SENTINEL-${randomUUID()}`;
  const received: string[] = [];
  page.on('response', async (response) => {
    received.push(await response.text().catch(() => ''));
  });
  page.on('console', (message) => received.push(message.text()));

  await page.goto('/settings');
  await chooseLanguage(page, 'vi');
  await page.getByTestId('byok-method-oauth').focus();
  await page.keyboard.press('ArrowRight');
  const field = page.locator('#byok-key');
  await expect(field).toHaveAttribute('type', 'password');
  await page.keyboard.press('Tab');
  await expect(field).toBeFocused();
  await page.keyboard.insertText(key);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Ẩn khóa' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(field).toHaveAttribute('type', 'text');
  await field.press('Enter');
  await expect(page.getByTestId('ai-card-byok')).toContainText('Đã kết nối, chưa phát sinh');

  await page.locator('#byok-limit').fill('0,5');
  await page.getByTestId('byok-accept').press('Space');
  await page.getByTestId('byok-allow').press('Enter');
  await expect(page.getByTestId('ai-quota-byok')).toContainText('còn 20 yêu cầu');
  await page.getByTestId('ai-use-byok').press('Enter');
  await page.getByTestId('ai-open-chat').press('Enter');

  // The provider repeats the key in an error.
  fake.onChat = () => ({ status: 401, raw: `{"error":{"message":"bad key ${key}"}}` });
  await ask(page, 'Phòng khám Mộc Lan có chỗ gửi xe không?');
  await expect(page.getByTestId('source-badge')).toHaveAttribute('data-source', 'fallback');
  await expect(page.getByTestId('ai-blocked')).toContainText('không chấp nhận khóa này');
  expect(fake.chats.map((c) => c.credential)).toEqual([key]);

  const kept = await page.evaluate(async () => {
    const databases = await indexedDB.databases();
    const caches = await window.caches.keys();
    return JSON.stringify([
      { ...localStorage },
      { ...sessionStorage },
      document.cookie,
      location.href,
      document.documentElement.outerHTML,
      databases,
      caches,
    ]);
  });
  const cookies = JSON.stringify(await page.context().cookies());
  for (const text of [kept, cookies, ...received]) expect(text).not.toContain('SENTINEL');
});

test('a human check that does not load can be tried again', async ({ page, context }) => {
  let blocked = true;
  await context.route('https://challenges.cloudflare.com/**', (route) =>
    blocked ? route.abort() : route.fallback(),
  );
  await page.goto('/settings');
  await page.locator('#invitation-code').fill(issueInvitation());
  await expect(page.getByText('The check could not be loaded.')).toBeVisible();
  await expect(page.getByTestId('ai-redeem')).toBeDisabled();
  blocked = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByTestId('ai-redeem').click();
  await expect(page.getByTestId('ai-quota-sponsored')).toContainText('5 free AI turns remaining');
});

test('says why a mode is off', async ({ page }) => {
  await page.route('**/api/ai/status', async (route) => {
    const response = await route.fetch();
    const status = await response.json();
    status.sponsored = { enabled: false, reason: 'AI_MODE_DISABLED', model: null, grant: null };
    status.byok = { ...status.byok, enabled: false, reason: 'AI_MODE_DISABLED', providers: [] };
    await route.fulfill({ response, json: status });
  });
  await page.goto('/settings');
  for (const mode of ['sponsored', 'byok']) {
    const card = page.getByTestId(`ai-card-${mode}`);
    await expect(card).toContainText('This mode is not switched on for this site.');
    await expect(card.getByRole('button')).toHaveCount(0);
  }
});
