import { chromium } from 'playwright';
import { createJiti } from 'jiti';
import { randomBytes } from 'node:crypto';
import { mkdir, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const out = path.resolve('design-review/strategy-search/verification-h27-b');
const root = '/private/tmp/rextora-h27-preview.PYRpAh';
process.env.REXTORA_DATA_DIR = root;
process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, 'strategy-search');
const jiti = createJiti(import.meta.url, { alias: { '@': process.cwd() } });
const { createUser } = await jiti.import('../../../src/lib/rextora/auth/userStore.ts');
const { createDefaultOperatorFormState, operatorFormToCreateBody } = await jiti.import('../../../components/rextora/strategySearch/formDefaults.ts');
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
try {
  const reference = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await reference.goto(pathToFileURL('/Users/macdoong/Downloads/REXTORA_H26_RESEARCH.html').href);
  await reference.locator('#pause').click();
  for (const t of [0, 20, 43, 65, 72, 79, 80]) {
    await reference.evaluate(t => { seek(t); window.scrollTo(0, 0); }, t);
    await reference.screenshot({ path: path.join(out, `h26-${t}.png`) });
  }
  await reference.setViewportSize({ width: 390, height: 844 });
  await reference.evaluate(() => { seek(43); window.scrollTo(0, 0); });
  await reference.screenshot({ path: path.join(out, 'h26-mobile.png') });
  const recording = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: out, size: { width: 1440, height: 900 } } });
  const refVideo = await recording.newPage();
  await refVideo.goto(pathToFileURL('/Users/macdoong/Downloads/REXTORA_H26_RESEARCH.html').href);
  const video = refVideo.video();
  // The reference is a demo; record its own native-speed playback, not production data.
  const finishReference = (async () => {
    await refVideo.waitForFunction(() => typeof t !== 'undefined' && t >= 80, null, { timeout: 100000 });
    await recording.close();
    if (video) await rename(await video.path(), path.join(out, 'h26-reference.webm'));
  })();
  const username = 'h27b-before-' + randomBytes(4).toString('hex');
  const password = randomBytes(32).toString('base64url');
  await createUser({ username, password, displayName: 'H27-B 격리 검증', role: 'ceo' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const origin = 'http://127.0.0.1:3108';
  const login = await context.request.post(origin + '/api/rextora/auth/login', { data: { username, password }, headers: { Origin: origin } });
  if (!login.ok()) throw new Error('isolated login failed');
  const form = Object.assign(createDefaultOperatorFormState(), { periodPreset: 'custom', availableFromDate: '2026-11-28', availableToDate: '2026-12-04', searchName: 'H27-B baseline', depthProfile: 'fast', candidateBudgetOverride: '24', maxExperimentsOverride: '24', maxRuntimeMinutesOverride: '1.25', stressEnabled: false, jitterEnabled: false });
  const created = await context.request.post(origin + '/api/rextora/strategy-search', { data: operatorFormToCreateBody(form), headers: { 'Idempotency-Key': username } });
  if (!created.ok()) throw new Error('isolated job creation failed');
  const id = (await created.json()).data.id;
  const page = await context.newPage();
  await page.goto(origin + '/strategy-search?jobId=' + encodeURIComponent(id));
  await page.getByTestId('ss-v5-terminal').waitFor();
  await page.screenshot({ path: path.join(out, 'h27-before.png') });
  await page.getByRole('button', { name: '즉시 시작', exact: true }).click();
  await page.locator('.h26-scene').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(out, 'h27-before-active.png') });
  await page.waitForTimeout(12000);
  await context.close();
  await finishReference;
} finally { await browser.close(); }
