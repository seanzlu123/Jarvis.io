// Standalone component fixtures: no App entry, auth, sockets, capture or provider calls.
const path = require("node:path");
const fs = require("node:fs/promises");
const assert = require("node:assert/strict");
const { chromium, expect } = require("@playwright/test");
const root = path.resolve(__dirname, "..");

(async () => {
  // Export a separate, explicit component-test entry with the installed Expo CLI.
  // App/index and production configuration stay unchanged.
  const directory = path.join(root, "dist/product-preview");
  const result = require("node:child_process").spawnSync(process.execPath, [
    path.join(root, "node_modules/expo/bin/cli"), "export:embed", "--platform", "web",
    "--entry-file", "src/product/testing/ProductPreview.tsx",
    "--bundle-output", path.join(directory, "main.js"), "--assets-dest", directory,
    "--dev", "false", "--minify", "false", "--max-workers", "2", "--reset-cache",
  ], { cwd: root, stdio: "inherit", env: { ...process.env, EXPO_NO_DOTENV: "1" } });
  assert.equal(result.status, 0, "Component fixture export failed");
  const html = (await fs.readFile(path.join(__dirname, "product-preview/index.html"), "utf8"))
    .replace('type="module" src="/main.tsx"', 'src="/main.js"');
  const server = require("node:http").createServer(async (request, response) => {
    if (request.url === "/") { response.setHeader("Content-Type", "text/html"); return response.end(html); }
    const pathname = new URL(request.url, "http://localhost").pathname;
    if (pathname === "/favicon.ico") return response.writeHead(204).end();
    const file = path.resolve(directory, "." + decodeURIComponent(pathname));
    if (!file.startsWith(directory + path.sep)) return response.writeHead(403).end();
    try {
      const body = await fs.readFile(file);
      response.setHeader("Content-Type", file.endsWith(".js") ? "application/javascript; charset=utf-8" : file.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream");
      response.end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    const address = server.address();
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({ viewport: { width: 393, height: 852 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => { errors.push(error.message); console.error("Component fixture:", error.message); });
    page.on("console", message => { if (message.type() === "error") console.error("Component fixture:", message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}`);
    await expect(page.getByRole("textbox", { name: "Message Jarvis" })).toBeVisible();
    await page.waitForFunction(() => window.__productFixture);
    const surface = name => page.evaluate(name => window.__productFixture.surface(name), name);
    const resource = status => page.evaluate(status => window.__productFixture.resource(status), status);
    const screenshots = path.join(root, "artifacts/product-v02");
    await fs.mkdir(screenshots, { recursive: true });
    async function shot(name) {
      await expect(page.getByRole("heading").first()).toBeVisible();
      await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
      await expect.poll(() => page.locator('[data-testid^="product-icon-"]').evaluateAll(elements => elements.every(element => element.querySelector("svg")))).toBe(true);
      const geometry = await page.locator('[data-testid^="product-icon-"]').evaluateAll(elements => elements.map(element => {
        const svg = element.querySelector("svg"); const box = element.getBoundingClientRect(); const rendered = svg.getBoundingClientRect();
        return { icon: element.getAttribute("data-testid"), width: box.width, height: box.height, renderedWidth: rendered.width, renderedHeight: rendered.height };
      }));
      assert(geometry.every(icon => icon.width > 0 && icon.width === icon.renderedWidth && icon.height === icon.renderedHeight), JSON.stringify(geometry));
      await page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: "disabled" });
    }
    await expect(page.getByText("Learned: prefers low-complexity interfaces", { exact: true })).toBeVisible();
    const chips = await page.getByRole("button", { name: "Open Personal Brain", exact: true }).evaluate(button => {
      const visual = button.firstElementChild.getBoundingClientRect();
      const sibling = button.previousElementSibling.getBoundingClientRect();
      return { visual: visual.height, sibling: sibling.height, target: button.getBoundingClientRect().height };
    });
    assert(Math.abs(chips.visual - chips.sibling) < 1 && chips.target >= 44, "Context pills must align visually while preserving the Brain touch target");
    await shot("01-conversation-fixture");
    await page.evaluate(() => window.__productFixture.learned(false));
    await expect(page.getByText("Learned: prefers low-complexity interfaces", { exact: true })).toHaveCount(0);
    const composer = page.getByRole("textbox", { name: "Message Jarvis" });
    await composer.fill("One\nTwo\nThree\nFour\nFive\nSix");
    await expect.poll(async () => (await composer.boundingBox()).height).toBeGreaterThan(100);
    assert((await composer.boundingBox()).height <= 132, "Composer must stop growing before covering the conversation");
    await composer.fill("Short again");
    await expect.poll(async () => (await composer.boundingBox()).height).toBeLessThan(60);
    await composer.fill("");
    await page.getByRole("textbox", { name: "Message Jarvis" }).fill("A typed message");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Fixture reply.")).toBeVisible();
    await page.getByRole("button", { name: "Open Chats", exact: true }).click();
    await expect(page.getByRole("button", { name: "Open conversation: Jarvis product redesign", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("TODAY", { exact: true })).toBeVisible();
    await expect(page.getByText("YESTERDAY", { exact: true })).toBeVisible();
    await shot("02-chats-fixture");
    const brainGap = await page.getByRole("button", { name: "Open Personal Brain", exact: true }).evaluate(button => {
      const previous = button.previousElementSibling.getBoundingClientRect();
      return button.getBoundingClientRect().top - previous.bottom;
    });
    assert(brainGap >= 15 && brainGap <= 17, "Brain entry should follow the conversation groups without a flexible spacer");
    await page.getByRole("textbox", { name: "Search conversations" }).fill("AI infrastructure");
    await expect(page.getByRole("button", { name: "Open conversation: Job search", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open conversation: CMPSC 464", exact: true })).toHaveCount(0);
    await page.getByRole("textbox", { name: "Search conversations" }).fill("no match");
    await expect(page.getByText("No conversations match your search.")).toBeVisible();
    await page.getByRole("textbox", { name: "Search conversations" }).fill("");
    await page.getByRole("button", { name: "Open conversation: CMPSC 464", exact: true }).click();
    await surface("chats");
    await expect(page.getByRole("button", { name: "Open conversation: CMPSC 464", exact: true })).toHaveAttribute("aria-pressed", "true");
    for (const status of ["loading", "empty", "unavailable"]) {
      await resource(status); await expect(page.getByText(status === "loading" ? "Loading conversations…" : status === "empty" ? "No conversations yet. Start a new one when you’re ready." : "Your conversations are not available right now.", { exact: true })).toBeVisible();
    }
    await resource("ready");
    await page.getByRole("button", { name: "New conversation", exact: true }).click();
    await expect(page.getByText("What’s on your mind?")).toBeVisible();
    await surface("brain");
    await expect(page.getByText("GOALS", { exact: true })).toBeVisible();
    await expect(page.getByText("PREFERENCES", { exact: true })).toBeVisible();
    await shot("03-personal-brain-fixture");
    await page.getByRole("button", { name: "Build Jarvis into a real product. explicit", exact: true }).click();
    await expect(page.getByText("Explicit · shared by you", { exact: true })).toBeVisible();
    await page.getByRole("textbox", { name: "Memory text" }).fill("Build a thoughtful Jarvis");
    await page.getByRole("button", { name: "Save memory", exact: true }).click();
    await page.getByRole("button", { name: "Build a thoughtful Jarvis. explicit", exact: true }).click();
    await page.getByRole("button", { name: "Pin memory", exact: true }).click();
    await page.getByRole("button", { name: "Build a thoughtful Jarvis. explicit. Pinned", exact: true }).click();
    await page.getByRole("button", { name: "Unpin memory", exact: true }).click();
    await page.getByRole("button", { name: "Build a thoughtful Jarvis. explicit", exact: true }).click();
    await page.getByRole("button", { name: "Delete memory", exact: true }).click();
    await expect(page.getByText("Build a thoughtful Jarvis", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Add memory", exact: true }).click();
    await page.getByRole("textbox", { name: "Memory text" }).fill("An explicit test memory");
    await page.getByRole("button", { name: "Save memory", exact: true }).click();
    await expect(page.getByText("An explicit test memory", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Prefers direct, concise explanations. inferred", exact: true }).click();
    await expect(page.getByText("Inferred · learned from conversation", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close Memory details", exact: true }).click();
    for (const status of ["loading", "empty", "unavailable"]) {
      await resource(status); await expect(page.getByText(status === "loading" ? "Loading your Brain…" : status === "empty" ? "Your Brain is ready for its first memory." : "Your Brain is not available yet.", { exact: true })).toBeVisible();
      const ask = page.getByRole("button", { name: "What do you know about me?", exact: true });
      if (status === "empty") await expect(ask).toBeEnabled();
      else await expect(ask).toBeDisabled();
    }
    await resource("ready");
    await page.getByRole("button", { name: "What do you know about me?", exact: true }).click();
    await expect(page.getByText("Brain summary", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close Brain summary", exact: true }).click();
    await page.getByRole("button", { name: "Close Personal Brain", exact: true }).click();
    await page.getByRole("button", { name: "Start voice mode", exact: true }).click();
    await expect(page.getByText("Listening…", { exact: true })).toBeVisible();
    await shot("04-voice-fixture");
    await expect(page.getByText("AirPods connected", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "End voice", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Message Jarvis" })).toBeVisible();
    for (const screen of ["conversation", "chats", "brain", "voice"]) {
      await surface(screen); await resource("ready");
      const targets = await page.getByRole("button").evaluateAll(elements => elements.map(element => ({ label: element.getAttribute("aria-label"), width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height })));
      assert(targets.every(target => target.width >= 44 && target.height >= 44), JSON.stringify(targets));
      await page.setViewportSize({ width: 320, height: 740 });
      assert(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), `${screen} overflowed at 320pt`);
      await page.setViewportSize({ width: 393, height: 852 });
    }
    const calls = await page.evaluate(() => window.__productFixture.calls);
    for (const call of ["send:A typed message", "select:course", "new", "edit:goal-1", "pin:goal-1:true", "pin:goal-1:false", "delete:goal-1", "add", "end-voice"]) assert(calls.includes(call), call);
    assert.deepEqual(errors, []);
    console.log("PASS product components: four surfaces, composer, optional notices, grouping/search/selection/new, all resource states, Brain add/edit/delete/pin/unpin/summary, voice exit, 44pt targets and 320pt layouts. Fixture screenshots: artifacts/product-v02.");
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
