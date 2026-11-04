// Live regression: open the real Metro UI before the verified backend starts.
// Requires Metro at localhost:8081 and port 8000 free. Never calls providers.
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, expect } = require("@playwright/test");
const root = path.resolve(__dirname, "..");
const backend = "http://127.0.0.1:8000";
const frontend = "http://localhost:8081";
const developerPasscode = fs.readFileSync(path.join(root, "backend/developer_auth.py"), "utf8")
  .match(/^LOCAL_DEVELOPMENT_PASSCODE = "([^"]+)"$/m)?.[1];
assert(developerPasscode, "Backend developer credential definition is missing");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function reachable() {
  try { return (await fetch(backend + "/health", { signal: AbortSignal.timeout(1000) })).ok; }
  catch { return false; }
}
(async () => {
  assert(!(await reachable()), "Stop the local backend first; this check owns its launcher process");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  let launcher;
  let launcherOutput = "";
  const tokens = [];
  const events = [];
  const errors = [];
  let unavailableDiscovery = false;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("requestfailed", (request) => {
    if (request.url() === backend + "/auth/capabilities") unavailableDiscovery = true;
  });
  page.on("response", (response) => {
    if (response.url().startsWith(backend + "/auth/")) events.push({
      endpoint: new URL(response.url()).pathname, method: response.request().method(), status: response.status(),
    });
  });
  // Only the local dev server and auth endpoints may receive browser traffic.
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === frontend) return route.continue();
    if (url.origin === backend && ["/auth/capabilities", "/auth/developer"].includes(url.pathname)) return route.continue();
    return route.abort();
  });
  try {
    await page.goto(frontend, { timeout: 60000 });
    await expect(page.getByRole("textbox", { name: "Private access code", exact: true })).toBeVisible({ timeout: 60000 });
    await expect.poll(() => unavailableDiscovery, { timeout: 10000 }).toBe(true);
    const developer = page.getByRole("button", { name: "Developer sign in", exact: true });
    await expect(developer).toHaveCount(0);
    console.log("PASS reproduced initial browser discovery failure with backend offline.");

    launcher = cp.spawn("uv", ["run", "python", "scripts/local_dev.py", "serve"], {
      cwd: path.join(root, "backend"), windowsHide: true,
      env: { ...process.env, JARVIS_LOCAL_DEVELOPER_LOGIN: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let spawnFailed = false;
    launcher.on("error", () => { spawnFailed = true; });
    for (const stream of [launcher.stdout, launcher.stderr]) stream.on("data", (chunk) => {
      launcherOutput = (launcherOutput + chunk.toString()).slice(-20000);
    });
    const deadline = Date.now() + 15000;
    while (!(await reachable()) && Date.now() < deadline && !spawnFailed && launcher.exitCode === null) await delay(100);
    assert(await reachable(), "The intended local launcher did not become healthy");

    for (const base of [backend, "http://localhost:8000"]) {
      for (const origin of [frontend, "http://127.0.0.1:8081"]) {
        for (const endpoint of ["/health", "/auth/capabilities"]) {
          const response = await fetch(base + endpoint, { headers: { Origin: origin } });
          const body = await response.json();
          assert(response.ok && response.headers.get("access-control-allow-origin") === origin, "Local endpoint/CORS admission failed");
          if (endpoint === "/auth/capabilities") assert(body.developer_login === true, "Launcher did not enable developer login");
          console.log(JSON.stringify({ base, origin, endpoint, status: response.status, body }));
        }
      }
    }
    const direct = await fetch(backend + "/auth/developer", {
      method: "POST", headers: { "Content-Type": "application/json", Origin: frontend },
      body: JSON.stringify({ passcode: developerPasscode }),
    });
    const credential = await direct.json();
    assert(direct.status === 200 && typeof credential.access_token === "string", "Direct developer login failed");
    tokens.push(credential.access_token);
    console.log(JSON.stringify({ endpoint: "/auth/developer", status: direct.status, expires_in_seconds: credential.expires_in_seconds, credential_present: true }));

    // No navigation or reload here: the initially unavailable UI must recover.
    try { await expect(developer).toBeVisible({ timeout: 10000 }); }
    catch { throw new Error("Developer sign in stayed hidden after the backend became available; initial capability failure was latched"); }
    await developer.click();
    const responsePromise = page.waitForResponse((response) => response.url() === backend + "/auth/developer" && response.request().method() === "POST");
    await page.getByRole("textbox", { name: "Developer passcode", exact: true }).fill(developerPasscode);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    const response = await responsePromise;
    const payload = response.request().postDataJSON();
    assert(Object.keys(payload).length === 1 && payload.passcode === developerPasscode, "Browser developer payload contract mismatch");
    assert(response.status() === 200, "Browser developer exchange failed");
    const access = await response.json();
    tokens.push(access.access_token);
    await expect(page.getByText("What’s on your mind?", { exact: true })).toBeVisible();
    const accepted = await fetch(backend + "/openapi.json", {
      headers: { Authorization: "Bearer " + access.access_token, Origin: frontend },
    });
    assert(accepted.status === 200, "Browser-issued access credential failed backend verification");
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    for (const secret of [developerPasscode, ...tokens]) {
      assert(!stored.includes(secret) && !launcherOutput.includes(secret), "Credential entered browser storage or launcher logs");
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ browser: "actual Metro UI and actual verified launcher, no auth mocks or reload", events,
      authenticated_shell_visible: true, credential_accepted_status: accepted.status }));
    console.log("PASS live local developer login recovers from backend startup order; no provider calls.");
  } finally {
    await browser.close();
    if (launcher && launcher.exitCode === null && launcher.pid) {
      if (process.platform === "win32") cp.spawnSync("taskkill", ["/PID", String(launcher.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      else launcher.kill("SIGTERM");
    }
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
