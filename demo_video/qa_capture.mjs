import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(
  "C:\\Users\\DELL\\.gemini\\antigravity\\scratch\\msw-pw\\node_modules\\playwright-core",
);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT, "apps", "web", "dist");
const CAPTURES_DIR = path.join(__dirname, "captures");
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function startStaticServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      if (!urlPath.startsWith("/gaussperp")) {
        res.writeHead(302, { Location: "/gaussperp/" });
        res.end();
        return;
      }
      let rel = urlPath.slice("/gaussperp".length);
      if (!rel || rel === "/") rel = "/index.html";
      const filePath = path.join(distDir, rel.replace(/^\/+/, ""));
      const target =
        fs.existsSync(filePath) && fs.statSync(filePath).isFile()
          ? filePath
          : path.join(distDir, "index.html");
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(target).pipe(res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function auditDom(page, tabName) {
  return await page.evaluate((name) => {
    const text = document.body.innerText || "";
    const badTokens = [];
    for (const pat of [/\bNaN\b/g, /\bundefined\b/g, /\bInfinity\b/g, /Buffer is not defined/gi]) {
      const m = text.match(pat);
      if (m) badTokens.push({ pattern: pat.toString(), count: m.length });
    }

    const svgs = Array.from(document.querySelectorAll("svg"));
    const brokenSvgs = [];
    let chartSvgs = 0;
    for (const svg of svgs) {
      const rect = svg.getBoundingClientRect();
      const paths = Array.from(svg.querySelectorAll("path"));
      const hasInvalidPath = paths.some((p) => {
        const d = p.getAttribute("d") || "";
        return d.includes("NaN") || d.includes("Infinity");
      });
      if (rect.width >= 180) chartSvgs++;
      if (rect.width === 0 || rect.height === 0 || hasInvalidPath) {
        brokenSvgs.push({
          width: rect.width,
          height: rect.height,
          hasInvalidPath,
          viewBox: svg.getAttribute("viewBox"),
        });
      }
    }

    const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth + 2;
    return {
      tabName: name,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollHeight: document.documentElement.scrollHeight,
      overflowX,
      totalSvgs: svgs.length,
      chartSvgs,
      brokenSvgs,
      badTokens,
      snippet: text.slice(0, 600).replace(/\s+/g, " "),
    };
  }, tabName);
}

async function main() {
  fs.mkdirSync(CAPTURES_DIR, { recursive: true });
  const { server, port } = await startStaticServer(DIST_DIR);
  const url = `http://127.0.0.1:${port}/gaussperp/`;
  console.log(`[qa] Serving ${DIST_DIR} at ${url}`);

  let browser;
  const consoleErrors = [];
  const consoleWarnings = [];
  const pageErrors = [];
  const failedRequests = [];

  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-gpu-sandbox",
        "--disable-dev-shm-usage",
        "--window-size=1920,1080",
      ],
    });
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    page.on("console", (msg) => {
      const type = msg.type();
      const txt = msg.text();
      if (type === "error") consoleErrors.push(txt);
      else if (type === "warning") consoleWarnings.push(txt);
    });
    page.on("pageerror", (err) => {
      pageErrors.push(String(err.stack || err));
    });
    page.on("requestfailed", (req) => {
      failedRequests.push({
        url: req.url(),
        method: req.method(),
        failure: req.failure()?.errorText || "unknown",
      });
    });

    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });

    // Wait for Pyth prices + live Devnet markets to populate (up to 18s)
    console.log("[qa] Waiting for live Pyth Devnet, Hyperliquid/Binance & pm-AMM Devnet feeds...");
    await page
      .waitForFunction(
        () => {
          const txt = document.body.innerText || "";
          const hasPrice = /\$[0-9]{2,}\.[0-9]{2}/.test(txt);
          const hasNotLoading = !txt.includes("Loading live Devnet markets");
          return hasPrice && hasNotLoading;
        },
        { timeout: 18_000 },
      )
      .catch(() => console.log("[qa] Timed out waiting for some live feeds, proceeding with capture..."));

    // Give extra 3.5s for burner faucet & secondary RPC batch calls to settle
    await page.waitForTimeout(3500);

    const tabs = [
      { label: "Hedge Terminal", file: "01_hedge_terminal.png", waitMs: 1200 },
      { label: "Range Ladders", file: "02_range_ladders.png", waitMs: 3000 },
      { label: "LVR Quant Lab", file: "03_lvr_quant_lab.png", waitMs: 1800 },
      { label: "Vaults & Duels", file: "04_vaults_duels.png", waitMs: 3000 },
      { label: "Pyth & Traction", file: "05_oracle_traction.png", waitMs: 2500 },
    ];

    const audits = [];
    for (const t of tabs) {
      const btn = page.locator("header nav button", { hasText: t.label }).first();
      await btn.click();
      await page.waitForTimeout(t.waitMs);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(250);

      const outPath = path.join(CAPTURES_DIR, t.file);
      await page.screenshot({ path: outPath, fullPage: false });
      const audit = await auditDom(page, t.label);
      audits.push({ ...audit, screenshot: outPath });
      console.log(
        `[qa] Captured ${t.file} | scrollH=${audit.scrollHeight} | overflowX=${audit.overflowX} | SVGs=${audit.totalSvgs} (charts=${audit.chartSvgs}, broken=${audit.brokenSvgs.length}) | badTokens=${audit.badTokens.length}`,
      );
    }

    // Also capture a full-page shot of Hedge Terminal if scrollHeight > 1080 so we can verify nothing below fold is broken
    await page.locator("header nav button", { hasText: "Hedge Terminal" }).first().click();
    await page.waitForTimeout(600);
    const fullHedge = path.join(CAPTURES_DIR, "01_hedge_terminal_full.png");
    await page.screenshot({ path: fullHedge, fullPage: true });

    const report = {
      capturedAt: new Date().toISOString(),
      consoleErrors,
      consoleWarnings,
      pageErrors,
      failedRequests,
      audits,
    };
    fs.writeFileSync(path.join(CAPTURES_DIR, "qa_report.json"), JSON.stringify(report, null, 2));

    console.log("\n=== QA SUMMARY ===");
    console.log("Page Errors:", pageErrors.length);
    for (const e of pageErrors) console.log("  PAGEERROR:", e);
    console.log("Console Errors:", consoleErrors.length);
    for (const e of consoleErrors) console.log("  CONSOLE_ERR:", e);
    console.log("Console Warnings:", consoleWarnings.length);
    console.log("Failed Requests:", failedRequests.length);
    for (const r of failedRequests) console.log("  REQ_FAIL:", r.method, r.url, "->", r.failure);
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
  }
}

main().catch((err) => {
  console.error("[qa] FATAL:", err);
  process.exit(1);
});
