const { openConversationActions, openDiagnostics } = require("./product-web-helpers.cjs");
// Render actual Expo bundles for local and public backend configurations.
// All authentication responses are synthetic; no providers/private files used.
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { chromium, expect } = require("@playwright/test");
const root = path.resolve(__dirname, "..");
const passcode = "synthetic browser fixture passphrase";
const token = "synthetic-browser-access-token";
const deviceToken = "synthetic-browser-device-token";

async function serve(directory) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const file = path.resolve(directory, "." + decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
    if (!file.startsWith(directory + path.sep)) return res.writeHead(403).end();
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { "Content-Type": file.endsWith(".html") ? "text/html" : file.endsWith(".js") ? "application/javascript" : "application/octet-stream" });
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

async function check(browser, local) {
  const directory = path.join(root, "dist", local ? "auth-local" : "auth-public");
  const sentinel = crypto.randomBytes(32).toString("hex");
  const build = cp.spawnSync(process.execPath, [path.join(root, "node_modules/expo/bin/cli"), "export", "--platform", "web", "--clear", "--output-dir", directory], {
    cwd: root, stdio: "inherit", env: {
      ...process.env, CI: "1", EXPO_PUBLIC_API_BASE_URL: local ? "http://127.0.0.1:8000" : "https://public.example.invalid",
      EXPO_NO_DOTENV: "1", EXPO_PUBLIC_VOICE_ENGINE: "v2", EXPO_PUBLIC_DIAGNOSTICS: "true", EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT: "false",
      JARVIS_AUTH_SIGNING_KEY: sentinel, JARVIS_DEV_PASSCODE: sentinel,
      JARVIS_DEV_PASSCODE_HASH: sentinel,
      JARVIS_PRIVATE_LOGIN_HASH: sentinel,
    },
  });
  assert.equal(build.status, 0, "Expo auth validation export failed");
  for (const relative of await fs.readdir(directory, { recursive: true })) {
    if (!relative.endsWith(".js")) continue;
    const source = await fs.readFile(path.join(directory, relative), "utf8");
    assert(!source.includes(sentinel), "A backend-only secret was embedded in the frontend bundle");
    assert(!source.includes(passcode), "A test passcode was embedded in the frontend bundle");
  }
  const serving = await serve(directory);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let available = false;
  let status = 401;
  let discoveryRequests = 0;
  let developerRequests = 0;
  let privateRequests = 0;
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true,
        value: { writeText: async (text) => { window.__authReport = text; } } });
    });
    await page.route("**/auth/capabilities", (route) => {
      discoveryRequests++;
      return route.fulfill({ json: { developer_login: available } });
    });
    await page.route("**/auth/developer", (route) => {
      developerRequests++;
      assert(local, "Public frontend sent a developer passcode");
      assert.deepEqual(route.request().postDataJSON(), { passcode });
      return route.fulfill({ status, json: status === 200 ? { access_token: token, principal: "browser-fixture", expires_in_seconds: 1800 } : { detail: "Synthetic failure" } });
    });
    await page.route("**/auth/enroll", (route) => route.fulfill({ json: { access_token: token, principal: "browser-fixture", expires_in_seconds: 1800 } }));
    await page.route("**/auth/private-login", (route) => {
      privateRequests++;
      assert.deepEqual(route.request().postDataJSON(), { code: passcode });
      return route.fulfill({ status, json: status === 200
        ? { access_token: token, principal: "browser-fixture", expires_in_seconds: 1800,
          device_token: deviceToken, device_expires_in_seconds: 7776000 }
        : { detail: "Synthetic failure" } });
    });
    await page.goto(serving.url);
    await expect(page.getByRole("textbox", { name: "Private access code" })).toBeVisible();
    // Wait for the bounded discovery effect, including the unsupported case.
    if (local) await expect.poll(() => discoveryRequests).toBe(1);
    await expect(page.getByRole("button", { name: "Developer sign in", exact: true })).toHaveCount(0);
    available = true;
    await page.reload();
    if (local) {
      await page.getByRole("button", { name: "Developer sign in", exact: true }).click();
      await expect(page.getByText("Use your developer passcode with the backend running locally on this computer.")).toBeVisible();
      const input = page.getByRole("textbox", { name: "Developer passcode", exact: true });
      for (const failure of [401, 429]) {
        status = failure;
        await input.fill(passcode);
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await expect(page.getByRole("alert")).toHaveText(failure === 429 ? "Too many attempts. Wait a minute, then try again." : "Could not sign in. Check your developer passcode and local backend.");
        await expect(input).toHaveValue("");
      }
      status = 200;
      await input.fill(passcode);
    } else {
      await expect(page.getByRole("textbox", { name: "Private access code" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Developer sign in", exact: true })).toHaveCount(0);
      assert.equal(discoveryRequests, 0);
      assert.equal(developerRequests, 0);
      // Enrollment remains an explicit recovery path; reload clears browser-only access.
      await page.getByRole("button", { name: "Use an enrollment recovery code", exact: true }).click();
      await page.getByRole("textbox", { name: "Enrollment recovery code" }).fill("synthetic enrollment");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await expect(page.getByText("What’s on your mind?")).toBeVisible();
      await page.reload();
      const input = page.getByRole("textbox", { name: "Private access code", exact: true });
      for (const failure of [401, 429]) {
        status = failure;
        await input.fill(passcode);
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await expect(page.getByRole("alert")).toHaveText(failure === 429
          ? "Too many attempts. Wait a minute, then try again."
          : "Could not sign in. Check your private passphrase and connection.");
        await expect(input).toHaveValue("");
      }
      status = 200;
      await input.fill(passcode);
    }
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByText("What’s on your mind?")).toBeVisible();
    const stored = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
    assert(!stored.includes(passcode) && !stored.includes(token) && !stored.includes(deviceToken));
    await openDiagnostics(page);
    await page.getByRole("button", { name: "Copy / share report", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__authReport)).toBeTruthy();
    const report = await page.evaluate(() => window.__authReport);
    for (const secret of [passcode, token, deviceToken, sentinel]) assert(!report.includes(secret), "Credential entered diagnostic export");
    await page.getByRole("button", { name: "Close Diagnostics", exact: true }).click();
    await openConversationActions(page);
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Private access code", exact: true })).toBeVisible();
    await expect(page.getByText("What’s on your mind?")).not.toBeVisible();
    if (!local) assert.equal(privateRequests, 3);
    assert.deepEqual(errors, []);
    console.log(`PASS ${local ? "local developer sign in, failures and throttling UX" : "permanent private login, failures, throttling and enrollment recovery"}; browser credentials stay in memory, diagnostic export and bundle contain no secrets.`);
  } finally {
    await page.close();
    await new Promise((resolve) => serving.server.close(resolve));
  }
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try { await check(browser, true); await check(browser, false); }
  finally { await browser.close(); }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
