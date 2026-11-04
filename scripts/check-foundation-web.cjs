const { openConversationActions, openDiagnostics } = require("./product-web-helpers.cjs");
// Real rendered product UI; authentication/provider responses are mocked.
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { chromium, expect } = require("@playwright/test");
async function serve(directory) {
  const root = path.resolve(directory);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const file = path.resolve(
      root,
      "." +
        decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname),
    );
    if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, {
        "Content-Type": file.endsWith(".html")
          ? "text/html"
          : file.endsWith(".js")
            ? "application/javascript"
            : file.endsWith(".wav")
              ? "audio/wav"
              : "application/octet-stream",
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}
async function exercise(browser, directory, internal) {
  const serving = await serve(directory);
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.addInitScript(() => {
      window.__requests = [];
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (text) => { window.__diagnosticReport = text; },
      } });
      class MockSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 0;
        bufferedAmount = 0;
        constructor() {
          setTimeout(() => {
            this.readyState = 1;
            this.onopen?.();
          }, 0);
        }
        send(raw) {
          const e = JSON.parse(raw);
          if (e.type === "authenticate") return;
          window.__requests.push(e);
          if (e.type === "session.start")
            setTimeout(
              () =>
                this.onmessage?.({
                  data: JSON.stringify({
                    type: "session.ready",
                    protocol_version: 3,
                    output: e.output,
                  }),
                }),
              0,
            );
          if (e.type === "ping") this.onmessage?.({ data: '{"type":"pong"}' });
          if (e.type === "user_turn") {
            const id = {
              session_epoch: e.session_epoch,
              utterance_id: e.utterance_id,
              commit_sequence: e.commit_sequence,
              generation_id: e.generation_id,
            };
            if (
              e.transcript === "Try a connection failure" &&
              !window.__retryFailureSeen
            ) {
              window.__retryFailureSeen = true;
              setTimeout(
                () =>
                  this.onmessage?.({
                    data: JSON.stringify({
                      ...id,
                      type: "error",
                      code: "turn_failed",
                      message: "Fixture failure",
                    }),
                  }),
                200,
              );
              return;
            }
            setTimeout(
              () =>
                this.onmessage?.({
                  data: JSON.stringify({
                    ...id,
                    type: "text.delta",
                    delta: e.transcript === "Old conversation pending"
                      ? "Late answer from the previous conversation."
                      : "You can find your saved notes in the blue notebook.",
                  }),
                }),
              250,
            );
            setTimeout(
              () =>
                this.onmessage?.({
                  data: JSON.stringify({ ...id, type: "done", audio_count: 0 }),
                }),
              400,
            );
          }
        }
        close() {
          this.readyState = 3;
          this.onclose?.({ code: 1000 });
        }
      }
      window.WebSocket = MockSocket;
    });
    await page.route("**/auth/private-login", (route) =>
      route.fulfill({
        json: {
          access_token: "mock-short-lived-access-not-a-real-credential",
          expires_in_seconds: 1800,
          principal: "fixture-principal",
          device_token: "mock-device-secret-not-a-real-credential",
          device_expires_in_seconds: 7776000,
        },
      }),
    );
    await page.goto(serving.url);
    await expect(
      page.getByRole("textbox", { name: "Private access code" }),
    ).toBeVisible();
    if (internal) {
      await page
        .getByRole("button", { name: "Open offline Diagnostics", exact: true })
        .click();
      await expect(
        page.getByText("Offline diagnostics", { exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", {
          name: "Offline audio test mic_off",
          exact: true,
        })
        .click();
      await expect(
        page.getByText("callbacks_and_capture_passed", { exact: true }),
      ).toBeVisible({ timeout: 20000 });
      assert.equal(await page.evaluate(() => window.__requests.length), 0);
      await page
        .getByRole("button", { name: "Close offline diagnostics", exact: true })
        .click();
    }
    await page
      .getByRole("textbox", { name: "Private access code" })
      .fill("mock-enrollment");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByText("What’s on your mind?")).toBeVisible();
    await page.getByRole("button", { name: "Open Chats", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Chats", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open conversation: New conversation", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Jarvis product redesign", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Open Personal Brain", exact: true }).click();
    await expect(page.getByText("Your Brain is not available yet.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add memory", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "What do you know about me?", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Close Personal Brain", exact: true }).click();
    await page.getByRole("button", { name: "Open Chats", exact: true }).click();
    await page.getByRole("button", { name: "Open conversation: New conversation", exact: true }).click();
    await expect(page.getByText("What’s on your mind?")).toBeVisible();
    assert.equal(await page.evaluate(() => window.__requests.length), 0);
    await expect(
      page.getByRole("button", { name: "Start voice mode", exact: true }),
    ).toBeVisible();
    await fs.mkdir("dist/product-checks/foundation-screenshots", { recursive: true });
    if (internal)
      await page.screenshot({
        path: "dist/product-checks/foundation-screenshots/internal-home.png",
        fullPage: true,
      });
    if (!internal)
      await page.screenshot({
        path: "dist/product-checks/foundation-screenshots/product-home.png",
        fullPage: true,
      });
    const home = await page.locator("body").innerText();
    for (const debug of ["VOICE V2", "int16", "generation_id", "PCM"])
      assert(!home.includes(debug));
    await page
      .getByRole("textbox", { name: "Message Jarvis" })
      .fill("Where are my notes?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      page.getByText("You can find your saved notes in the blue notebook."),
    ).toBeVisible();
    const before = await page.evaluate(
      () => window.__requests.filter((r) => r.type === "user_turn").length,
    );
    assert.equal(before, 1);
    if (internal) {
      await openDiagnostics(page);
      await expect(
        page.getByText("Diagnostics", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText("Build & capabilities", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Copy / share report", exact: true }).click();
      await expect(page.getByRole("button", { name: "Report copied", exact: true })).toBeVisible();
      const exported = await page.evaluate(() => window.__diagnosticReport);
      assert.equal(JSON.parse(exported).schema, 1);
      for (const value of ["Where are my notes", "saved notes", "mock-short-lived-access",
        "fixture-principal", "audio_base64", "http://", "https://", "file://"])
        assert(!exported.includes(value));
      await page.screenshot({
        path: "dist/product-checks/foundation-screenshots/side-diagnostics.png",
        fullPage: true,
        animations: "disabled",
      });
      const diagnostic = await page
        .getByText("Build & capabilities")
        .locator("..")
        .locator("..")
        .innerText();
      for (const privateValue of [
        "Where are my notes",
        "saved notes",
        "mock-short-lived-access",
        "fixture-provider-token",
      ])
        assert(!diagnostic.includes(privateValue));
      await page
        .getByRole("button", { name: "Close Diagnostics", exact: true })
        .click();
      await expect(page.getByText("Where are my notes?", { exact: true }).last()).toBeVisible();
      assert.equal(
        await page.evaluate(
          () => window.__requests.filter((r) => r.type === "user_turn").length,
        ),
        1,
      );
    } else
      await expect(
        page.getByRole("button", { name: "Open Diagnostics", exact: true }),
      ).toHaveCount(0);
    await page
      .getByRole("textbox", { name: "Message Jarvis" })
      .fill("Try a connection failure");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Retry reply", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Try a connection failure", { exact: true }),
    ).toHaveCount(1);
    await page
      .getByRole("button", { name: "Retry reply", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Retry reply", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Try a connection failure", { exact: true }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Start voice mode", exact: true }),
    ).toBeEnabled();
    await page
      .getByRole("button", { name: "Start voice mode", exact: true })
      .click();
    await expect(
      page.getByText(
        "Voice is available in the iPhone app. You can type here.",
      ),
    ).toBeVisible();
    await expect(page.getByText("Voice on iPhone", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry connection", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "End voice mode", exact: true }).click();
    await expect(page.getByText("Where are my notes?", { exact: true }).last()).toBeVisible();
    await openConversationActions(page);
    await page
      .getByRole("button", { name: "Choose Jarvis voice", exact: true })
      .click();
    await expect(page.getByText("Voice Lab", { exact: true })).toBeVisible();
    await page
      .getByRole("button", { name: "Back to Jarvis", exact: true })
      .click();
    await expect(page.getByText("Where are my notes?", { exact: true }).last()).toBeVisible();
    // Reset while A's synthetic response is in flight; its delayed callbacks
    // must never be rendered under the new conversation's identity.
    await page.getByRole("textbox", { name: "Message Jarvis" }).fill("Old conversation pending");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("button", { name: "New conversation", exact: true }).click();
    await expect(page.getByText("What’s on your mind?")).toBeVisible();
    await page.getByRole("textbox", { name: "Message Jarvis" }).fill("New conversation only");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("You can find your saved notes in the blue notebook.", { exact: true })).toBeVisible();
    await expect(page.getByText("Old conversation pending", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Late answer from the previous conversation.", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Where are my notes?", { exact: true })).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log(
      `PASS foundation ${internal ? "internal diagnostics" : "distribution home"}: real rendered UI, mocked network; text, readiness failure, privacy and conversation retention.`,
    );
  } finally {
    await page.close();
    await new Promise((r) => serving.server.close(r));
  }
}
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    await exercise(browser, "dist-foundation", false);
    await exercise(browser, "dist-foundation-internal", true);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
