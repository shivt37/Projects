const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = "D:/image/Projects/Projects";
const htmlPath = path.join(root, "public/projects/svg-composer/index.html");
const streaming = "D:/image/New folder/final-badge/new/Streaming";
const temp = "C:/Users/Admin/AppData/Local/Temp/opencode/svg-restore-test";
const watchdog = setTimeout(() => { process.stderr.write("HARD TIMEOUT\n"); process.exit(2); }, 180000);
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error("TIMEOUT " + label)), ms))]);

if (!fs.existsSync(temp)) fs.mkdirSync(temp, { recursive: true });
const syntheticPath = path.join(temp, "nonzero-origin.svg");
const hbomax = fs.readFileSync(path.join(streaming, "hbomax_black.svg"), "utf8");
fs.writeFileSync(syntheticPath, hbomax.replace('viewBox="0 0 50 14"', 'viewBox="5 7 50 14"'));

function findSvgLayer(layers) {
  for (const layer of layers || []) {
    if (layer.type === "svg") return layer;
    const nested = findSvgLayer(layer.children);
    if (nested) return nested;
  }
  return null;
}

async function ready(page) {
  await withTimeout(page.waitForFunction(() => {
    const app = document.querySelector("#badgeComposerMode");
    return !!window.GlyphBadgeComposer && !!app && !app.hasAttribute("aria-busy");
  }, { timeout: 25000 }), 30000, "ready");
}

async function openPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", e => errors.push(String(e)));
  await page.route("**/*", async route => {
    const u = new URL(route.request().url());
    if (u.host !== "local.test") return route.abort();
    if (u.pathname === "/public/projects/svg-composer/index.html") {
      return route.fulfill({ status: 200, contentType: "text/html", body: fs.readFileSync(htmlPath, "utf8") });
    }
    const file = path.join(root, decodeURIComponent(u.pathname));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.abort();
    const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".wasm": "application/wasm" };
    await route.fulfill({ status: 200, contentType: types[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
  });
  await withTimeout(page.goto("http://local.test/public/projects/svg-composer/index.html", { waitUntil: "domcontentloaded" }), 30000, "goto");
  await ready(page);
  await page.evaluate(async () => {
    try { indexedDB.deleteDatabase("GlyphStudioBadgeDrafts"); } catch (_) {}
    try { localStorage.removeItem("glyphStudioBadgeDraft"); } catch (_) {}
  });
  await withTimeout(page.reload({ waitUntil: "domcontentloaded" }), 30000, "clear reload");
  await ready(page);
  return { page, errors };
}

async function importSvg(page, filePath) {
  const before = await page.textContent("#bcStatus");
  await page.setInputFiles("#bcSvgFile", filePath);
  await withTimeout(page.waitForFunction(previous => {
    const now = document.querySelector("#bcStatus")?.textContent || "";
    return now !== previous && /Imported/i.test(now);
  }, before, { timeout: 25000 }), 30000, "import svg");
  await page.waitForTimeout(200);
}

async function persist(page) {
  await page.evaluate(() => window.GlyphBadgeComposer.refreshCanvas());
  await page.waitForTimeout(700);
}

async function svgMetrics(page) {
  return withTimeout(page.evaluate(() => {
    const api = window.GlyphBadgeComposer;
    const walk = list => {
      for (const l of list || []) {
        if (l.type === "svg") return l;
        const nested = walk(l.children);
        if (nested) return nested;
      }
      return null;
    };
    const layer = walk(api.getVisibleLayerTree());
    if (!layer) return null;
    return {
      id: layer.id,
      w: layer.w,
      h: layer.h,
      viewX: layer.viewX,
      viewY: layer.viewY,
      viewW: layer.viewW,
      viewH: layer.viewH,
      bounds: api.getLayerBounds(layer.id),
      viewBoxes: [...document.querySelectorAll("#bcStage svg[viewBox]")].map(n => n.getAttribute("viewBox"))
    };
  }), 15000, "svg metrics");
}

async function selectedBounds(page) {
  return withTimeout(page.evaluate(() => {
    const api = window.GlyphBadgeComposer;
    const id = api.getSelectedLayerIds()[0];
    if (!id) return null;
    return { id, type: api.getLiveLayer(id)?.type || null, bounds: api.getLayerBounds(id) };
  }), 15000, "selected bounds");
}

async function hasSvgLayer(page) {
  return withTimeout(page.evaluate(() => {
    const api = window.GlyphBadgeComposer;
    const walk = list => (list || []).some(l => l.type === "svg" || walk(l.children));
    return walk(api.getVisibleLayerTree());
  }), 15000, "has svg layer");
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" });
  let failures = [];
  try {
    {
      const { page, errors } = await openPage(browser);
      await importSvg(page, path.join(streaming, "hbomax_black.svg"));
      await persist(page);
      const before = await svgMetrics(page);
      assert.ok(before, "hbomax import did not create an SVG layer");
      assert.strictEqual(before.viewW, 50, "import viewW");
      assert.strictEqual(before.viewH, 14, "import viewH");
      assert.ok(before.viewBoxes.includes("0 0 50 14"), "import nested viewBox " + JSON.stringify(before.viewBoxes));
      assert.ok(before.bounds.w > 40, "import bounds width " + before.bounds.w);
      await withTimeout(page.reload({ waitUntil: "domcontentloaded" }), 30000, "hbomax reload");
      await ready(page);
      const after = await svgMetrics(page);
      assert.ok(after, "hbomax reload did not restore an SVG layer");
      assert.strictEqual(after.viewW, 50, "reload viewW");
      assert.strictEqual(after.viewH, 14, "reload viewH");
      assert.ok(after.viewBoxes.includes("0 0 50 14"), "reload nested viewBox " + JSON.stringify(after.viewBoxes));
      assert.ok(after.bounds.w > 40, "reload bounds width " + after.bounds.w);
      assert.deepStrictEqual(errors, [], "page errors");
      process.stdout.write("PASS whole-SVG viewport survives reload\n");
      await page.close();
    }

    {
      const { page, errors } = await openPage(browser);
      await importSvg(page, path.join(streaming, "hbomax_black.svg"));
      const projectText = await page.evaluate(() => window.GlyphBadgeComposer.getProjectJson());
      const project = JSON.parse(projectText);
      const layer = findSvgLayer(project.layers);
      assert.ok(layer, "project JSON has no SVG layer");
      layer.viewW = 300;
      layer.viewH = 150;
      const corrupted = Buffer.from(JSON.stringify(project));
      await page.setInputFiles("#bcProjectFile", { name: "corrupted-project.json", mimeType: "application/json", buffer: corrupted });
      await page.waitForTimeout(900);
      const restored = await svgMetrics(page);
      assert.ok(restored, "corrupted project did not restore an SVG layer");
      assert.strictEqual(restored.viewW, 50, "self-healed viewW");
      assert.strictEqual(restored.viewH, 14, "self-healed viewH");
      assert.ok(restored.viewBoxes.includes("0 0 50 14"), "self-healed nested viewBox " + JSON.stringify(restored.viewBoxes));
      assert.ok(restored.bounds.w > 40, "self-healed bounds width " + restored.bounds.w);
      assert.deepStrictEqual(errors, [], "page errors");
      process.stdout.write("PASS corrupted viewport self-heals on project restore\n");
      await page.close();
    }

    {
      const { page, errors } = await openPage(browser);
      await importSvg(page, path.join(streaming, "Apple-TV_black.svg"));
      await persist(page);
      const before = await selectedBounds(page);
      assert.ok(before, "Apple-TV import produced no selected bounds");
      assert.ok(!(await hasSvgLayer(page)), "Apple-TV should decompose to editable layers");
      await withTimeout(page.reload({ waitUntil: "domcontentloaded" }), 30000, "apple reload");
      await ready(page);
      const after = await selectedBounds(page);
      assert.ok(after, "Apple-TV reload produced no selected bounds");
      assert.ok(Math.abs(after.bounds.w - before.bounds.w) < 0.5, `Apple-TV width drift ${before.bounds.w} -> ${after.bounds.w}`);
      assert.ok(Math.abs(after.bounds.h - before.bounds.h) < 0.5, `Apple-TV height drift ${before.bounds.h} -> ${after.bounds.h}`);
      assert.ok(!(await hasSvgLayer(page)), "Apple-TV should remain decomposed after reload");
      assert.deepStrictEqual(errors, [], "page errors");
      process.stdout.write("PASS flat SVG stays decomposed and stable\n");
      await page.close();
    }

    {
      const { page, errors } = await openPage(browser);
      await importSvg(page, syntheticPath);
      await persist(page);
      const before = await svgMetrics(page);
      assert.ok(before, "non-zero origin import did not create an SVG layer");
      assert.strictEqual(before.viewX, 5, "import viewX");
      assert.strictEqual(before.viewY, 7, "import viewY");
      await withTimeout(page.reload({ waitUntil: "domcontentloaded" }), 30000, "nonzero reload");
      await ready(page);
      const after = await svgMetrics(page);
      assert.ok(after, "non-zero origin reload did not restore an SVG layer");
      assert.strictEqual(after.viewX, 5, "reload viewX");
      assert.strictEqual(after.viewY, 7, "reload viewY");
      assert.strictEqual(after.viewW, 50, "reload viewW");
      assert.strictEqual(after.viewH, 14, "reload viewH");
      assert.ok(after.viewBoxes.includes("5 7 50 14"), "non-zero nested viewBox " + JSON.stringify(after.viewBoxes));
      assert.deepStrictEqual(errors, [], "page errors");
      process.stdout.write("PASS non-zero viewBox origin survives reload\n");
      await page.close();
    }
  } catch (e) {
    failures.push(String(e && e.stack || e));
  } finally {
    clearTimeout(watchdog);
    try { await withTimeout(browser.close(), 10000, "close"); } catch (e) { process.stderr.write("[close] " + String(e) + "\n"); }
    if (failures.length) {
      process.stderr.write("FAIL\n" + failures.join("\n") + "\n");
      process.exitCode = 1;
    } else {
      process.stdout.write("ALL PASS\n");
    }
    setTimeout(() => process.exit(process.exitCode || 0), 100);
  }
})();
