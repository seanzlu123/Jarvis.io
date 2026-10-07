// Browser integration against an exported web build. Provider requests are
// intercepted; real bundled ElevenLabs MP3s play through the browser player.
// Paid provider smoke tests live separately in generate-voice-previews.py.
// Run after: npm exec expo export -- --platform web
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');

async function main() {
  const latencyOnly = process.env.VOICE_LATENCY_ONLY === '1';
  if (latencyOnly && !process.env.VOICE_LAB_URL) throw new Error('Latency-only checks require a development VOICE_LAB_URL.');
  const root = path.resolve(__dirname, '../dist');
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-voice-lab-'));
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const file = path.resolve(
      root,
      '.' +
        decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname),
    );
    if (!file.startsWith(root + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const body = await fs.readFile(file);
      const types = {
        '.html': 'text/html',
        '.js': 'application/javascript',
        '.mp3': 'audio/mpeg',
        '.ico': 'image/x-icon',
      };
      response.writeHead(200, {
        'Content-Type': types[path.extname(file)] || 'application/octet-stream',
        'Content-Length': body.length,
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    // Use installed Chrome by default; set VOICE_LAB_BROWSER_CHANNEL=chromium
    // after `npx playwright install chromium` on machines without Chrome.
    browser = await chromium.launch({
      channel: process.env.VOICE_LAB_BROWSER_CHANNEL || 'chrome',
      headless: true,
    });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'no-preference',
    });
    await context.addInitScript(() => {
      window.__previewMedia = [];
      const original = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (!window.__previewMedia.includes(this))
          window.__previewMedia.push(this);
        if (window.__slowResponseOnce && this.src.startsWith('blob:')) {
          this.playbackRate = 0.3;
          window.__slowResponseOnce = false;
        }
        return original.call(this);
      };
      // Deterministic microphone fixture: real MediaStream/MediaRecorder and
      // Expo metering, but no hardware access, speech recognition, or API cost.
      window.__syntheticMics = [];
      navigator.mediaDevices.getUserMedia = async () => {
        const audioContext = new AudioContext();
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        const destination = audioContext.createMediaStreamDestination();
        gain.gain.value = 0;
        oscillator.connect(gain).connect(destination);
        oscillator.start();
        await audioContext.resume();
        const track = destination.stream.getAudioTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => {
          if (track.readyState === 'ended') return;
          stop();
          oscillator.stop();
          void audioContext.close();
        };
        window.__syntheticMics.push({ audioContext, gain, track });
        return destination.stream;
      };
      window.__pulseMic = () => {
        const mic = window.__syntheticMics.findLast(
          (item) => item.track.readyState === 'live',
        );
        if (!mic) throw new Error('No active synthetic microphone');
        const now = mic.audioContext.currentTime;
        // Speech, short pause, resumed speech, then endpointing silence.
        mic.gain.gain.setValueAtTime(0.14, now);
        mic.gain.gain.setValueAtTime(0, now + 0.55);
        mic.gain.gain.setValueAtTime(0.14, now + 0.8);
        mic.gain.gain.setValueAtTime(0, now + 1.35);
      };
    });
    const page = await context.newPage();
    const errors = [];
    const apiRequests = [];
    const latencySummaries = [];
    page.on('console', (message) => {
      const prefix = '[jarvis:latency] ';
      if (message.text().startsWith(prefix)) {
        latencySummaries.push(JSON.parse(message.text().slice(prefix.length)));
      }
    });
    let chatGate = null;
    let failChatOnce = false;
    page.on('pageerror', (error) => errors.push(error.message));
    const audio = await fs.readFile(
      path.resolve(__dirname, '../assets/voice-previews/echo.mp3'),
    );
    await page.route('http://127.0.0.1:8000/**', async (route) => {
      const request = route.request();
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': '*',
      };
      if (request.method() === 'OPTIONS')
        return route.fulfill({ status: 200, headers });
      const traceId = request.headers()['x-jarvis-trace-id'];
      if (traceId) {
        const stage = request.url().endsWith('/chat') ? 'llm' : request.url().endsWith('/stt') ? 'stt' : 'tts';
        headers['x-jarvis-trace-id'] = traceId;
        headers['server-timing'] = `${stage}_provider;dur=1.250`;
        headers['access-control-expose-headers'] = 'X-Jarvis-Trace-Id, Server-Timing';
      }
      apiRequests.push({
        url: request.url(),
        traceId,
        body: request.headers()['content-type']?.includes('application/json')
          ? request.postDataJSON()
          : { multipart: true },
      });
      if (request.url().endsWith('/chat')) {
        if (chatGate) await chatGate;
        if (failChatOnce) {
          failChatOnce = false;
          return route.fulfill({
            status: 502,
            json: { detail: 'Test provider failure.' },
            headers,
          });
        }
        return route.fulfill({
          json: { response: 'A mocked Jarvis reply.' },
          headers,
        });
      }
      if (request.url().endsWith('/stt'))
        return route.fulfill({
          json: { transcript: 'Synthetic voice turn.' },
          headers,
        });
      if (request.url().endsWith('/tts'))
        return route.fulfill({
          body: audio,
          contentType: 'audio/mpeg',
          headers,
        });
      throw new Error(`Unexpected backend request: ${request.url()}`);
    });
    // Set VOICE_LAB_URL to a running Expo development web URL to additionally
    // validate development-only console summaries through the real App hooks.
    const address = process.env.VOICE_LAB_URL || `http://127.0.0.1:${server.address().port}`;
    await page.goto(address);
    const openLab = page.getByRole('button', { name: 'Open Voice Lab' });
    const preview = page.getByRole('button', {
      name: 'Preview voice',
      exact: true,
    });
    const particle = page.getByTestId('voice-planet-surface-particle');
    const atmosphere = page.getByTestId('voice-planet-atmosphere');
    const transform = (locator) =>
      locator.evaluate((node) => getComputedStyle(node).transform);
    const opacity = (locator) =>
      locator.evaluate((node) => Number(getComputedStyle(node).opacity));
    const stateScale = () =>
      page
        .getByTestId('voice-planet-state-modifier')
        .evaluate(
          (node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).a,
        );
    const assertAlive = async (label) => {
      // Each signal is an independent layer, not just a changing parent scale.
      const layers = [
        'voice-planet-interior-particle',
        'voice-planet-orbit-particle',
        'voice-planet-glisten',
      ];
      for (const id of layers) {
        const locator = page.getByTestId(id);
        const before = await transform(locator);
        await expect
          .poll(() => transform(locator), {
            message: `${label}: ${id} must keep moving`,
            timeout: 2000,
          })
          .not.toBe(before);
      }
      const core = page.getByTestId('voice-planet-core');
      const coreBefore = await opacity(core);
      await expect
        .poll(() => opacity(core), {
          message: `${label}: breathing must continue through holds/rests`,
          timeout: 2200,
        })
        .not.toBe(coreBefore);
    };
    const markOrbit = () =>
      page.getByTestId('voice-planet-orbit-particle').evaluate((node) => {
        window.__continuityOrbit = node;
        const m = new DOMMatrixReadOnly(getComputedStyle(node).transform);
        return { x: m.m41, y: m.m42, at: performance.now() };
      });
    const assertOrbitContinuous = async (before) => {
      const after = await page
        .getByTestId('voice-planet-orbit-particle')
        .evaluate((node) => {
          const m = new DOMMatrixReadOnly(getComputedStyle(node).transform);
          return {
            sameNode: node === window.__continuityOrbit,
            x: m.m41,
            y: m.m42,
            at: performance.now(),
          };
        });
      assert.ok(after.sameNode, 'State changes must not remount the artwork');
      assert.ok(
        Math.hypot(after.x - before.x, after.y - before.y) <
          4 + (after.at - before.at) * 0.04,
        'State changes must not reset the orbital phase',
      );
    };
    const homePlanet = page.getByTestId('home-active-planet');
    await expect(openLab).toBeEnabled();
    if (!latencyOnly) {
    await expect(openLab).toHaveAttribute('data-testid', 'home-voice-button');
    await expect(homePlanet).toHaveAttribute(
      'aria-label',
      'Nova voice planet, Idle',
    );
    await expect(homePlanet.getByTestId('voice-planet-nova')).toBeVisible();
    // Regression: native-driver fallback on web used to complete only ONE
    // breath cycle. Observe after a complete cycle, not just initial motion.
    await page.waitForTimeout(7500);
    const coreAfterFirstCycle = await opacity(
      page.getByTestId('voice-planet-core'),
    );
    await expect
      .poll(() => opacity(page.getByTestId('voice-planet-core')), {
        timeout: 2500,
      })
      .not.toBe(coreAfterFirstCycle);
    await assertAlive('Idle after first complete cycle');
    await expect(page.getByTestId('home-voice-lab-orb')).toHaveCount(0);
    const buttonBounds = await openLab.boundingBox();
    assert.equal(buttonBounds.width, 44);
    assert.equal(buttonBounds.height, 44);
    assert.ok(buttonBounds.x > 300, 'Explicit control stays on the right');
    // Planet, greeting and blank space are NOT navigation hit targets.
    for (const [x, y] of [
      [195, 230],
      [12, 120],
      [190, 445],
      [12, 620],
    ]) {
      await page.mouse.click(x, y);
      await expect(homePlanet).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Voice Lab', exact: true }),
      ).toHaveCount(0);
    }
    await expect(page.getByText(/^Voice Lab ·/)).toHaveCount(0);
    await page.screenshot({
      path: path.join(output, 'home-nova.png'),
      fullPage: true,
    });
    await openLab.click();
    await expect(
      page.getByRole('heading', { name: 'Voice Lab', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('radio')).toHaveCount(5);
    await expect(
      page.getByRole('radio', { name: 'Nova, active voice', exact: true }),
    ).toBeChecked();
    await expect(preview).toBeEnabled();
    await expect(page.getByText(/Demo audio|final voice sample/)).toHaveCount(
      0,
    );
    await page.screenshot({
      path: path.join(output, 'voice-lab-nova.png'),
      fullPage: true,
    });
    const startTransform = await transform(particle);
    await expect.poll(() => transform(particle)).not.toBe(startTransform);
    const body = page.getByTestId('voice-planet-body');
    const bodyTransform = await transform(body);
    const interiorRadius = () =>
      page.getByTestId('voice-planet-interior-particle').evaluate((node) => {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
        return Math.hypot(matrix.m41, matrix.m42);
      });
    let minimumRadius = await interiorRadius();
    let maximumRadius = minimumRadius;
    await expect
      .poll(
        async () => {
          const radius = await interiorRadius();
          minimumRadius = Math.min(minimumRadius, radius);
          maximumRadius = Math.max(maximumRadius, radius);
          return maximumRadius / minimumRadius;
        },
        { timeout: 8500, intervals: [150] },
      )
      .toBeGreaterThan(1.06);
    assert.equal(
      await transform(body),
      bodyTransform,
      'Internal breath must not scale the body shell',
    );

    // Preview wakes the planet, then settles without stopping its surface flow.
    await preview.click();
    await expect.poll(() => opacity(atmosphere)).toBeGreaterThan(0.44);
    await expect.poll(stateScale).toBeGreaterThan(1.05);
    await page.screenshot({
      path: path.join(output, 'voice-lab-nova-preview.png'),
      fullPage: true,
    });
    await page
      .getByRole('button', { name: 'Stop voice preview', exact: true })
      .click();
    await expect.poll(() => opacity(atmosphere)).toBeLessThan(0.4);
    await expect.poll(stateScale).toBeLessThan(1.005);

    // All five bundled clips load and play. Switching must stop the old one.
    for (const name of ['Nova', 'Atlas', 'Lyra', 'Echo', 'Orion']) {
      await page.getByRole('radio', { name: new RegExp(`^${name}`) }).click();
      await expect(preview).toBeEnabled();
      await expect(
        page.getByRole('heading', { name, exact: true }),
      ).toBeVisible();
      if (name === 'Atlas' || name === 'Lyra' || name === 'Orion') {
        await page.screenshot({
          path: path.join(output, `voice-lab-${name.toLowerCase()}.png`),
          fullPage: true,
        });
      }
      await page
        .getByRole('button', { name: 'Preview voice', exact: true })
        .click();
      await expect(
        page.getByText('Stop Preview', { exact: true }),
      ).toBeVisible();
      assert.equal(
        await page.evaluate(
          () =>
            window.__previewMedia.filter(
              (media) => !media.paused && !media.ended,
            ).length,
        ),
        1,
      );
    }
    assert.equal(apiRequests.length, 0, 'Previews must never call the backend');
    await page.getByRole('button', { name: 'Back to Jarvis' }).click();
    assert.equal(
      await page.evaluate(
        () => window.__previewMedia.filter((media) => !media.paused).length,
      ),
      0,
    );
    // Browsing then backing out leaves the saved persona alone.
    await expect(openLab).toBeVisible();
    await expect(homePlanet).toHaveAttribute(
      'aria-label',
      'Nova voice planet, Idle',
    );

    await openLab.click();
    await expect(
      page.getByRole('radio', { name: 'Nova, active voice' }),
    ).toBeChecked();
    // Rapid switches cannot resurrect an intermediate identity or preview.
    await page.getByRole('radio', { name: 'Lyra', exact: true }).click();
    await page.getByRole('radio', { name: 'Orion', exact: true }).click();
    await page.getByRole('radio', { name: 'Atlas', exact: true }).click();
    await expect(preview).toBeEnabled();
    await expect(
      page.getByRole('heading', { name: 'Atlas', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Use this voice' }).click();
    await expect(openLab).toBeVisible();
    await expect(homePlanet).toHaveAttribute(
      'aria-label',
      'Atlas voice planet, Idle',
    );
    await expect(homePlanet.getByTestId('voice-planet-atlas')).toBeVisible();
    await page.screenshot({
      path: path.join(output, 'home-atlas.png'),
      fullPage: true,
    });
    await page.reload();
    await expect(openLab).toBeEnabled();
    await expect(homePlanet).toHaveAttribute(
      'aria-label',
      'Atlas voice planet, Idle',
    );
    await openLab.click();
    await expect(
      page.getByRole('radio', { name: 'Atlas, active voice' }),
    ).toBeChecked();
    await expect(preview).toBeEnabled();
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.screenshot({
      path: path.join(output, 'voice-lab-desktop.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Back to Jarvis' }).click();

    // The normal typed reply path carries the restored persona to TTS.
    await page
      .getByPlaceholder('Ask anything...')
      .fill('Test the selected voice.');
    await page.getByLabel('Send message', { exact: true }).click();
    await expect
      .poll(() => apiRequests.some((request) => request.url.endsWith('/tts')))
      .toBe(true);
    assert.deepEqual(
      apiRequests.find((request) => request.url.endsWith('/tts')).body,
      {
        text: 'A mocked Jarvis reply.',
        persona_id: 'atlas',
      },
    );
    await expect(
      page.getByLabel('Stop current session', { exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__previewMedia.filter(
              (media) => !media.paused && !media.ended,
            ).length,
        ),
      )
      .toBe(1);
    // Opening the lab cancels active TTS before any preview can start.
    await page.getByRole('button', { name: 'Open Voice Lab' }).click();
    assert.equal(
      await page.evaluate(
        () => window.__previewMedia.filter((media) => !media.paused).length,
      ),
      0,
    );
    await page
      .getByRole('button', { name: 'Preview voice', exact: true })
      .click();
    await expect(page.getByText('Stop Preview', { exact: true })).toBeVisible();
    await page
      .getByRole('button', { name: 'Stop voice preview', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Preview voice', exact: true }),
    ).toBeVisible();
    // Reduced motion suppresses movement and removes the switch delay.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('radio', { name: 'Echo', exact: true }).click();
    await expect(preview).toBeEnabled();
    await expect(
      page.getByRole('heading', { name: 'Echo', exact: true }),
    ).toBeVisible();
    const reducedTransform = await transform(particle);
    await page.waitForTimeout(350);
    assert.equal(await transform(particle), reducedTransform);
    // Reduced-motion settings apply to Home's shared renderer too.
    await page.getByRole('button', { name: 'Back to Jarvis' }).click();
    await expect(homePlanet).toHaveAttribute(
      'aria-label',
      'Atlas voice planet, Idle',
    );
    const reducedHome = await transform(particle);
    await page.waitForTimeout(350);
    assert.equal(await transform(particle), reducedHome);
    await openLab.click();
    await page.setViewportSize({ width: 320, height: 568 });
    await page
      .getByRole('button', { name: 'Use this voice' })
      .scrollIntoViewIfNeeded();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      320,
    );
    await expect(
      page.getByRole('button', { name: 'Use this voice' }),
    ).toBeInViewport();
    await page.screenshot({
      path: path.join(output, 'voice-lab-small-screen.png'),
      fullPage: true,
    });

    // All conversation-state checks below run with actual motion enabled.
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // Every saved identity drives the same typed response path and Home renderer.
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of ['Nova', 'Atlas', 'Lyra', 'Echo', 'Orion']) {
      await page.getByRole('radio', { name: new RegExp(`^${name}`) }).click();
      await page.getByRole('button', { name: 'Use this voice' }).click();
      await expect(homePlanet).toHaveAttribute(
        'aria-label',
        `${name} voice planet, Idle`,
      );
      await assertAlive(`${name} Idle`);
      const idleOrbit = await markOrbit();
      // Keep mocked TTS alive long enough to sample every layer in Speaking.
      await page.evaluate(() => { window.__slowResponseOnce = true; });
      let releaseChat;
      chatGate = new Promise((resolve) => {
        releaseChat = resolve;
      });
      await page.getByPlaceholder('Ask anything...').fill(`Test ${name}.`);
      await page.getByLabel('Send message', { exact: true }).click();
      await expect(homePlanet).toHaveAttribute(
        'aria-label',
        `${name} voice planet, Processing`,
      );
      await assertOrbitContinuous(idleOrbit);
      if (name === 'Nova') await page.waitForTimeout(7500);
      await assertAlive(`${name} Processing`);
      assert.equal(
        apiRequests.filter((request) => request.url.endsWith('/chat')).at(-1)
          .body.mode,
        'text',
      );
      const processingOrbit = await markOrbit();
      releaseChat();
      chatGate = null;
      await expect(homePlanet).toHaveAttribute(
        'aria-label',
        `${name} voice planet, Speaking`,
      );
      await assertOrbitContinuous(processingOrbit);
      await expect.poll(stateScale).toBeGreaterThan(1.05);
      assert.ok(
        (await stateScale()) <= 1.1,
        'Speaking expansion stays restrained',
      );
      if (name === 'Nova') await page.waitForTimeout(6500);
      await assertAlive(`${name} Speaking`);
      if (name === 'Nova')
        await page.screenshot({
          path: path.join(output, 'home-nova-speaking.png'),
          fullPage: true,
        });
      assert.equal(
        apiRequests.filter((request) => request.url.endsWith('/tts')).at(-1)
          .body.persona_id,
        name.toLowerCase(),
      );
      await page.getByLabel('Stop current session', { exact: true }).click();
      await expect(homePlanet).toHaveAttribute(
        'aria-label',
        `${name} voice planet, Idle`,
      );
      if (name !== 'Orion') await openLab.click();
    }

    failChatOnce = true;
    await page
      .getByPlaceholder('Ask anything...')
      .fill('Exercise the error modifier.');
    await page.getByLabel('Send message', { exact: true }).click();
    await expect(
      page.getByText('Jarvis could not reach the backend. Please try again.', {
        exact: true,
      }),
    ).toBeVisible();
    await assertAlive('Error');
    } else {
      // Reuse the real app/microphone/provider fixtures without the long visual
      // tour when collecting development-only latency regression evidence.
      await openLab.click();
      await page.getByRole('radio', { name: 'Orion', exact: true }).click();
      await page.getByRole('button', { name: 'Use this voice' }).click();
      await expect(homePlanet).toHaveAttribute('aria-label', 'Orion voice planet, Idle');
    }
    assert.equal(latencySummaries.length, 0, 'Typed turns must not create voice traces');
    assert.ok(apiRequests.every((request) => !request.traceId));

    // Two fully automatic turns through the unchanged voice controller, using
    // synthetic mic input and mocked STT/chat/TTS responses (not native proof).
    await page.getByPlaceholder('Ask anything...').fill('');
    await page.getByLabel('Start voice session', { exact: true }).click();
    await expect(homePlanet).toHaveAttribute(
      'aria-label',
      'Orion voice planet, Listening',
    );
    await expect(
      page.getByLabel('Finish recording', { exact: true }),
    ).toBeVisible();
    const sttCount = () =>
      apiRequests.filter((request) => request.url.endsWith('/stt')).length;
    const initialSTT = sttCount();
    await page.waitForTimeout(1400);
    assert.equal(sttCount(), initialSTT, 'Leading silence must not submit');
    await page.waitForTimeout(6500);
    await assertAlive('Listening after a complete breath cycle');
    for (let turn = 0; turn < 2; turn++) {
      await page.evaluate(() => window.__pulseMic());
      await page.waitForTimeout(750);
      assert.equal(
        sttCount(),
        initialSTT + turn,
        'Short pause must not submit',
      );
      await expect(homePlanet).toHaveAttribute(
        'aria-label',
        'Orion voice planet, Speaking',
        { timeout: 10000 },
      );
      assert.equal(sttCount(), initialSTT + turn + 1);
      assert.equal(
        apiRequests.filter((request) => request.url.endsWith('/chat')).at(-1)
          .body.mode,
        'voice',
      );
      await assertAlive('Voice Speaking');
      assert.equal(
        apiRequests.filter((request) => request.url.endsWith('/tts')).at(-1)
          .body.persona_id,
        'orion',
      );
      await expect(homePlanet).toHaveAttribute(
        'aria-label',
        'Orion voice planet, Listening',
        { timeout: 10000 },
      );
      await expect(
        page.getByLabel('Finish recording', { exact: true }),
      ).toBeVisible();
    }
    const voiceRequests = apiRequests.filter((request) => request.traceId);
    assert.equal(voiceRequests.length, 6, 'Each of two voice turns sends a trace to STT/chat/TTS');
    for (let turn = 0; turn < 2; turn++) {
      const requests = voiceRequests.slice(turn * 3, turn * 3 + 3);
      assert.match(requests[0].traceId, /^jv-[a-f0-9]{32}$/);
      assert.ok(requests.every((request) => request.traceId === requests[0].traceId));
    }
    assert.notEqual(voiceRequests[0].traceId, voiceRequests[3].traceId);
    await page.getByLabel('End voice session', { exact: true }).click();
    await expect(homePlanet).toHaveAttribute(
      'aria-label',
      'Orion voice planet, Idle',
    );
    if (process.env.VOICE_LAB_URL) {
      const completed = latencySummaries.filter((summary) => summary.status === 'completed');
      assert.equal(completed.length, 2);
      for (const [index, summary] of completed.entries()) {
        assert.equal(summary.traceId, voiceRequests[index * 3].traceId);
        assert.equal(summary.clock, 'performance');
        assert.ok(summary.endpoint_delay_ms >= 1100, 'Speech end must precede the endpoint wait');
        assert.ok(Math.abs(summary.ttfa_ms - summary.endpoint_delay_ms - summary.post_endpoint_ttfa_ms) < 0.2);
        assert.ok(summary.events_ms.playback_started >= summary.events_ms.tts_audio_received);
        assert.equal(summary.stt_provider_ms, 1.3);
        assert.equal(summary.llm_provider_ms, 1.3);
        assert.equal(summary.tts_provider_ms, 1.3);
      }
      assert.equal(latencySummaries.filter((summary) => summary.status === 'cancelled').length, 1);
      console.log('[mocked-development-latency] ' + JSON.stringify(completed[0]));

      // Exercise the actual voice error path and automatic Listening recovery.
      failChatOnce = true;
      await page.getByLabel('Start voice session', { exact: true }).click();
      await expect(page.getByLabel('Finish recording', { exact: true })).toBeVisible();
      await page.evaluate(() => window.__pulseMic());
      await expect(page.getByText('Jarvis could not complete the voice request. Please try again.', { exact: true })).toBeVisible({ timeout: 15000 });
      await expect(page.getByLabel('Finish recording', { exact: true })).toBeVisible();
      const failed = latencySummaries.filter((summary) => summary.status === 'failed');
      assert.equal(failed.length, 1);
      assert.equal(failed[0].failedStage, 'llm');
      assert.equal(failed[0].errorCategory, 'http_error');

      // Stop while a mocked response is pending, then release the stale result.
      let releaseCancelledChat;
      chatGate = new Promise((resolve) => { releaseCancelledChat = resolve; });
      const previousChats = apiRequests.filter((request) => request.url.endsWith('/chat')).length;
      await page.evaluate(() => window.__pulseMic());
      await expect.poll(() => apiRequests.filter((request) => request.url.endsWith('/chat')).length).toBe(previousChats + 1);
      await page.getByLabel('Stop current session', { exact: true }).click();
      releaseCancelledChat(); chatGate = null;
      await page.waitForTimeout(1400);
      await expect(homePlanet).toHaveAttribute('aria-label', 'Orion voice planet, Idle');
      assert.equal(latencySummaries.filter((summary) => summary.status === 'completed').length, 2);
      assert.equal(latencySummaries.filter((summary) => summary.status === 'cancelled').length, 2);
      assert.ok(!JSON.stringify(latencySummaries).includes('Synthetic voice turn.'));
      assert.ok(!JSON.stringify(latencySummaries).includes('A mocked Jarvis reply.'));
    }
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__syntheticMics.every(
            (mic) => mic.track.readyState === 'ended',
          ),
        ),
      )
      .toBe(true);
    await page.waitForTimeout(1400);
    assert.equal(
      sttCount(),
      initialSTT + (process.env.VOICE_LAB_URL ? 4 : 2),
      'Stop must prevent stale voice work',
    );
    await expect(homePlanet).toHaveAttribute(
      'aria-label',
      'Orion voice planet, Idle',
    );
    assert.deepEqual(errors, [], 'No browser runtime errors');
    console.log(
      latencyOnly
        ? 'PASS: development latency summaries, trace headers/provider correlation, two automatic turns, failure recovery, Stop and stale response suppression; no content in telemetry.'
        : 'PASS: repeating life after first cycle; Idle/Listening/Processing/Speaking/Error motion; continuous orbital phase/stable artwork; Speaking expansion; text/voice modality; five real previews and typed persona payloads; save/restore; reduced motion; two automatic synthetic-mic turns and Stop.',
    );
    console.log(`Screenshots: ${output}`);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
