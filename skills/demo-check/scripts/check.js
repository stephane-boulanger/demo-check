#!/usr/bin/env node
// Opens one page in two engines and two screen sizes, and lists what a visitor would notice.
// Usage: node check.js <url> [output folder]
// Exit code: 0 nothing found, 1 something found, 2 the check could not run.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const OPEN_MS = 30_000;
const LOAD_MS = 10_000;
const SETTLE_MS = 1_500;
const MAX_LINKS = 40;

/** The first Playwright that has its Safari engine: project, this skill, then a global playwright or @playwright/cli. */
function loadPlaywright() {
  const places = [join(process.cwd(), "package.json"), import.meta.url];
  try {
    const root = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    places.push(join(root, "x.js"), join(root, "@playwright", "cli", "package.json"));
  } catch {
    // No npm on this machine: the local places may still work.
  }
  let installed = false;
  for (const place of places) {
    try {
      const playwright = createRequire(place)("playwright");
      installed = true;
      if (existsSync(playwright.webkit.executablePath())) return playwright;
    } catch {
      // Try the next place.
    }
  }
  const browsers = "npx playwright install chromium webkit";
  throw new Error(installed ? `The Safari engine is missing. Run: ${browsers}` : `Playwright is missing. Run: npm install --save-dev playwright && ${browsers}`);
}

/** Runs inside the page: goes down and back up, so that images loaded on scroll are asked for. */
async function scrollThrough() {
  for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 30; y += innerHeight, i++) {
    scrollTo({ top: y, behavior: "instant" });
    await new Promise((done) => setTimeout(done, 60));
  }
  scrollTo({ top: 0, behavior: "instant" });
}

/** Runs inside the page. */
function lookAtPage() {
  // Own text only: the text of a label can include the options of its list, and engines disagree on that.
  const ownText = (el) => [...(el?.childNodes ?? [])].filter((n) => n.nodeType === 3).map((n) => n.data).join(" ");
  const name = (el) => {
    const label = el.getAttribute("aria-label") || ownText(el.labels?.[0]).trim() || el.getAttribute("name") || el.id || "";
    return `${el.tagName.toLowerCase()}${label ? ` “${label.trim().slice(0, 40)}”` : ""}`;
  };
  const visible = (el) => el.checkVisibility({ visibilityProperty: true });
  const noText = ["checkbox", "radio", "range", "file", "color", "hidden", "submit", "button", "reset", "image"];
  const root = document.documentElement;
  const locked = [root, document.body].some((el) => el && /hidden|clip/.test(getComputedStyle(el).overflowX));
  return {
    // clientWidth, not innerWidth: Chrome on a phone widens innerWidth to fit a page that is too wide.
    overflow: locked ? 0 : root.scrollWidth - root.clientWidth,
    empty: !document.body || (document.body.innerText.trim() === "" && !document.querySelector("canvas, img, svg, video")),
    title: document.title.trim(),
    viewport: Boolean(document.querySelector('meta[name="viewport"]')),
    share: document.querySelector('meta[property="og:image"]')?.content ?? "",
    brokenImages: [...document.images]
      .filter((i) => i.complete && i.naturalWidth === 0 && i.currentSrc)
      .map((i) => i.currentSrc.slice(0, 200)),
    smallFields: [...document.querySelectorAll("input, select, textarea")]
      .filter((el) => visible(el) && !noText.includes(el.type) && parseFloat(getComputedStyle(el).fontSize) < 16)
      .map((el) => `${name(el)} ${parseFloat(getComputedStyle(el).fontSize)}px`),
    links: [...new Set([...document.links].map((a) => a.href.split("#")[0]))].filter((h) => h.startsWith("http")),
  };
}

/** Playwright's own Chromium, or the Chrome already on the machine. */
function launch(type) {
  const ready = existsSync(type.executablePath());
  return type.launch(type.name() === "chromium" && !ready ? { channel: "chrome" } : {});
}

async function visit(browser, engine, screen, options, url, out) {
  const where = `${engine}, ${screen}`;
  const found = [];
  const skipped = [];
  const add = (kind, detail, more = "", at = "") => found.push({ kind, detail, where: where + more, at });
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.on("pageerror", (e) => add("script error", e.message.slice(0, 300), "", e.stack?.match(/https?:\/\/[^\s)]+?:\d+(?=:\d+)/)?.[0]));
  page.on("response", (r) => r.status() >= 400 && add("failed request", `${r.status()} ${r.url().slice(0, 200)}`));
  page.on("requestfailed", (r) => {
    const why = r.failure()?.errorText ?? "";
    if (!/abort|cancel/i.test(why)) add("failed request", `${why} ${r.url().slice(0, 200)}`);
  });
  let seen = null;
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: OPEN_MS });
    await page.waitForLoadState("load", { timeout: LOAD_MS }).catch(() => add("slow page", `still loading after ${LOAD_MS / 1000} seconds`));
    await page.waitForTimeout(SETTLE_MS);
    await page.evaluate(scrollThrough);
    await page.waitForTimeout(300);
    seen = await page.evaluate(lookAtPage);
    if (seen.empty) add("empty page", "nothing to see after loading");
    if (seen.overflow > 0) add("sideways scroll", "the page is wider than the screen", ` +${seen.overflow}px`);
    for (const src of seen.brokenImages) add("broken image", src);
    if (screen === "phone") {
      for (const field of seen.smallFields) add("iPhone zoom", `${field}: Safari zooms in when a field under 16px is tapped`);
    }
    // Playwright takes no Safari screenshot while a page is still loading.
    await page
      .screenshot({ path: join(out, `${engine}-${screen}.png`), timeout: LOAD_MS })
      .catch(() => skipped.push(`screenshot (${where})`));
  } catch (e) {
    const why = e.message.split("\n")[0].replace(/^page\.\w+: /, "").slice(0, 160);
    found.length = 0;
    add("does not open", "the page could not be checked", `: ${why}`);
  } finally {
    await context.close();
  }
  return { found, seen, skipped };
}

/** Only 404, 410 and unknown sites count: many sites refuse robots with other codes. */
async function deadLinks(links) {
  const checks = links.slice(0, MAX_LINKS).map(async (href) => {
    try {
      const r = await fetch(href, { signal: AbortSignal.timeout(10_000) });
      if ([404, 410].includes(r.status)) return { href, status: r.status, body: await r.text() };
      await r.body?.cancel();
    } catch (e) {
      if (e.cause?.code === "ENOTFOUND") return { href, status: "no such site:", body: "" };
      return { href, status: null };
    }
    return null;
  });
  return (await Promise.all(checks)).filter(Boolean);
}

/** A single-page app on a static host often sends its own page with a 404: visitors see it, link previews do not. */
async function sortDeadLinks(url, links, skipped) {
  const all = await deadLinks(links);
  const dead = all.filter((d) => d.status);
  for (const { href } of all.filter((d) => !d.status)) skipped.push(`${href} (no answer)`);
  if (!dead.length) return [];
  const home = await fetch(url, { signal: AbortSignal.timeout(10_000) }).then((r) => r.text(), () => null);
  return dead.map(({ href, status, body }) =>
    body === home
      ? { kind: "hidden 404", detail: `${href} opens for visitors, but answers ${status}: no link preview, no search result` }
      : { kind: "dead link", detail: `${status} ${href}` },
  );
}

/** One line per problem, with every place where it shows. A missing image is not listed again as a failed request. */
export function merge(found) {
  const lines = new Map();
  const images = found.filter((f) => f.kind === "broken image").map((f) => f.detail);
  const engine = (where) => where.split(",")[0];
  for (const { kind, detail, where, at } of found) {
    if (kind === "failed request" && images.some((src) => detail.endsWith(src))) continue;
    // Chrome and Safari word the same script error differently: same line of code, other engine, same problem.
    const twin = at && [...lines].find(([, l]) => l.at === at && (l.words[engine(where)] ?? detail) === detail);
    const key = twin ? twin[0] : `${kind}\n${detail}`;
    const line = lines.get(key) ?? { kind, detail, where: [], at, words: {} };
    line.words[engine(where)] = detail;
    if (!line.where.includes(where)) line.where.push(where);
    lines.set(key, line);
  }
  return [...lines.values()].map(({ kind, detail, where }) => ({ kind, detail, where }));
}

export async function check(url, out) {
  const { chromium, webkit, devices } = loadPlaywright();
  await mkdir(out, { recursive: true });
  const screens = { phone: devices["iPhone 15"], laptop: { viewport: { width: 1280, height: 800 } } };
  const visits = await Promise.all(
    Object.entries({ chrome: chromium, safari: webkit }).map(async ([engine, type]) => {
      const browser = await launch(type);
      try {
        return await Promise.all(Object.entries(screens).map(([s, o]) => visit(browser, engine, s, o, url, out)));
      } finally {
        await browser.close();
      }
    }),
  );
  const all = visits.flat();
  const found = all.flatMap((v) => v.found);
  const seen = all.find((v) => v.seen)?.seen;
  const skipped = all.flatMap((v) => v.skipped);
  if (seen) {
    const add = (kind, detail) => found.push({ kind, detail, where: "page" });
    if (!seen.title) add("no title", "the browser tab has no name");
    if (!seen.viewport) add("no phone layout", "the viewport meta tag is missing");
    if (!seen.share) add("no share image", "a shared link shows no picture (og:image)");
    else if (!/^https?:/.test(seen.share)) add("share image", `og:image must be a full address: ${seen.share.slice(0, 200)}`);
    else if ((await deadLinks([seen.share])).some((d) => d.status)) add("share image", `og:image does not open: ${seen.share.slice(0, 200)}`);
    for (const { kind, detail } of await sortDeadLinks(url, seen.links, skipped)) add(kind, detail);
    if (seen.links.length > MAX_LINKS) skipped.push(`${seen.links.length - MAX_LINKS} links not checked (limit ${MAX_LINKS})`);
  }
  return { url, problems: merge(found), skipped };
}

export function report({ url, problems, skipped }) {
  const head = problems.length ? `${problems.length} found` : "nothing found";
  return [
    `# Demo check: ${head}`,
    "",
    url,
    "",
    ...problems.map((p) => `- **${p.kind}**: ${p.detail} (${p.where.join("; ")})`),
    ...skipped.map((s) => `- not checked: ${s}`),
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [url, out = "demo-check-report"] = process.argv.slice(2);
  try {
    if (!/^https?:\/\//.test(url ?? "")) throw new Error("Usage: node check.js <http address> [output folder]");
    const result = await check(url, out);
    await writeFile(join(out, "report.md"), report(result));
    await writeFile(join(out, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
    console.log(report(result));
    process.exitCode = result.problems.length ? 1 : 0;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
}
