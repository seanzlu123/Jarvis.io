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
// Test-runner input only. The fixed value stays defined once, in backend code;
// Expo never imports this script and the browser receives only typed input.
const developerPasscode = require("node:fs").readFileSync(path.join(root, "backend/developer_auth.py"), "utf8")
  .match(/^LOCAL_DEVELOPMENT_PASSCODE = "([^"]+)"$/m)?.[1];
assert(developerPasscode, "Backend local developer credential definition is missing");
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

async function check(browser, local, development) {
  const developer = local && development;
  const directory = path.join(root, "dist", `auth-${local ? "local" : "public"}-${development ? "dev" : "release"}`);
  const sentinel = crypto.randomBytes(32).toString("hex");
  const build = cp.spawnSync(process.execPath, [path.join(root, "node_modules/expo/bin/cli"), "export", "--platform", "web", "--clear", "--output-dir", directory, ...(development ? ["--dev"] : [])], {
    cwd: root, stdio: "inherit", env: {
      ...process.env, CI: "1", EXPO_PUBLIC_API_BASE_URL: local ? "http://127.0.0.1:8000" : "https://jarvis-backend-cmyi.onrender.com",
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
    assert(!source.includes(passcode) && !source.includes(developerPasscode), "A test/local passcode was embedded in the frontend bundle");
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
      assert(developer, "Hosted or release frontend sent a developer passcode");
      assert(route.request().postDataJSON().passcode === developerPasscode, "Typed developer credential changed in transit");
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
    if (developer) await expect.poll(() => discoveryRequests).toBe(1);
    await expect(page.getByRole("button", { name: "Developer sign in", exact: true })).toHaveCount(0);
    available = true;
    // A transient unavailable capability must recover in the same page.
    // Reloading here used to hide the real backend-startup regression.
    if (!developer) await page.reload();
    if (developer) {
      await page.getByRole("button", { name: "Developer sign in", exact: true }).click();
      await expect(page.getByText("Use your developer passcode with the backend running locally on this computer.")).toBeVisible();
      const input = page.getByRole("textbox", { name: "Developer passcode", exact: true });
      for (const failure of [401, 429]) {
        status = failure;
        await input.fill(developerPasscode);
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await expect(page.getByRole("alert")).toHaveText(failure === 429 ? "Too many attempts. Wait a minute, then try again." : "Could not sign in. Check your developer passcode and local backend.");
        await expect(input).toHaveValue("");
      }
      status = 200;
      await input.fill(developerPasscode);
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
    assert(!stored.includes(passcode) && !stored.includes(developerPasscode) && !stored.includes(token) && !stored.includes(deviceToken));
    await openDiagnostics(page);
    await page.getByRole("button", { name: "Copy / share report", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__authReport)).toBeTruthy();
    const report = await page.evaluate(() => window.__authReport);
    for (const secret of [passcode, developerPasscode, token, deviceToken, sentinel]) assert(!report.includes(secret), "Credential entered diagnostic export");
    await page.getByRole("button", { name: "Close Diagnostics", exact: true }).click();
    await openConversationActions(page);
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Private access code", exact: true })).toBeVisible();
    await expect(page.getByText("What’s on your mind?")).not.toBeVisible();
    if (!developer) assert.equal(privateRequests, 3);
    assert.deepEqual(errors, []);
    console.log(`PASS ${developer ? "fixed local developer sign in, failures and throttling UX" : development ? "hosted development build: developer login hidden; permanent auth preserved" : "release loopback build: developer login hidden; permanent auth preserved"}; browser credentials stay in memory, diagnostic export and bundle contain no secrets.`);
  } finally {
    await page.close();
    await new Promise((resolve) => serving.server.close(resolve));
  }
}

(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try { await check(browser, true, true); await check(browser, false, true); await check(browser, true, false); }
  finally { await browser.close(); }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
