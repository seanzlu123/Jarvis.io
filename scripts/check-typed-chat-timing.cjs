// Controlled A/B diagnostic; no application code, provider calls or real input.
// Start two Expo development servers: an isolated archive of 26536bf and the
// instrumented tree. Run:
// node scripts/check-typed-chat-timing.cjs http://localhost:8094 http://localhost:8093
// Cases: original Nova observation sequence, ordinary Stop, and natural finish
// after resolving Stop but before pointerdown (deterministic click-preparation race).
// Each case gets a fresh browser context; both builds use identical fixtures.
//
// Diagnosis (2026-10-06): the original sequence reproduced on clean 26536bf,
// with no latency code in its served bundle. Stop was requested at 28435 ms;
// the player finished/Idle rendered at 29098 ms; pointerdown landed at 29950 ms
// on the SAME composer node, now labeled Send message. A second /chat followed.
// This is a pre-existing automation timing race: the fixture is only 4.04 s
// (13.47 s at 0.3x), while dev animation checks/screenshot/click preparation can
// outlive it. The retained typed text is submitted by the new Send click; no
// stale playback callback revives a cancelled request. Ordinary Stop works.
// No application fix is made: instrumentation did not introduce this behavior.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');

async function check(browser, url, scenario, expectedInstrumented) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference',
  });
  await context.addInitScript(() => {
    const events = [];
    const media = [];
    const state = () => document.querySelector('[data-testid="home-active-planet"]')?.getAttribute('aria-label');
    const note = (event, detail = {}) => events.push({ at: Math.round(performance.now()), event, state: state(), ...detail });
    window.__typedTiming = { events, media, note };
    for (const type of ['pointerdown', 'pointerup', 'click']) {
      document.addEventListener(type, (event) => {
        const label = event.target.closest?.('[aria-label]')?.getAttribute('aria-label');
        if (label === 'Send message' || label === 'Stop current session') note(type, { label });
      }, true);
    }
    let previousState;
    new MutationObserver(() => {
      const nextState = state();
      if (nextState !== previousState) { previousState = nextState; note('state'); }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['aria-label'] });
    const originalPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!media.includes(this)) {
        media.push(this);
        this.playbackRate = 0.3; // Identical to the existing visual harness.
        for (const event of ['playing', 'ended', 'pause']) {
          this.addEventListener(event, () => note('media_' + event, {
            position: this.currentTime, duration: this.duration, rate: this.playbackRate,
          }));
        }
      }
      note('play_requested');
      return originalPlay.call(this);
    };
  });
  const page = await context.newPage();
  const requests = [];
  const latencyLogs = [];
  page.on('console', (message) => {
    if (message.text().startsWith('[jarvis:latency]')) latencyLogs.push(message.text());
  });
  const audio = await fs.readFile(path.join(__dirname, '../assets/voice-previews/echo.mp3'));
  let releaseChat;
  let chatGate = new Promise((resolve) => { releaseChat = resolve; });
  await page.route('http://127.0.0.1:8000/**', async (route) => {
    const request = route.request();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 200, headers });
    const endpoint = new URL(request.url()).pathname;
    requests.push({ endpoint, traceHeader: !!request.headers()['x-jarvis-trace-id'] });
    await page.evaluate((endpoint) => window.__typedTiming.note('request', { endpoint }), endpoint);
    if (endpoint === '/chat') {
      if (chatGate) await chatGate;
      return route.fulfill({ json: { response: 'A mocked Jarvis reply.' }, headers });
    }
    if (endpoint === '/tts') return route.fulfill({ body: audio, contentType: 'audio/mpeg', headers });
    throw new Error('Unexpected route in typed diagnostic');
  });
  const planet = page.getByTestId('home-active-planet');
  const stateIs = (state) => expect(planet).toHaveAttribute('aria-label', `Nova voice planet, ${state}`);
  const transform = (id) => page.getByTestId(id).evaluate((node) => getComputedStyle(node).transform);
  const alive = async () => {
    for (const id of ['voice-planet-interior-particle', 'voice-planet-orbit-particle', 'voice-planet-glisten']) {
      const before = await transform(id);
      await expect.poll(() => transform(id), { timeout: 2000 }).not.toBe(before);
    }
    const core = page.getByTestId('voice-planet-core');
    const before = await core.evaluate((node) => getComputedStyle(node).opacity);
    await expect.poll(() => core.evaluate((node) => getComputedStyle(node).opacity), { timeout: 2200 }).not.toBe(before);
  };
  try {
    const bundleResponse = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('.bundle'));
    await page.goto(url);
    const hasInstrumentation = (await (await bundleResponse).text()).includes('[jarvis:latency]');
    assert.equal(hasInstrumentation, expectedInstrumented, 'A/B must serve distinct source builds');
    await expect(page.getByRole('button', { name: 'Open Voice Lab' })).toBeEnabled();
    await page.getByPlaceholder('Ask anything...').fill('Typed timing fixture.');
    await page.getByLabel('Send message', { exact: true }).click();
    await stateIs('Processing');
    if (scenario === 'original_sequence') { await page.waitForTimeout(7500); await alive(); }
    releaseChat(); chatGate = null;
    await stateIs('Speaking');
    await expect.poll(() => page.evaluate(() => window.__typedTiming.media[0]?.currentTime ?? 0)).toBeGreaterThan(0);
    if (scenario === 'original_sequence') {
      await expect.poll(() => page.getByTestId('voice-planet-state-modifier').evaluate((node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).a)).toBeGreaterThan(1.05);
      await page.waitForTimeout(6500);
      await alive();
      await page.screenshot({ fullPage: true });
    }
    if (scenario === 'finish_before_pointerdown') {
      // Reproduce a target resolved while Speaking but clicked after completion.
      // Seeking shortens the fixture; the real media element emits completion.
      const stop = page.getByLabel('Stop current session', { exact: true });
      await stop.scrollIntoViewIfNeeded();
      const resolvedStop = await stop.elementHandle();
      await page.evaluate(() => window.__typedTiming.note('stop_target_resolved'));
      await page.evaluate(() => {
        const media = window.__typedTiming.media[0];
        media.currentTime = media.duration - 0.1;
      });
      await stateIs('Idle');
      assert.equal(await resolvedStop.getAttribute('aria-label'), 'Send message');
      await resolvedStop.click();
      await expect.poll(() => requests.filter((request) => request.endpoint === '/chat').length).toBe(2);
      await stateIs('Speaking');
    } else {
      await page.evaluate(() => window.__typedTiming.note('stop_attempt'));
      try {
        await page.getByLabel('Stop current session', { exact: true }).click({ timeout: 3000 });
      } catch (error) {
        // A long visual observation may outlive the clip before pointerdown.
        // Only accept that precise outcome, never hide another test failure.
        if (scenario !== 'original_sequence') throw error;
        await stateIs('Idle');
        assert.equal(requests.filter((request) => request.endpoint === '/chat').length, 1);
      }
      try { await stateIs('Idle'); } catch {
        // Preserve evidence of the original failure, then assert it has the
        // same signature as the deterministic race, not an arbitrary timeout.
        assert.equal(requests.filter((request) => request.endpoint === '/chat').length, 2);
        await stateIs('Speaking');
      }
    }
    const events = await page.evaluate(() => window.__typedTiming.events);
    const state = await planet.getAttribute('aria-label');
    assert.equal(latencyLogs.length, 0, 'Typed turns must not emit voice traces');
    assert.ok(requests.every((request) => !request.traceHeader));
    if (scenario === 'ordinary_stop') {
      assert.equal(state, 'Nova voice planet, Idle');
      assert.equal(requests.filter((request) => request.endpoint === '/chat').length, 1);
    }
    console.log(JSON.stringify({ url, hasInstrumentation, scenario, state, requests, events }));
    return { scenario, state, chatCalls: requests.filter((request) => request.endpoint === '/chat').length };
  } catch (error) {
    console.log(JSON.stringify({ url, scenario, requests, events: await page.evaluate(() => window.__typedTiming.events) }));
    throw error;
  } finally {
    releaseChat();
    await context.close();
  }
}

async function main() {
  const urls = process.argv.slice(2);
  assert.equal(urls.length, 2, 'Supply baseline URL followed by instrumented URL');
  const browser = await chromium.launch({ channel: process.env.VOICE_LAB_BROWSER_CHANNEL || 'chrome', headless: true });
  try {
    const results = [];
    for (const [index, url] of urls.entries()) {
      const cases = [];
      for (const scenario of ['original_sequence', 'ordinary_stop', 'finish_before_pointerdown']) cases.push(await check(browser, url, scenario, index === 1));
      results.push(cases);
    }
    // The original long visual sequence is scheduling-sensitive. The controlled
    // normal/race cases must agree across builds to establish attribution.
    assert.deepEqual(results[0].slice(1), results[1].slice(1));
    console.log('PASS: baseline and instrumented builds agree on ordinary Stop and natural-finish-before-pointerdown behavior.');
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
