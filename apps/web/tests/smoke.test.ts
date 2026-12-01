import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(WEB_ROOT, "dist");
const BASE_PATH = "/gaussperp/";

function mimeFor(filePath: string): string {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".js") || filePath.endsWith(".mjs")) {
    return "application/javascript; charset=utf-8";
  }
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function startStaticServer(rootDir: string, basePath: string): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url ?? "/").split("?")[0];
      if (!urlPath.startsWith(basePath)) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const rel = urlPath.slice(basePath.length) || "index.html";
      const safePath = path.resolve(rootDir, rel);
      if (!safePath.startsWith(path.resolve(rootDir))) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      res.writeHead(200, { "content-type": mimeFor(safePath) });
      fs.createReadStream(safePath).pipe(res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}${basePath}` });
    });
  });
}

describe("@gaussperp/web production bundle & runtime smoke tests", () => {
  it("enforces SPEC §4.1 polyfill-first bootstrap guardrail in src/main.tsx", () => {
    const mainSrc = fs.readFileSync(path.join(WEB_ROOT, "src", "main.tsx"), "utf8");
    const polyfillIdx = mainSrc.indexOf('import "./polyfills"');
    const dynamicAppIdx = mainSrc.indexOf('import("./App")');
    assert.ok(polyfillIdx >= 0, "main.tsx must import ./polyfills first");
    assert.ok(dynamicAppIdx > polyfillIdx, "main.tsx must dynamically import ./App after polyfills");
    assert.ok(
      !/^import\s+.*from\s+["'](@solana|@anchor-lang|@pm-amm|@gaussperp)/m.test(mainSrc),
      "main.tsx must not statically import Solana/Anchor before Buffer polyfill runs",
    );
  });

  it("emits valid dist/index.html with /gaussperp/ base asset paths", () => {
    const htmlPath = path.join(DIST_DIR, "index.html");
    assert.ok(fs.existsSync(htmlPath), "dist/index.html must exist (run pnpm build first)");
    const html = fs.readFileSync(htmlPath, "utf8");
    assert.ok(html.includes('<div id="root"></div>'), "index.html must contain #root mount node");
    assert.ok(html.includes("GaussPerp"), "index.html must contain GaussPerp title");

    const assetRefs = [...html.matchAll(/(?:src|href)="(\/gaussperp\/assets\/[^"]+)"/g)].map(
      (m) => m[1],
    );
    assert.ok(assetRefs.length >= 2, `Expected >= 2 /gaussperp/assets/* refs, found ${assetRefs.length}`);

    for (const ref of assetRefs) {
      const rel = ref.slice(BASE_PATH.length);
      const diskPath = path.join(DIST_DIR, rel);
      assert.ok(fs.existsSync(diskPath), `Missing built asset on disk: ${ref}`);
      const stat = fs.statSync(diskPath);
      assert.ok(stat.size > 0, `Built asset must be non-empty: ${ref}`);
    }
  });

  it("passes syntax validation on every emitted JS bundle in dist/assets/", () => {
    const assetsDir = path.join(DIST_DIR, "assets");
    const jsFiles = fs
      .readdirSync(assetsDir)
      .filter((f) => f.endsWith(".js"))
      .map((f) => path.join(assetsDir, f));
    assert.ok(jsFiles.length >= 2, "Expected entry + async App/vendor JS chunks");

    for (const file of jsFiles) {
      execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    }
  });

  it("serves /gaussperp/ and all linked JS/CSS assets with HTTP 200 via ephemeral static server", async () => {
    const { server, baseUrl } = await startStaticServer(DIST_DIR, BASE_PATH);
    try {
      const indexRes = await fetch(baseUrl);
      assert.equal(indexRes.status, 200, "GET /gaussperp/ must return HTTP 200");
      assert.match(indexRes.headers.get("content-type") ?? "", /text\/html/i);
      const html = await indexRes.text();

      const assetRefs = [...html.matchAll(/(?:src|href)="(\/gaussperp\/assets\/[^"]+)"/g)].map(
        (m) => m[1],
      );
      const origin = new URL(baseUrl).origin;
      for (const ref of assetRefs) {
        const res = await fetch(`${origin}${ref}`);
        assert.equal(res.status, 200, `Asset ${ref} must return HTTP 200`);
        const body = await res.text();
        assert.ok(body.length > 0, `Asset ${ref} returned empty body`);
      }

      // Confirm entry script boots globalThis.Buffer BEFORE importing solana/Anchor chunk
      const entryJsRef = assetRefs.find((r) => r.endsWith(".js") && r.includes("index-"));
      assert.ok(entryJsRef, "Expected hashed index-*.js entry chunk");
      const entryCode = await (await fetch(`${origin}${entryJsRef}`)).text();
      assert.ok(
        entryCode.includes("Buffer"),
        "Entry chunk must bundle Buffer polyfill ahead of App chunk",
      );
      assert.ok(
        !/^import[^;]*solana-/m.test(entryCode),
        "Entry chunk MUST NOT statically import solana chunk before globalThis.Buffer is set",
      );
      assert.ok(
        !html.includes("modulepreload") || !html.match(/modulepreload[^>]+solana-/),
        "index.html must not statically modulepreload solana chunk ahead of polyfills",
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
