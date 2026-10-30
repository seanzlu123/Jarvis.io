const { openDiagnostics } = require("./product-web-helpers.cjs");
// Actual rendered Expo/controller/ASGI/Responses-tool-loop integration.
// Model and Maps are synthetic. Weather is real only with --live-weather.
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const { chromium, expect } = require("@playwright/test");
const root = path.resolve(__dirname, "..");
const directory = path.join(root, "dist", "tools-web");
const live = process.argv.includes("--live-weather");

async function serve() {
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
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

(async () => {
  const site = await serve();
  let processFixture, browser;
  const output = [];
  try {
    const python = path.join(root, "backend/.venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    processFixture = spawn(python, [path.join(root, "backend/tests/tools_network_fixture.py"), site.url, ...(live ? ["--live-weather"] : [])], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    const ready = await new Promise((resolve, reject) => {
      let text = "";
      const deadline = setTimeout(() => reject(new Error("Tool fixture readiness timed out")), 15000);
      processFixture.on("error", () => { clearTimeout(deadline); reject(new Error("Tool fixture could not start")); });
      processFixture.stdout.on("data", data => {
        text += String(data);
        if (text.includes("\n")) { clearTimeout(deadline); resolve(JSON.parse(text.split("\n")[0])); }
      });
      // Never echo credential-bearing fixture output or provider error details.
      processFixture.stderr.on("data", () => {});
    });
    const build = spawnSync(process.execPath, [path.join(root, "node_modules/expo/bin/cli"), "export", "--platform", "web", "--clear", "--output-dir", directory], {
      cwd: root, stdio: "inherit", env: { ...process.env, CI: "1", EXPO_PUBLIC_API_BASE_URL: ready.base,
        EXPO_PUBLIC_VOICE_ENGINE: "v2", EXPO_PUBLIC_DIAGNOSTICS: "true", EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT: "false" },
    });
    assert.equal(build.status, 0, "Tool web export failed");
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const context = await browser.newContext({ geolocation: { latitude: 40.79, longitude: -77.86, accuracy: 80 } });
    await context.grantPermissions(["geolocation"], { origin: site.url });
    const page = await context.newPage();
    const errors = [];
    let accessToken;
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", async response => {
      if (response.url().endsWith("/auth/enroll")) accessToken = (await response.json()).access_token;
    });
    await page.addInitScript(() => {
      window.__gpsCalls = 0;
      window.__tools = [];
      const watch = navigator.geolocation.watchPosition.bind(navigator.geolocation);
      navigator.geolocation.watchPosition = (...args) => { window.__gpsCalls++; return watch(...args); };
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.__report = text; } } });
      const RealSocket = window.WebSocket;
      window.WebSocket = class extends RealSocket {
        constructor(...args) { super(...args); this.addEventListener("message", message => {
          const event = JSON.parse(message.data);
          if (event.type === "tool.status" || event.type === "progress") window.__tools.push({ type: event.type, name: event.name, phase: event.phase, duration_ms: event.duration_ms, stage: event.stage, provider_duration_ms: event.provider_duration_ms });
        }); }
      };
    });
    await page.goto(site.url);
    await page.getByRole("button", { name: "Use an enrollment recovery code", exact: true }).click();
    await page.getByRole("textbox", { name: "Enrollment recovery code" }).fill(ready.proof);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByText("What’s on your mind?")).toBeVisible();
    const send = async text => {
      await page.getByRole("textbox", { name: "Message Jarvis" }).fill(text);
      await page.getByRole("button", { name: "Send", exact: true }).click();
    };
    const state = async () => (await fetch(ready.base + "/fixture/state", { headers: { Authorization: "Bearer " + accessToken } })).json();
    const started = performance.now();
    await send("What is two plus two?");
    await expect(page.getByText("Four.", { exact: true })).toBeVisible();
    const ordinaryMs = Math.round(performance.now() - started);
    let stats = await state();
    assert.equal(stats.model_requests, 1);
    assert.equal(stats.weather_requests, 0);
    assert.deepEqual(stats.maps_requests, []);
    assert.equal(await page.evaluate(() => window.__gpsCalls), 0);
    await send("Check the weather in State College, Pennsylvania, United States");
    await expect(page.getByText(/^Weather retrieved:/)).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole("link", { name: "Open-Meteo" })).toBeVisible();
    assert.equal(await page.evaluate(() => window.__gpsCalls), 0);
    await send("Find coffee shops near me");
    await expect(page.getByText("Use your current location?", { exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => window.__gpsCalls), 0);
    await page.getByRole("button", { name: "Use current location", exact: true }).click();
    await expect(page.getByText("Google Maps", { exact: true })).toBeVisible();
    await expect(page.getByText("Google Maps", { exact: true })).toHaveAttribute("translate", "no");
    await expect(page.getByRole("link", { name: "Fixture Coffee 2", exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => window.__gpsCalls), 1);
    await send("How long would it take to walk to the second one?");
    await expect(page.getByText("Use your current location?", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Use current location", exact: true }).click();
    await expect(page.getByText("Estimated walking time", { exact: true })).toBeVisible();
    await expect(page.getByText(/About 12 min/)).toBeVisible();
    await expect(page.getByText(/Walking routes are in beta/)).toBeVisible();
    const beforeMath = await state();
    const gpsBeforeMath = await page.evaluate(() => window.__gpsCalls);
    await send("What is two plus two?");
    await expect(page.getByText("Four.", { exact: true })).toHaveCount(2);
    const afterMath = await state();
    assert.equal(afterMath.model_requests, beforeMath.model_requests + 1);
    assert.equal(afterMath.weather_requests, beforeMath.weather_requests);
    assert.deepEqual(afterMath.maps_requests, beforeMath.maps_requests);
    assert.equal(await page.evaluate(() => window.__gpsCalls), gpsBeforeMath);
    await send("Find coffee near me again");
    await expect(page.getByText("Use your current location?", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Don’t share location", exact: true }).click();
    await expect(page.getByText(/^Location wasn't shared/)).toBeVisible();
    assert.equal(await page.evaluate(() => window.__gpsCalls), gpsBeforeMath);
    await openDiagnostics(page);
    await page.getByRole("button", { name: "Copy / share report", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__report)).toBeTruthy();
    const report = await page.evaluate(() => window.__report);
    for (const value of ["40.79", "77.86", "latitude", "longitude", "Fixture Coffee", "State College", ready.proof, accessToken, "https://www.google.com/maps"]) assert(!report.includes(value), "Tool content entered diagnostic export");
    await page.getByRole("button", { name: "Close Diagnostics", exact: true }).click();
    await page.getByRole("button", { name: "New conversation", exact: true }).click();
    await expect(page.getByText("What’s on your mind?")).toBeVisible();
    await send("Check the weather near me");
    await expect(page.getByText("Use your current location?", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Stop reply", exact: true }).click();
    await expect(page.getByText("Use your current location?", { exact: true })).toHaveCount(0);
    assert.deepEqual(errors, []);
    const metrics = await page.evaluate(() => window.__tools.filter(t => t.type === "tool.status" && t.phase === "completed"));
    output.push({ ordinary_browser_turn_ms: ordinaryMs, completed_tools: metrics, weather: live ? "REAL Open-Meteo" : "synthetic HTTP fixture", model: "synthetic Responses events", maps: "synthetic fixtures" });
    console.log("PASS actual Jarvis Web: ordinary streaming, weather, explicit location approval, Maps sources, verified second-place route, unrelated follow-up, denial, Stop, and diagnostic privacy.");
    console.log(JSON.stringify(output[0]));
  } catch (error) {
    const page = browser?.contexts()[0]?.pages()[0];
    if (page) {
      // Controlled fixture prompts/results only; never print enrollment input,
      // credential-bearing subprocess output, context replies or raw tool JSON.
      console.error(JSON.stringify({ browser_tools: await page.evaluate(() => window.__tools),
        alerts: await page.getByRole("alert").allTextContents(),
        public_answers: await page.getByText(/^Location wasn't shared|^Weather retrieved:/).allTextContents() }));
    }
    throw error;
  } finally {
    await browser?.close();
    if (processFixture && processFixture.exitCode === null) {
      const ended = new Promise(resolve => processFixture.once("exit", resolve));
      if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(processFixture.pid), "/T", "/F"], { stdio: "ignore" });
      else processFixture.kill();
      await ended;
    }
    await new Promise(resolve => site.server.close(resolve));
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
