import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { check, report } from "../skills/demo-check/scripts/check.js";

const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let server, origin;

before(async () => {
  server = createServer(async (req, res) => {
    if (req.url === "/ok.png" || req.url === "/favicon.ico") return res.writeHead(200, { "content-type": "image/png" }).end(DOT);
    if (req.url === "/never.png") return;
    const app = req.url.startsWith("/app");
    try {
      const html = await readFile(new URL(`./fixtures${app ? "/app.html" : req.url}`, import.meta.url), "utf8");
      res.writeHead(app && req.url !== "/app/" ? 404 : 200, { "content-type": "text/html" }).end(html.replaceAll("ORIGIN", origin));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const folder = () => mkdtemp(join(tmpdir(), "demo-check-"));

test("a clean page gives no false alarm, and four screenshots", async () => {
  const out = await folder();
  assert.deepEqual((await check(`${origin}/clean.html`, out)).problems, []);
  assert.equal((await readdir(out)).filter((f) => f.endsWith(".png")).length, 4);
});

test("every planted problem is found, and nothing else", async () => {
  const { problems } = await check(`${origin}/broken.html`, await folder());
  assert.deepEqual(
    problems.map((p) => p.kind).sort(),
    ["broken image", "dead link", "iPhone zoom", "no title", "script error", "share image", "sideways scroll"].sort(),
  );
  assert.deepEqual(problems.find((p) => p.kind === "iPhone zoom").where.sort(), ["chrome, phone", "safari, phone"]);
  assert.equal(problems.find((p) => p.kind === "sideways scroll").where.length, 4);
  assert.equal(problems.find((p) => p.kind === "script error").where.length, 4);
  assert.match(report({ url: origin, problems, skipped: [] }), /7 found/);
});

test("hidden overflow is no alarm, a broken image far down and an unknown site are", async () => {
  const { problems } = await check(`${origin}/tricky.html`, await folder());
  assert.deepEqual(problems.map((p) => p.kind).sort(), ["broken image", "dead link"]);
});

test("a page that never finishes loading is still checked", async () => {
  const { problems, skipped } = await check(`${origin}/slow.html`, await folder());
  assert.deepEqual(problems.map((p) => p.kind), ["slow page"]);
  assert.equal(problems[0].where.length, 4);
  assert.ok(skipped.every((s) => s.startsWith("screenshot (safari")));
});

test("an app page served with a 404 is not called a dead link", async () => {
  const { problems } = await check(`${origin}/app/`, await folder());
  assert.deepEqual(problems.map((p) => p.kind), ["hidden 404"]);
});

test("a server that is down is reported, not hidden", async () => {
  const closed = createServer();
  await new Promise((ready) => closed.listen(0, "127.0.0.1", ready));
  const { port } = closed.address();
  await new Promise((done) => closed.close(done));
  const { problems } = await check(`http://127.0.0.1:${port}/`, await folder());
  assert.deepEqual(problems.map((p) => p.kind), ["does not open"]);
});
