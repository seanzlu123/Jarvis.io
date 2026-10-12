// Browser smoke test for the V2 feature boundary. Expo 57 intentionally does
// not expose realtime PCM capture on web, so this verifies a clean capability
// error instead of pretending a browser microphone validates native behavior.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');

async function main() {
  const root = path.resolve(process.env.VOICE_V2_DIST || path.join(__dirname, '../dist'));
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + path.sep)) return response.writeHead(403).end();
    try {
      const body = await fs.readFile(file);
      response.writeHead(200, {
        'Content-Type': path.extname(file) === '.html' ? 'text/html' :
          path.extname(file) === '.js' ? 'application/javascript' : 'application/octet-stream',
        'Content-Length': body.length,
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.addInitScript(() => {
      window.__voiceV2Sockets = [];
      window.__voiceV2Messages = [];
      class FakeWebSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor(url) {
          this.url = url;
          this.readyState = FakeWebSocket.CONNECTING;
          window.__voiceV2Sockets.push(this);
          setTimeout(() => {
            this.readyState = FakeWebSocket.OPEN;
            this.onopen?.({});
          }, 0);
        }
        send(raw) {
          const message = JSON.parse(raw);
          window.__voiceV2Messages.push(message);
          if (message.type === 'session.start') {
            setTimeout(() => this.onmessage?.({ data: JSON.stringify({
              type: 'session.ready',
              session_id: 'web-smoke',
              protocol_version: 2,
              playback_strategy: 'completed_phrase_segments',
            }) }), 0);
          }
        }
        close(code = 1000) {
          this.readyState = FakeWebSocket.CLOSED;
          this.onclose?.({ code });
        }
      }
      window.WebSocket = FakeWebSocket;
    });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    let tokenRequests = 0;
    await page.route('http://127.0.0.1:8000/**', async (route) => {
      if (route.request().url().endsWith('/voice/v2/scribe-token')) {
        tokenRequests += 1;
        return route.fulfill({
          status: 200,
          headers: { 'access-control-allow-origin': '*' },
          json: { token: 'single-use-web-smoke-token', expires_in_seconds: 900 },
        });
      }
      return route.abort();
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await expect(page.getByText(/^VOICE (?:SESSION )?V2$/)).toBeVisible();
    const toggleText = page.getByText('Start Voice V2', { exact: true });
    const toggle = toggleText.locator('..');
    await expect(toggleText).toBeVisible();
    await expect(toggle).not.toHaveAttribute('aria-disabled', 'true');
    await toggle.click();
    await expect(page.getByText('Realtime PCM capture requires the native Expo app.')).toBeVisible();
    await expect(toggleText).toBeVisible();
    await page.waitForTimeout(500);
    const state = await page.evaluate(() => ({
      sockets: window.__voiceV2Sockets.length,
      messageTypes: window.__voiceV2Messages.map((message) => message.type),
    }));
    assert.equal(tokenRequests, 1);
    assert.equal(state.sockets, 1, 'web capability failure must not reconnect-loop');
    assert.deepEqual(state.messageTypes, ['session.start', 'session.stop']);
    assert.deepEqual(pageErrors, []);
    console.log('PASS: V2 web bundle loads, feature boundary renders, native PCM capability failure is explicit, Stop cleanup runs, and no WebSocket reconnect loop occurs.');
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
