import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { createHmac, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { checkTextContrast } from "./theme-contrast.mjs";
const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const repo = path.resolve(__dirname, "..");
const output = process.env.SMOKE_OUTPUT_DIR || path.join(tmpdir(), "herbads-batch-smoke");
const copy = {
  primaryText: "Ein besonderer Moment verdient ein besonderes Geschenk.",
  headline: "Dein persoenliches Geschenk",
  description: "Mit Liebe gestaltet",
  landingUrl: "https://example.com/product",
  callToAction: "SHOP_NOW",
  pageId: "123",
  instagramId: "456",
  urlTags: "utm_source=meta"
};
const variantCopy = {
  ...copy,
  primaryText: "Primaerer Text 1 aus Vorlage",
  headline: "Headline 1 aus Vorlage",
  description: "Beschreibung 1 aus Vorlage",
  primaryTexts: Array.from({ length: 5 }, (_, i) => `Primaerer Text ${i + 1} aus Vorlage`),
  headlines: Array.from({ length: 5 }, (_, i) => `Headline ${i + 1} aus Vorlage`),
  descriptions: Array.from({ length: 5 }, (_, i) => `Beschreibung ${i + 1} aus Vorlage`)
};
const files = [
  { id: "feed", name: "v1_1/1", path: "v1_1/1", width: 1485, height: 1856, placement: "feed" },
  {
    id: "story",
    name: "v1_9/16",
    path: "v1_9/16",
    width: 1485,
    height: 2640,
    placement: "story"
  }
].map((file) => ({
  ...file,
  kind: "image",
  mimeType: "image/png",
  size: 1000,
  thumbnailUrl: "/assets/herb-logo.png",
  modifiedTime: "2026-09-15T10:00:00Z"
}));
const initialGroups = [{ id: "ad-1", name: "v1_1/1", feedFileId: "feed", storyFileId: "story" }];
let fixtureCurrency = "EUR";
function fixture(accountId = "account-a", presets = [], jobs = [], favoriteTemplateIds = []) {
  return {
    folder: { id: "folder", name: "Batch 01 - Herbstkampagne" },
    accounts: [
      { id: "account-a", metaAccountId: "act_111", name: "Testkonto A", currency: fixtureCurrency },
      { id: "account-b", metaAccountId: "act_222", name: "Testkonto B", currency: "EUR" }
    ],
    accountId,
    favoriteTemplateIds,
    campaigns: [
      {
        id: "789",
        name: "Sales - Deutschland",
        objective: "OUTCOME_SALES",
        status: "ACTIVE",
        dailyBudget: 0,
        lifetimeBudget: 0
      },
      {
        id: "790",
        name: "Sales - CBO",
        objective: "OUTCOME_SALES",
        status: "ACTIVE",
        dailyBudget: 10000,
        lifetimeBudget: 0
      },
      {
        id: "791",
        name: "Paused campaign",
        objective: "OUTCOME_SALES",
        status: "PAUSED",
        dailyBudget: 0,
        lifetimeBudget: 0
      },
      {
        id: "792",
        name: "Sales - CBO Lifetime",
        objective: "OUTCOME_SALES",
        status: "ACTIVE",
        dailyBudget: 0,
        lifetimeBudget: 100000
      }
    ],
    templates: ["789", "790", "791"].map((id) => ({
      id: `9${id}`,
      campaignId: id,
      name: "Website Purchases",
      raw: {
        daily_budget: id === "789" ? "6500" : "4500",
        optimization_goal: "OFFSITE_CONVERSIONS",
        promoted_object: { pixel_id: "333", custom_event_type: "PURCHASE" },
        targeting: { age_min: 18, age_max: 65, geo_locations: { countries: [id === "789" ? "DE" : "AT"] } }
      }
    })),
    presets,
    suggestions: [{ ...copy, id: "suggestion", spend: 1200, purchases: 40, revenue: 5000, adCount: 3 }],
    files,
    groups: initialGroups,
    ignoredFiles: ["Briefing.pdf"],
    recentJobs: jobs,
    metaConfigured: true
  };
}
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

async function main() {
  await mkdir(output, { recursive: true });
  const sourceId = "00000000-0000-4000-8000-000000000001";
  const source = {
    id: sourceId, client_id: "test-client", ad_account_id: "account-a", drive_folder_id: "folder", meta_campaign_id: "789",
    name: "Batch 01 - Herbstkampagne", status: "completed", variant_number: 1, lease_token: null, lease_until: null,
    updated_at: "2026-11-23T10:00:00Z", error: null, state: { adsetId: "100", step: "done", media: {}, ads: {}, activated: true },
    payload: { input: { accountId: "account-a", folderId: "folder", campaignId: "789", templateId: "9789", activate: true, aiDisclosure: true,
      settings: { dailyBudget: "83", countries: ["DE", "AT"], locales: [{ id: 5, name: "Deutsch" }] },
      copy: variantCopy, groups: initialGroups }, files, metaAccountId: "act_111", campaign: fixture().campaigns[0],
      adsetPayload: fixture().templates[0].raw }
  };
  let persistedVariant = null;
  // Isolated Supabase and browser API fixtures: this test cannot create real Meta objects.
  const mock = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/rest/v1/user_preferences")) return res.end(JSON.stringify([{ theme: process.env.SMOKE_THEME ?? "light" }]));
    const url = new URL(req.url, "http://fixture");
    if (url.pathname === "/rest/v1/batch_folder_checks") return res.end(JSON.stringify({ drive_folder_id: "folder", name: source.name }));
    if (url.pathname === "/rest/v1/batch_launch_jobs") {
      const row = url.searchParams.get("select") === "variant_number" ? { variant_number: 1 }
        : url.searchParams.has("request_id") ? persistedVariant
        : url.searchParams.get("id") === `eq.${sourceId}` ? source : persistedVariant;
      return res.end(JSON.stringify(row));
    }
    res.end(req.url.startsWith("/auth/") ? '{"user":null}' : "[]");
  });
  const mockPort = await listen(mock);
  const reservation = http.createServer();
  const port = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const secret = randomUUID();
  const logs = [];
  const server = spawn(
    process.execPath,
    [require.resolve("next/dist/bin/next"), "dev", "--webpack", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: repo,
      windowsHide: true,
      env: {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-public",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-public",
        SUPABASE_SERVICE_ROLE_KEY: "test-service",
        APP_SESSION_SECRET: secret,
        META_SYSTEM_USER_ACCESS_TOKEN: "",
        NEXT_PUBLIC_APP_URL: origin,
        NEXT_TELEMETRY_DISABLED: "1"
      },
      stdio: ["ignore", "pipe", "pipe"]
    }
  );
  server.stdout.on("data", (data) => logs.push(data.toString()));
  server.stderr.on("data", (data) => logs.push(data.toString()));
  let browser;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (server.exitCode !== null) throw new Error("Next.js exited");
      try {
        ready = (await fetch(`${origin}/login`, { signal: AbortSignal.timeout(2000) })).ok;
      } catch {}
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert(ready, "Next.js readiness");
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const payload = Buffer.from(
      JSON.stringify({ email: "tester@herb-media.com", exp: Math.floor(Date.now() / 1000) + 3600 })
    ).toString("base64url");
    await context.addCookies([
      {
        name: "herbads-session",
        value: `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`,
        url: origin
      }
    ]);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let accountId = "account-a",
      saved = [],
      job = null,
      submitted = null,
      failOnce = true,
      steps = 0;
    let creationRequests = 0;
    let holdJobUpdates = false;
    let visualFixture = false;
    let verticalVideos = false;
    let regionalFixture = false;
    let liveLanguageIds = [5];
    let failLocaleNames = false;
    let variantFixture = false;
    let failCopy = false;
    let copyGate = null;
    let failIdentities = false;
    let partialIdentities = false;
    let emptyIdentities = false;
    let identityGate = null;
    let mediaRequests = 0;
    let catalogRequests = 0;
    let failCatalogs = false;
    let catalogWarnings = [];
    let failAiCopy = false;
    let aiCopyGate = null;
    const aiCopyRequests = [];
    const aiCopy = { primaryTexts: Array.from({ length: 5 }, (_, i) => `Testo della campagna ${i + 1}`),
      headlines: Array.from({ length: 5 }, (_, i) => `Titolo della campagna ${i + 1}`) };
    let pauseCampaignOnRefresh = false;
    let failMedia = false,
      failOptions = false,
      delayAccountB = false;
    let releaseAccountB, accountBStarted;
    const slowAccountB = new Promise((resolve) => {
      releaseAccountB = resolve;
    });
    const accountBRequested = new Promise((resolve) => {
      accountBStarted = resolve;
    });
    let releaseMedia, releaseOptions;
    const slowMedia = new Promise((resolve) => {
      releaseMedia = resolve;
    });
    const slowOptions = new Promise((resolve) => {
      releaseOptions = resolve;
    });
    const favorites = { "account-a": [], "account-b": [] };
    await page.route("**/api/clients/test-client/batches/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      let result;
      if (url.pathname.endsWith("/favorites")) {
        const body = request.postDataJSON();
        favorites[body.accountId] = body.favorite
          ? [...new Set([...favorites[body.accountId], body.templateId])]
          : favorites[body.accountId].filter((id) => id !== body.templateId);
        result = { favoriteTemplateIds: favorites[body.accountId] };
      } else if (url.pathname.endsWith("/presets")) {
        const body = request.postDataJSON();
        if (request.method() === "DELETE") saved = saved.filter((item) => item.id !== body.id);
        else saved = [{ ...body.preset, id: "preset-1" }];
        result = { presets: saved };
      } else if (url.pathname.endsWith("/locales")) {
        const ids = url.searchParams.get("ids");
        if (ids && failLocaleNames)
          return route.fulfill({ status: 503, json: { error: "Language lookup unavailable" } });
        result = {
          locales: ids
            ? [
                { id: 5, name: "Deutsch" },
                { id: 9999, name: "Testsprache" }
              ].filter((item) => ids.split(",").includes(String(item.id)))
            : [{ id: 5, name: "Deutsch" }]
        };
      } else if (url.pathname.endsWith("/launch/generate-copy")) {
        aiCopyRequests.push(request.postDataJSON());
        if (failAiCopy) return route.fulfill({ status: 502, json: { errorCode: "providerError" } });
        const gate = aiCopyGate;
        if (gate) { gate.started(); await gate.promise; }
        result = aiCopy;
      } else if (url.pathname.endsWith("/launch/catalogs")) {
        catalogRequests++;
        if (failCatalogs) return route.fulfill({ status: 403, json: { error: "Test-Katalogzugriff fehlt" } });
        const catalogId = url.searchParams.get("catalogId");
        result = catalogId
          ? { productSets: catalogId === "100" ? [
              { id: "101", name: "Bestseller", productCount: 12 },
              { id: "102", name: "Sommer", productCount: 8 },
              { id: "103", name: "Leeres Set", productCount: 0 }
            ] : [] }
          : { warnings: catalogWarnings, catalogs: [
              { id: "100", name: "Shopify Product Catalog (i60npq-xu.myshopify.com)", productCount: 20 },
              { id: "200", name: "Weiterer Katalog", productCount: 10 }
            ] };
      } else if (url.pathname.endsWith("/launch/identities")) {
        if (failIdentities) return route.fulfill({ status: 503, json: { error: "Test-Identitaeten-Ausfall" } });
        const requestedAccount = url.searchParams.get("accountId");
        result = emptyIdentities
          ? { pages: [], instagramAccounts: [] }
          : requestedAccount === "account-b"
            ? {
                pages: [{ id: "223", name: "Seite Konto B" }],
                instagramAccounts: [{ id: "556", name: "@konto_b" }]
              }
            : {
                pages: [
                  { id: "123", name: "HERB Facebook" },
                  { id: "124", name: "Weitere Facebook-Seite" }
                ],
                instagramAccounts: [
                  { id: "456", name: "@herb" },
                  { id: "457", name: "@herb_design" },
                  { id: "17841402245652920", name: "@kohl_test" }
                ]
              };
        if (partialIdentities) result.warnings = ["connectedInstagramUnavailable"];
        const gate = identityGate;
        if (gate?.accountId === requestedAccount) {
          gate.started();
          await gate.promise;
        }
      } else if (url.pathname.endsWith("/launch/copy")) {
        if (failCopy) return route.fulfill({ status: 503, json: { error: "Test-Text-Ausfall" } });
        const templateId = url.searchParams.get("templateId");
        result = {
          sources: variantFixture
            ? [
                {
                  id: `${templateId}-full`,
                  name: "Anzeige mit allen Varianten",
                  status: "ACTIVE",
                  copy: variantCopy,
                  truncated: false
                },
                {
                  id: `${templateId}-single`,
                  name: "Anzeige mit einem Text",
                  status: "PAUSED",
                  copy: { ...copy, description: "" },
                  truncated: false
                }
              ]
            : [{ id: `${templateId}-copy`, name: "Quellanzeige", status: "ACTIVE", copy, truncated: false }]
        };
        const gate = copyGate;
        if (gate?.templateId === templateId) {
          gate.started();
          await gate.promise;
        }
      } else if (url.pathname.endsWith("/launch/media")) {
        mediaRequests++;
        if (failMedia) return route.fulfill({ status: 503, json: { error: "Test-Drive-Ausfall" } });
        await slowMedia;
        result = {
          files,
          groups: visualFixture ? initialGroups.map((group) => ({ ...group, matchMethod: "visual" })) : initialGroups,
          ignoredFiles: ["Briefing.pdf"]
        };
        if (verticalVideos) result = {
          files: [1, 2].map((n) => ({ ...files[1], kind: "video", mimeType: "video/mp4", id: `clip-${n}`, name: `Clip ${n}.mp4` })),
          groups: [1, 2].map((n) => ({ id: `clip-${n}`, name: `Clip ${n}`, feedFileId: null, storyFileId: `clip-${n}` })),
          ignoredFiles: []
        };
      } else if (url.pathname.endsWith("/launch/options")) {
        if (failOptions) return route.fulfill({ status: 503, json: { error: "Test-Meta-Ausfall" } });
        await slowOptions;
        const requestedAccount = url.searchParams.get("accountId");
        const data = fixture(requestedAccount);
        if (verticalVideos) for (const item of data.templates)
          item.raw.targeting.facebook_positions = ["story", "facebook_reels"];
        if (liveLanguageIds) data.templates[0].raw.targeting.locales = liveLanguageIds;
        if (pauseCampaignOnRefresh) data.campaigns[0].status = "PAUSED";
        if (requestedAccount === "account-b" && delayAccountB) {
          accountBStarted();
          await slowAccountB;
          data.campaigns.push({ ...data.campaigns[0], id: "only-b", name: "Account B only" });
        }
        result = { campaigns: data.campaigns, templates: data.templates };
      } else if (url.pathname.endsWith("/launch") && request.method() === "GET") {
        accountId = url.searchParams.get("accountId") || "account-a";
        result = fixture(accountId, accountId === "account-a" ? saved : [], job ? [job] : [], favorites[accountId]);
        delete result.files;
        delete result.groups;
        delete result.ignoredFiles;
      } else if (url.pathname.endsWith("/launch")) {
        submitted = request.postDataJSON();
        creationRequests++;
        job = {
          queueEnabled: true,
          controlStatus: "run",
          activate: Boolean(submitted.activate),
          id: "job-1",
          accountId,
          metaAccountId: "act_111",
          folderId: "folder",
          campaignId: submitted.campaignId,
          name: submitted.name,
          status: "pending",
          state: { media: {}, ads: {}, step: "adset" },
          error: null,
          adCount: submitted.groups.reduce((count, group) => count + (
            group.feedFileId && group.storyFileId
              ? Math.max(1, new Set((submitted.copy.descriptions ?? [submitted.copy.description]).map((text) => text.trim()).filter(Boolean)).size)
              : 1
          ), 0),
          fileCount: 2,
          updatedAt: new Date().toISOString()
        };
        result = { job };
      } else {
        if (request.method() === "POST") {
          const action = request.postDataJSON().action;
          job.controlStatus = action === "resume" ? "run" : action;
          job.status = action === "resume" ? "pending" : "paused";
          job.error = null;
        } else if (holdJobUpdates || ["failed", "paused", "cancelled", "review", "completed"].includes(job.status)) {
          // Read-only polling cannot implicitly resume a job.
        } else if (failOnce) {
          failOnce = false;
          job.status = "failed";
          job.error = "Test-Unterbrechung";
        } else {
          steps++;
          job.status = steps >= 2 ? "completed" : "running";
          job.error = null;
          job.state = {
            activated: steps >= 2 && job.activate,
            adsetId: "100",
            media: { feed: { imageHash: "hash1" }, story: { imageHash: "hash2" } },
            ads: steps >= 2 ? { "ad-1": { creativeId: "200", adId: "300" } } : {},
            step: steps >= 2 ? "done" : "creative"
          };
        }
        result = { job };
      }
      if (regionalFixture && result.templates) {
        result.templates[0].raw.daily_budget = "1500";
        result.templates[0].raw.targeting.locales = [5, "9999"];
        result.templates[0].raw.targeting.geo_locations = {
          cities: [{ key: "1182606", name: "Lana", country: "IT", radius: 30, distance_unit: "kilometer" }],
          location_types: ["frequently_in", "home", "recent"]
        };
      }
      await route.fulfill({ json: result });
    });
    const url = `${origin}/clients/test-client/batches/create?folderId=folder`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.getByRole("heading", { name: "Batch auf Meta erstellen" }).waitFor();
    await page.locator("#launch-account").waitFor();
    await page.locator('#launch-pageId option[value="123"]:not([disabled])').waitFor({ state: "attached" });
    assert.equal(await page.locator("#launch-pageId").evaluate((element) => element.tagName), "SELECT");
    assert.equal(await page.locator("#launch-instagramId").evaluate((element) => element.tagName), "SELECT");
    assert.equal(
      await page.locator("#launch-pageId").inputValue(),
      "123",
      "Identity is preloaded before campaign selection"
    );
    assert.equal(await page.locator("#launch-instagramId").inputValue(), "456");
    assert(
      await page.locator("#launch-campaign").isEnabled(),
      "Account settings usable while sources are still pending"
    );
    assert(await page.getByRole("status").filter({ hasText: "Kampagnen und Adsets werden" }).isVisible());
    assert(await page.getByRole("status").filter({ hasText: "Drive-Medien werden" }).isVisible());
    await page.locator("#launch-campaign").selectOption("789");
    await page.locator("#launch-budget").fill("71");
    await page.locator("#launch-text").fill("Text edited while sources load");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(output, "progressive-loading.png"), fullPage: true });
    const pausedButton = page.getByRole("button", { name: "Mit pausiertem Adset erstellen", exact: true });
    assert(await pausedButton.isDisabled());
    releaseMedia();
    await page.getByRole("heading", { name: "Anzeigen (1)", exact: true }).waitFor();
    assert(await pausedButton.isEnabled(), "Saved Meta options can be queued while the live refresh is pending");
    releaseOptions();
    await page.getByRole("status").filter({ hasText: "Kampagnen und Adsets werden" }).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Deutsch", exact: true }).waitFor();
    assert.equal(
      await page.getByText("Alle Sprachen", { exact: true }).count(),
      0,
      "Late Meta data must update untouched inherited languages"
    );
    liveLanguageIds = null;
    assert.equal(await page.locator("#launch-text").inputValue(), "Text edited while sources load");
    assert.equal(await page.locator("#launch-budget").inputValue(), "71");
    assert.equal(await page.locator("#launch-campaign").inputValue(), "789");
    assert(await pausedButton.isEnabled());
    assert.equal(catalogRequests, 0, "Disabled product extensions do not slow initial loading");
    assert(!(await page.locator("#launch-ai-disclosure").isChecked()), "AI media disclosure is opt-in");
    const originals = page.locator("#launch-original-media");
    assert(await originals.isChecked(), "Original Drive media is the default");
    assert(await page.locator("#launch-catalog-enabled").isDisabled());
    await originals.uncheck();
    catalogWarnings = ["ownedCatalogsUnavailable", "sharedCatalogsUnavailable"];
    await page.locator("#launch-catalog-enabled").check();
    assert(await pausedButton.isDisabled(), "Catalog opt-in requires both selections");
    await page.locator('#launch-catalog-id option[value="100"]').waitFor({ state: "attached" });
    assert.match(await page.locator('#launch-catalog-id option[value="100"]').textContent(), /i60npq-xu/);
    await page.getByText("Eigene Kataloge des Konto-Unternehmens konnten nicht geladen werden. Andere verfügbare Kataloge bleiben auswählbar.", { exact: true }).waitFor();
    await page.locator("#launch-catalog-id").selectOption("100");
    await page.locator('#launch-product-set-id option[value="101"]').waitFor({ state: "attached" });
    assert(await page.locator('#launch-product-set-id option[value="103"]').isDisabled());
    await page.locator("#launch-product-set-id").selectOption("101");
    await page.waitForFunction(() => !document.querySelector('#launch-blockers'));
    assert(await pausedButton.isEnabled());
    await page.locator("#launch-product-set-id").selectOption("102");
    await page.waitForFunction(() => !document.querySelector('#launch-blockers'));
    assert(await pausedButton.isEnabled(), "Changing a valid set remains ready");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((mode) => document.documentElement.classList.toggle("dark", mode === "dark"), theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.locator("#launch-catalog").scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(output, `catalog-${theme}-${width}.png`) });
        await checkTextContrast(page, "#launch-catalog");
        await page.locator("#launch-ai-media").scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(output, `ai-disclosure-${theme}-${width}.png`) });
        await checkTextContrast(page, "#launch-ai-media");
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Catalog controls fit viewport");
      }
    }
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), process.env.SMOKE_THEME === "dark");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator("#launch-catalog-id").selectOption("200");
    assert.equal(await page.locator("#launch-product-set-id").inputValue(), "");
    assert(await pausedButton.isDisabled(), "Changing catalog clears the old product set");
    failCatalogs = true;
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Katalogauswahl aktualisieren", exact: true }).click();
    await page.getByText("Test-Katalogzugriff fehlt", { exact: true }).waitFor();
    assert(await pausedButton.isDisabled());
    await page.locator("#launch-catalog-enabled").uncheck();
    assert(await originals.isEnabled());
    assert(await pausedButton.isEnabled(), "Turning off catalog products unblocks an ordinary ad");
    failCatalogs = false;
    catalogWarnings = [];
    const aiTrigger = page.getByRole("button", { name: "Texte mit KI generieren", exact: true });
    const originalText = await page.locator("#launch-text").inputValue();
    const originalHeadline = await page.locator("#launch-headline").inputValue();
    const originalDescription = await page.locator("#launch-description").inputValue();
    const originalLanding = await page.locator("#launch-landingUrl").inputValue();
    await aiTrigger.click();
    const aiDialog = page.getByRole("dialog", { name: "KI-Anzeigentexte", exact: true });
    const aiGenerate = aiDialog.getByRole("button", { name: "Generieren", exact: true });
    assert(await aiGenerate.isDisabled());
    await page.locator("#ai-copy-briefing").fill("Geschenkpakete mit Apfelsaft aus Suedtirol. Freundlicher Ton, ohne Rabatt.");
    await page.locator("#ai-copy-language").selectOption("it");
    failAiCopy = true;
    await aiGenerate.click();
    await aiDialog.getByRole("alert").waitFor();
    assert.equal(await page.locator("#launch-text").inputValue(), originalText);
    failAiCopy = false;
    await aiGenerate.click();
    await page.locator("#ai-copy-primaryTexts-4").waitFor();
    assert.equal(aiCopyRequests.at(-1).language, "it");
    assert.equal(aiCopyRequests.at(-1).accountId, "account-a");
    assert.equal(await page.locator("#launch-headline").inputValue(), originalHeadline, "Preview never overwrites live form fields");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((mode) => document.documentElement.classList.toggle("dark", mode === "dark"), theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.mouse.move(0, 0);
        await page.waitForTimeout(250);
        await page.screenshot({ path: path.join(output, `ai-copy-${theme}-${width}.png`), animations: "disabled" });
        await checkTextContrast(page, "#batch-copy-generator");
        const fits = await aiDialog.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1;
        });
        assert(fits, `AI copy dialog fits ${theme} ${width}`);
      }
    }
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), process.env.SMOKE_THEME === "dark");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await aiDialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
    assert.equal(await page.locator("#launch-text").inputValue(), originalText, "Cancel preserves existing copy");
    await aiTrigger.click();
    await page.locator("#ai-copy-primaryTexts-0").fill("Von Hand angepasster KI-Text.");
    await page.locator("#ai-copy-headlines-0").fill("");
    const applyAiCopy = aiDialog.getByRole("button", { name: "Texte und Headlines ersetzen", exact: true });
    assert(await applyAiCopy.isDisabled(), "Incomplete drafts cannot overwrite existing texts");
    await page.locator("#ai-copy-headlines-0").fill("Von Hand angepasste Headline");
    await applyAiCopy.click();
    assert(!(await page.locator("#launch-ai-disclosure").isChecked()), "AI copy does not declare AI-generated media");
    assert.equal(await page.locator("#launch-text").inputValue(), "Von Hand angepasster KI-Text.");
    assert.equal(await page.locator("#launch-headline").inputValue(), "Von Hand angepasste Headline");
    for (let i = 1; i < 5; i++) {
      assert.equal(await page.locator(`#launch-text-${i + 1}`).inputValue(), aiCopy.primaryTexts[i]);
      assert.equal(await page.locator(`#launch-headline-${i + 1}`).inputValue(), aiCopy.headlines[i]);
    }
    assert.equal(await page.locator("#launch-description").inputValue(), originalDescription);
    assert.equal(await page.locator("#launch-landingUrl").inputValue(), originalLanding);
    console.log("PASS AI draft preview, edits, apply and preserved launch settings");
    let releaseAi, aiStarted;
    const aiStartedPromise = new Promise((resolve) => { aiStarted = resolve; });
    aiCopyGate = { started: aiStarted, promise: new Promise((resolve) => { releaseAi = resolve; }) };
    await aiTrigger.click();
    await page.locator("#ai-copy-briefing").fill("Ein anderes Kampagnenbriefing fuer den Abbruchtest.");
    await aiGenerate.click();
    await Promise.race([aiStartedPromise, new Promise((_, reject) => {
      setTimeout(() => reject(new Error("AI cancellation request did not start")), 10_000).unref();
    })]);
    assert(await aiGenerate.isDisabled());
    await aiDialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
    releaseAi();
    aiCopyGate = null;
    await page.waitForLoadState("networkidle");
    await aiTrigger.click();
    assert.equal(await page.locator("#ai-copy-primaryTexts-0").count(), 0, "Cancelled generation cannot restore a stale draft");
    await aiDialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
    assert.equal(await page.locator("#launch-text").inputValue(), "Von Hand angepasster KI-Text.");
    console.log("PASS AI cancellation discards late results");
    // Keep the remaining launch scenarios independent of generated fixture copy.
    for (let i = 0; i < 5; i++) {
      await page.locator(`#launch-text${i ? `-${i + 1}` : ""}`).fill(i ? "" : originalText);
      await page.locator(`#launch-headline${i ? `-${i + 1}` : ""}`).fill(i ? "" : originalHeadline);
    }
    await page.locator("#launch-campaign").selectOption("");
    await page.locator("#launch-text").fill(copy.primaryText);
    const expectedName = "Batch 01 - Herbstkampagne";
    assert.equal(await page.locator("#launch-name").inputValue(), expectedName);
    assert(await page.locator("#launch-name").evaluate((input) => input.readOnly));
    assert.deepEqual(
      await page.locator("#launch-campaign option").evaluateAll((options) => options.map((option) => option.value)),
      ["", "789", "790", "792"]
    );
    await page.locator("#launch-campaign").selectOption("789");
    assert.match(await page.locator("#launch-template").innerText(), /Website Purchases.*Sales - Deutschland/);
    assert.equal(await page.locator("#launch-budget").inputValue(), "71");
    const search = page.getByRole("combobox", { name: "Adset oder Kampagne suchen", exact: true });
    assert.equal(await search.count(), 0, "Search belongs inside the dropdown");
    await page.locator("#launch-template").click();
    await search.waitFor();
    assert(await search.evaluate((input) => input === document.activeElement));
    await search.fill("not-a-template");
    await page.getByRole("status").filter({ hasText: "Keine Ergebnisse." }).waitFor();
    assert.equal(await page.getByRole("listbox").getByRole("option").count(), 0);
    await search.fill("website");
    assert.equal(await page.getByRole("listbox").getByRole("option").count(), 3);
    await search.fill("Paused campaign");
    assert.equal(
      await page.getByRole("listbox").getByRole("option").count(),
      1,
      "Paused campaign source templates remain searchable"
    );
    await search.press("Enter");
    assert.match(await page.locator("#launch-template").innerText(), /Paused campaign/);
    assert.equal(await page.locator("#launch-campaign").inputValue(), "789");
    await page.locator("#launch-template").click();
    assert.equal(await search.inputValue(), "", "Opening resets the previous search");
    await search.fill("9789");
    await page.getByRole("listbox").getByRole("option").click();
    await page.getByRole("button", { name: "Adset favorisieren", exact: true }).click();
    await page.getByRole("button", { name: "Adset aus Favoriten entfernen", exact: true }).waitFor();
    await page.reload({ waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    assert.equal(
      await page
        .getByRole("button", { name: "Adset aus Favoriten entfernen", exact: true })
        .getAttribute("aria-pressed"),
      "true"
    );
    await page.locator("#launch-budget").fill("60");
    assert.equal(await page.locator("#launch-text").inputValue(), copy.primaryText);
    await page.locator("#language-search").fill("Deu");
    await page.getByRole("button", { name: "Deutsch", exact: true }).click();
    await page.locator("#preset-name").fill("DACH Standard");
    const placementMode = (mode) => page.locator(`input[name="placement-mode"][value="${mode}"]`);
    assert(await placementMode("advantage").isChecked(), "Advantage+ is the default even after choosing a template");
    await placementMode("reference").check();
    await placementMode("manual").check();
    await page.locator('input[value="threads.threads_stream"]').check();
    await page.locator('input[value="instagram.stream"]').uncheck();
    assert(await page.locator('#launch-blockers a[href="#launch-placements"]').isVisible());
    assert(await page.getByRole("button", { name: "Vorlage speichern", exact: true }).isDisabled());
    await page.locator('input[value="instagram.stream"]').check();
    await page.getByRole("button", { name: "Vorlage speichern", exact: true }).click();
    await page.locator('#launch-preset option[value="preset-1"]').waitFor({ state: "attached" });
    const mediaBeforeSwitch = mediaRequests;
    await originals.uncheck();
    await page.locator("#launch-catalog-enabled").check();
    await page.locator("#launch-ai-disclosure").check();
    delayAccountB = true;
    await page.locator("#launch-account").selectOption("account-b");
    await page.waitForFunction(
      () =>
        document.querySelector("#launch-account")?.value === "account-b" &&
        document.querySelectorAll("#launch-preset option").length === 1
    );
    assert(!(await page.locator("#launch-catalog-enabled").isChecked()), "Account switch resets catalog opt-in");
    assert(await originals.isChecked(), "Account switch restores original media policy");
    assert(await placementMode("advantage").isChecked(), "Manual choices must not leak across accounts");
    assert(!(await page.locator("#launch-ai-disclosure").isChecked()), "Account switch resets AI media disclosure");
    await page.locator("#launch-template").click();
    assert.equal(await page.getByRole("group", { name: "Favorisierte Adsets", exact: true }).count(), 0);
    await search.press("Escape");
    await page.waitForFunction(() => document.activeElement?.id === "launch-template");
    await Promise.race([accountBRequested, new Promise((_, reject) => {
      setTimeout(() => reject(new Error("Account B request did not start")), 10_000).unref();
    })]);
    await page.locator("#launch-account").selectOption("account-a");
    await page.locator('#launch-preset option[value="preset-1"]').waitFor({ state: "attached" });
    releaseAccountB();
    await page.waitForLoadState("networkidle");
    assert.equal(
      await page.locator('#launch-campaign option[value="only-b"]').count(),
      0,
      "Discard late responses from the previous account"
    );
    assert.equal(mediaRequests, mediaBeforeSwitch, "Account switching must not reload Drive or redo matching");
    await page.locator("#launch-preset").selectOption("preset-1");
    assert.equal(await page.locator("#launch-budget").inputValue(), "60");
    assert(await placementMode("manual").isChecked(), "Presets restore manual placements");
    assert(await page.locator('input[value="threads.threads_stream"]').isChecked());
    await placementMode("advantage").check();
    console.log("PASS Advantage+ default, manual placement checks, account reset and saved selection");
    await page.locator("#launch-campaign").selectOption("790");
    assert.equal(await page.locator("#launch-budget").count(), 0, "CBO has no adset budget input");
    const campaignBudget = page.locator("#launch-campaign-budget");
    assert.match(await campaignBudget.innerText(), /Kampagnen-Tagesbudget.*100,00/s);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await campaignBudget.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: path.join(output, `campaign-budget-${width}.png`) });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator("#launch-campaign").selectOption("792");
    assert.equal(await page.locator("#launch-budget").count(), 0, "Lifetime CBO has no adset budget input");
    assert.match(await campaignBudget.innerText(), /Kampagnen-Laufzeitbudget.*1\.000,00/s);
    await page.locator("#launch-campaign").selectOption("789");
    assert.equal(await campaignBudget.count(), 0);
    assert.equal(await page.locator("#launch-budget").inputValue(), "60", "Switching back to ABO preserves the budget");
    await page.locator("#launch-template").click();
    assert.equal(
      await page.getByRole("group", { name: "Favorisierte Adsets", exact: true }).getByRole("option").count(),
      1
    );
    await search.fill("CBO");
    await search.press("Enter");
    assert.equal(
      await page.locator("#launch-campaign").inputValue(),
      "789",
      "Source template must not change destination campaign"
    );
    assert.equal(await page.locator("#launch-budget").inputValue(), "45.00");
    assert.equal(await page.locator("#launch-preset").inputValue(), "");
    await page.locator("#launch-template").click();
    await search.fill("Website");
    await search.press("ArrowDown");
    await search.press("ArrowUp");
    await search.press("Enter");
    assert.match(
      await page.locator("#launch-template").innerText(),
      /Sales - Deutschland/,
      "Keyboard selection follows favorites-first order"
    );
    await page.locator("#launch-preset").selectOption("preset-1");
    await page.getByRole("button", { name: "Formatpaar trennen", exact: true }).click();
    await page.getByRole("heading", { name: "Anzeigen (2)", exact: true }).waitFor();
    await page.locator('select[id$="-storyFileId"]').first().selectOption("story");
    await page.getByRole("heading", { name: "Anzeigen (1)", exact: true }).waitFor();
    await page.getByRole("button", { name: "Zuordnung zurücksetzen", exact: true }).click();
    await page.getByRole("heading", { name: "Anzeigen (1)", exact: true }).waitFor();
    await page.getByText("Eigener Primaertext (optional)", { exact: true }).click();
    await page
      .getByRole("textbox", { name: `Primärer Text: ${initialGroups[0].name}`, exact: true })
      .fill("Individueller Text nur fuer dieses Motiv.");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(output, "desktop.png"), fullPage: true });
    if (process.env.SMOKE_THEME === "dark") {
      assert.equal(await page.locator("html").getAttribute("class"), "dark");
      await checkTextContrast(page);
    }
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(100);
      const measurements = await page.evaluate(() => ({
        width: innerWidth,
        content: document.documentElement.scrollWidth,
        missingImages: [...document.querySelectorAll('img[alt="v1_1/1"], img[alt="v1_9/16"]')].filter(
          (image) => !image.complete || !image.naturalWidth
        ).length
      }));
      if (measurements.content > measurements.width + 1) {
        console.log(
          await page.evaluate(() =>
            [...document.querySelectorAll("body *")]
              .map((element) => ({
                tag: element.tagName,
                text: element.textContent?.slice(0, 70),
                className: element.className,
                right: element.getBoundingClientRect().right
              }))
              .filter((item) => item.right > innerWidth + 1)
              .slice(0, 15)
          )
        );
        await page.screenshot({ path: path.join(output, `overflow-${width}.png`), fullPage: true });
      }
      assert(
        measurements.content <= measurements.width + 1,
        `Horizontal overflow at ${width}: ${measurements.content}`
      );
      assert.equal(measurements.missingImages, 0, "Media previews render");
      if (width === 390) await page.screenshot({ path: path.join(output, "mobile.png"), fullPage: true });
      await page.locator("#launch-template").click();
      const popup = page.getByRole("dialog", { name: "Referenz-Adset", exact: true });
      await popup.waitFor();
      await page.waitForTimeout(150);
      const popupBounds = await popup.evaluate((element) => ({
        left: element.getBoundingClientRect().left,
        right: element.getBoundingClientRect().right,
        width: innerWidth,
        content: element.scrollWidth,
        container: element.clientWidth
      }));
      assert(
        popupBounds.left >= 0 &&
          popupBounds.right <= popupBounds.width &&
          popupBounds.content <= popupBounds.container + 1,
        `Dropdown overflow at ${width}: ${JSON.stringify(popupBounds)}`
      );
      await page.screenshot({ path: path.join(output, `dropdown-${width}.png`) });
      await search.press("Escape");
    }
    await page.getByText("1 pausiertes Adset · 1 aktive Anzeigen · 2 Mediendateien", { exact: true }).waitFor();
    await originals.uncheck();
    await page.locator("#launch-catalog-enabled").check();
    assert(await originals.isDisabled(), "Catalog and original-only modes are mutually exclusive");
    await page.locator('#launch-catalog-id option[value="100"]').waitFor({ state: "attached" });
    await page.locator("#launch-catalog-id").selectOption("100");
    await page.locator('#launch-product-set-id option[value="101"]').waitFor({ state: "attached" });
    await page.locator("#launch-product-set-id").selectOption("101");
    await page.getByRole("button", { name: "Mit pausiertem Adset erstellen", exact: true }).click();
    await page.getByText("Test-Unterbrechung", { exact: true }).waitFor();
    assert.equal(submitted.settings.placements.mode, "manual");
    assert(submitted.settings.placements.positions.includes("threads.threads_stream"));
    assert.equal(submitted.groups.length, 1);
    assert.deepEqual(submitted.productExtension, { catalogId: "100", productSetId: "101" });
    assert.equal(submitted.originalMediaOnly, false);
    assert.equal(submitted.aiDisclosure, false);
    assert.equal(submitted.name, expectedName);
    assert.equal(submitted.groups[0].storyFileId, "story");
    assert.equal(submitted.groups[0].primaryText, "Individueller Text nur fuer dieses Motiv.");
    assert(!("spend" in submitted.copy), "Suggestion statistics must not leak into text payload");
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Upload fortsetzen", exact: true }).click();
    await page.getByText("Adset pausiert erstellt", { exact: true }).waitFor();
    assert.equal(
      await page.getByRole("link", { name: "In Meta öffnen", exact: true }).getAttribute("href"),
      "https://adsmanager.facebook.com/adsmanager/manage/adsets?act=111&selected_adset_ids=100"
    );
    await page.screenshot({ path: path.join(output, "completed.png"), fullPage: true });
    assert.equal(submitted.activate, false, "Default remains paused");
    job = null;
    steps = 0;
    visualFixture = true;
    await page.goto(url, { waitUntil: "networkidle" });
    assert.equal(await page.locator('#launch-campaign option[value="791"]').count(), 0);
    assert(await page.getByRole("radio", { name: "Direkt aktivieren", exact: true }).isDisabled());
    await page.locator("#launch-campaign").selectOption("789");
    await page.waitForLoadState("networkidle");
    await page.locator("#launch-budget").fill("");
    await page.locator("#launch-campaign").selectOption("790");
    await page.getByRole("radio", { name: "Direkt aktivieren", exact: true }).check();
    await page.waitForLoadState("networkidle");
    assert(await page.getByRole("button", { name: "Erstellen und aktivieren", exact: true }).isDisabled());
    const blockers = page.locator("#launch-blockers");
    const matchingReason = blockers.getByRole("link", { name: /Visuell erkannte Formatpaare/ });
    assert(await matchingReason.isVisible(), "The batch's hidden matching gate is explained next to submit");
    assert.equal(await blockers.getByRole("link").count(), 1, "A complete batch only needs the visual review");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.screenshot({ path: path.join(output, `launch-blockers-${width}.png`) });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await matchingReason.click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "launch-matching-review");
    assert(
      await page.getByRole("button", { name: "Erstellen und aktivieren", exact: true }).isDisabled(),
      "Jumping to review never confirms it"
    );
    await page.getByRole("checkbox", { name: "Formatpaare geprüft", exact: true }).check();
    await blockers.waitFor({ state: "hidden" });
    await page.locator("#launch-pageId").selectOption("");
    const pageReason = blockers.getByRole("link", { name: /Facebook-Seite/ });
    await pageReason.click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), "launch-pageId");
    await page.locator("#launch-pageId").selectOption(copy.pageId);
    await page.locator("#launch-landingUrl").fill("example.com");
    assert(await blockers.getByRole("link", { name: /vollständige Ziel-URL/ }).isVisible());
    await page.locator("#launch-landingUrl").fill(copy.landingUrl);
    await blockers.waitFor({ state: "hidden" });
    assert.equal(creationRequests, 1, "Readiness checks and field links never create ads");
    await page.getByRole("button", { name: "Erstellen und aktivieren", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(creationRequests, 1, "Opening confirmation must not create anything");
    assert(await dialog.getByText("Kampagnen-Tagesbudget (gesamt)", { exact: true }).isVisible());
    assert.match(await dialog.innerText(), /100,00/);
    await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
    assert.equal(creationRequests, 1, "Cancelling must not create anything");
    await page.getByRole("button", { name: "Erstellen und aktivieren", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(output, "activation-confirmation-mobile.png") });
    const bounds = await dialog.evaluate((element) => ({
      left: element.getBoundingClientRect().left,
      right: element.getBoundingClientRect().right,
      width: innerWidth
    }));
    assert(bounds.left >= 0 && bounds.right <= bounds.width, `Dialog overflow: ${JSON.stringify(bounds)}`);
    await dialog.getByRole("button", { name: "Bestätigen und aktivieren", exact: true }).click();
    await page.getByText("Aktiviert", { exact: true }).first().waitFor();
    assert.equal(submitted.activate, true);
    assert.equal(submitted.settings.dailyBudget, "", "CBO creation does not require an adset budget");
    assert.equal(submitted.settings.placements.mode, "advantage");
    assert.equal(submitted.originalMediaOnly, true);
    assert.deepEqual(submitted.activationBudget, { dailyBudget: 10000, lifetimeBudget: 0 });
    assert.equal(creationRequests, 2);
    job = null;
    visualFixture = false;
    failMedia = true;
    failOptions = true;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    await page.locator("#launch-text").fill("Preserve this text through retries");
    assert(await pausedButton.isDisabled());
    const failedMeta = page.getByRole("alert").filter({ hasText: "Test-Meta-Ausfall" });
    const failedMedia = page.getByRole("alert").filter({ hasText: "Test-Drive-Ausfall" });
    assert(await failedMeta.isVisible());
    assert(await failedMedia.isVisible());
    const failedMediaCount = mediaRequests;
    failOptions = false;
    await failedMeta.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await failedMeta.waitFor({ state: "hidden" });
    await page.waitForLoadState("networkidle");
    assert.equal(mediaRequests, failedMediaCount, "Retry Meta independently from Drive");
    assert(await pausedButton.isDisabled(), "Cannot create without matched media after a retry");
    failMedia = false;
    await failedMedia.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await page.getByRole("heading", { name: "Anzeigen (1)", exact: true }).waitFor();
    assert.equal(await page.locator("#launch-text").inputValue(), "Preserve this text through retries");
    assert.equal(await page.locator("#launch-campaign").inputValue(), "789");
    assert(await pausedButton.isEnabled());
    assert.equal(creationRequests, 2, "Loading and retrying must never create Meta objects");
    failOptions = true;
    pauseCampaignOnRefresh = true;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    failOptions = false;
    await failedMeta.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "Die ausgewählte Kampagne ist nicht mehr aktiv" }).waitFor();
    assert.equal(await page.locator('#launch-campaign option[value="789"]').count(), 0);
    assert(await pausedButton.isDisabled(), "A campaign paused since the last sync cannot be submitted");
    assert.equal(creationRequests, 2);
    pauseCampaignOnRefresh = false;
    regionalFixture = true;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    const italy = page.getByRole("checkbox", { name: "Italien", exact: true });
    const austria = page.getByRole("checkbox", { name: "Österreich", exact: true });
    const inheritedLocation = page.getByText("Standorte aus Referenz-Adset: Lana (30 km)", { exact: true });
    assert(await italy.isChecked(), "City-only targeting automatically selects its country");
    assert.equal(await page.locator("#launch-budget").inputValue(), "15.00");
    await inheritedLocation.waitFor();
    await page.getByRole("button", { name: "Deutsch", exact: true }).waitFor();
    await page.getByRole("button", { name: "Testsprache", exact: true }).waitFor();
    assert.equal(await page.getByText("Alle Sprachen", { exact: true }).count(), 0);
    await page.getByRole("button", { name: "Testsprache", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "Testsprache", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Adset-Einstellungen übernehmen", exact: true }).click();
    await page.getByRole("button", { name: "Testsprache", exact: true }).waitFor();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await inheritedLocation.scrollIntoViewIfNeeded();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: path.join(output, `inherited-location-${width}.png`) });
    }
    await austria.check();
    assert.equal(
      await inheritedLocation.count(),
      0,
      "Changed country selection does not claim inherited city targeting"
    );
    await page.getByRole("button", { name: "Adset-Einstellungen übernehmen", exact: true }).click();
    assert(await italy.isChecked());
    assert(!(await austria.isChecked()));
    await inheritedLocation.waitFor();
    await page.locator("#launch-template").click();
    await search.fill("9790");
    await search.press("Enter");
    assert(await austria.isChecked());
    assert(!(await italy.isChecked()));
    assert(
      await page.getByText("Alle Sprachen", { exact: true }).isVisible(),
      "Unrestricted source clears inherited language restrictions"
    );
    await page.locator("#launch-template").click();
    await search.fill("9789");
    await search.press("Enter");
    assert(await italy.isChecked());
    await page
      .getByRole("status")
      .filter({ hasText: "Anzeigentexte aus dem Referenz-Adset" })
      .waitFor({ state: "hidden" });
    assert(await pausedButton.isEnabled());
    await pausedButton.click();
    await page.getByText("Adset pausiert erstellt", { exact: true }).waitFor();
    assert.deepEqual(submitted.settings.countries, ["IT"]);
    assert.equal(submitted.settings.dailyBudget, "15.00");
    assert.deepEqual(submitted.settings.locales, [
      { id: 5, name: "Deutsch" },
      { id: 9999, name: "Testsprache" }
    ]);
    assert.equal(creationRequests, 3);
    job = null;
    regionalFixture = false;
    liveLanguageIds = [9999];
    failOptions = true;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    await page.locator("#language-search").fill("Deu");
    await page.getByRole("button", { name: "Deutsch", exact: true }).click();
    failOptions = false;
    await failedMeta.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await page.waitForLoadState("networkidle");
    assert(await page.getByRole("button", { name: "Deutsch", exact: true }).isVisible());
    assert.equal(
      await page.getByRole("button", { name: "Testsprache", exact: true }).count(),
      0,
      "Live refresh must preserve manual language selection"
    );
    await page.getByRole("button", { name: "Adset-Einstellungen übernehmen", exact: true }).click();
    await page.getByRole("button", { name: "Testsprache", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Deutsch", exact: true }).count(), 0);
    regionalFixture = true;
    liveLanguageIds = null;
    failLocaleNames = true;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    const nameError = page.getByText("Sprachnamen nicht verfügbar. Die Sprachwahl bleibt erhalten.", { exact: true });
    await nameError.waitFor();
    assert(await page.getByRole("button", { name: "Meta-Sprache 5", exact: true }).isVisible());
    assert(await page.getByRole("button", { name: "Meta-Sprache 9999", exact: true }).isVisible());
    assert.equal(await page.getByText("Alle Sprachen", { exact: true }).count(), 0);
    assert(await pausedButton.isEnabled(), "Language name errors must not discard selected IDs or block creation");
    failLocaleNames = false;
    await page.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await page.getByRole("button", { name: "Deutsch", exact: true }).waitFor();
    await page.getByRole("button", { name: "Testsprache", exact: true }).waitFor();
    await nameError.waitFor({ state: "hidden" });
    assert.equal(creationRequests, 3);
    variantFixture = true;
    regionalFixture = false;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    const sourcePicker = page.locator("#launch-copy-source");
    await sourcePicker.waitFor();
    const variantField = (base, i) => page.locator(`#launch-${base}${i ? `-${i + 1}` : ""}`);
    for (const [base, key] of [
      ["text", "primaryTexts"],
      ["headline", "headlines"],
      ["description", "descriptions"]
    ]) {
      for (let i = 0; i < 5; i++) assert.equal(await variantField(base, i).inputValue(), variantCopy[key][i]);
    }
    await page.getByRole("heading", { name: "Anzeigen (5)", exact: true }).waitFor();
    await page.getByText("5 Beschreibungsvarianten", { exact: true }).waitFor();
    await page.getByText("1 pausiertes Adset · 5 aktive Anzeigen · 2 Mediendateien", { exact: true }).waitFor();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole("heading", { name: "Anzeigentexte und Ziel", exact: true }).evaluate((element) => {
        window.scrollTo(0, element.getBoundingClientRect().top + scrollY - 80);
      });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: path.join(output, `copy-variants-${width}.png`) });
      await page.getByRole("heading", { name: "Anzeigen (5)", exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(output, `description-variants-${width}.png`) });
    }
    await sourcePicker.selectOption("9789-single");
    assert.equal(await page.locator("#launch-text").inputValue(), copy.primaryText);
    for (let i = 1; i < 5; i++) {
      assert.equal(await variantField("text", i).inputValue(), "");
      assert.equal(await variantField("headline", i).inputValue(), "");
    }
    for (let i = 0; i < 5; i++) assert.equal(await variantField("description", i).inputValue(), "");
    await page.getByRole("heading", { name: "Anzeigen (1)", exact: true }).waitFor();
    await sourcePicker.selectOption("9789-full");
    await page.locator("#launch-text-5").fill("Manuell bearbeiteter Text 5");
    await page.locator("#launch-headline-5").fill("Manuelle Headline 5");
    await page.locator("#launch-description-5").fill("Manuelle Beschreibung 5");
    assert.equal(await sourcePicker.inputValue(), "");
    await page.getByRole("radio", { name: "Direkt aktivieren", exact: true }).check();
    await page.getByRole("button", { name: "Erstellen und aktivieren", exact: true }).click();
    await page.getByRole("dialog").getByText(
      "1 Adset · 5 Anzeigen · 2 Mediendateien · nach Erstellung aktivieren", { exact: true }
    ).waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "Abbrechen", exact: true }).click();
    assert.equal(creationRequests, 3, "Reviewing the expanded ad count cannot create or activate ads");
    await page.getByRole("radio", { name: "Mit pausiertem Adset erstellen", exact: true }).check();
    await pausedButton.click();
    await page.getByText("Adset pausiert erstellt", { exact: true }).waitFor();
    assert.deepEqual(submitted.copy.primaryTexts, [
      ...variantCopy.primaryTexts.slice(0, 4),
      "Manuell bearbeiteter Text 5"
    ]);
    assert.deepEqual(submitted.copy.headlines, [...variantCopy.headlines.slice(0, 4), "Manuelle Headline 5"]);
    assert.deepEqual(submitted.copy.descriptions, [...variantCopy.descriptions.slice(0, 4), "Manuelle Beschreibung 5"]);
    assert.equal(submitted.groups.length, 1, "The server expands one source motif without duplicating its media selection");
    assert.equal(submitted.groups[0].storyFileId, "story");
    assert.equal(job.adCount, 5, "The job counts all five description variants");
    job = null;
    await page.goto(url, { waitUntil: "networkidle" });
    let releaseCopy, copyStarted;
    const heldCopy = new Promise((resolve) => {
      releaseCopy = resolve;
    });
    const startedCopy = new Promise((resolve) => {
      copyStarted = resolve;
    });
    copyGate = { templateId: "9789", promise: heldCopy, started: copyStarted };
    await page.locator("#launch-campaign").selectOption("789");
    await startedCopy;
    await page.locator("#launch-pageId").selectOption("124");
    await page.locator("#launch-instagramId").selectOption("457");
    await page.locator("#launch-text").fill("Manuelle Eingabe waehrend Textabruf");
    assert(await pausedButton.isDisabled(), "Pending import cannot launch stale copy");
    releaseCopy();
    await sourcePicker.waitFor();
    assert.equal(await page.locator("#launch-text").inputValue(), "Manuelle Eingabe waehrend Textabruf");
    assert.equal(
      await page.locator("#launch-pageId").inputValue(),
      "124",
      "Late template copy preserves manual Facebook selection"
    );
    assert.equal(await page.locator("#launch-instagramId").inputValue(), "457");
    let releaseStale, staleStarted;
    const heldStale = new Promise((resolve) => {
      releaseStale = resolve;
    });
    const startedStale = new Promise((resolve) => {
      staleStarted = resolve;
    });
    copyGate = { templateId: "9789", promise: heldStale, started: staleStarted };
    await page.getByRole("button", { name: "Adset-Einstellungen übernehmen", exact: true }).click();
    await startedStale;
    await page.locator("#launch-template").click();
    await search.fill("9790");
    await search.press("Enter");
    await sourcePicker.waitFor();
    await page.waitForFunction(() => document.querySelector("#launch-copy-source")?.value === "9790-full");
    releaseStale();
    copyGate = null;
    await page.waitForLoadState("networkidle");
    assert.equal(await sourcePicker.inputValue(), "9790-full", "Late copy from previous adset must be discarded");
    failCopy = true;
    await page.getByRole("button", { name: "Adset-Einstellungen übernehmen", exact: true }).click();
    const copyFailure = page.getByRole("alert").filter({ hasText: "Test-Text-Ausfall" });
    await copyFailure.waitFor();
    assert(await pausedButton.isDisabled());
    await page.locator("#launch-budget").fill("77");
    await page.getByRole("checkbox", { name: "Italien", exact: true }).check();
    failCopy = false;
    await copyFailure.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await sourcePicker.waitFor();
    assert.equal(await page.locator("#launch-text-5").inputValue(), variantCopy.primaryTexts[4]);
    assert.equal(await page.locator("#launch-budget").inputValue(), "77", "Text retry preserves edited budget");
    assert(
      await page.getByRole("checkbox", { name: "Italien", exact: true }).isChecked(),
      "Text retry preserves targeting"
    );
    failCopy = true;
    await page.getByRole("button", { name: "Adset-Einstellungen übernehmen", exact: true }).click();
    await copyFailure.waitFor();
    await copyFailure.getByRole("button", { name: "Eigene Texte verwenden", exact: true }).click();
    assert(await pausedButton.isEnabled(), "Manual text fallback requires explicit choice after a failed import");
    assert.equal(creationRequests, 4);
    failCopy = false;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    await page.waitForLoadState("networkidle");
    await page.locator("#launch-pageId").selectOption("124");
    await page.locator("#launch-instagramId").selectOption("");
    const refreshIdentities = page.getByRole("button", {
      name: "Facebook- und Instagram-Auswahl aktualisieren",
      exact: true
    });
    failIdentities = true;
    await refreshIdentities.click();
    const identityFailure = page.getByRole("alert").filter({ hasText: "Test-Identitaeten-Ausfall" });
    await identityFailure.waitFor();
    assert(await pausedButton.isEnabled(), "Saved identities can be queued when a live refresh fails");
    assert(await page.locator("#launch-pageId").isDisabled());
    assert.equal(await page.locator("#launch-blockers").count(), 0);
    failIdentities = false;
    await refreshIdentities.click();
    await identityFailure.waitFor({ state: "hidden" });
    await page.waitForLoadState("networkidle");
    assert.equal(await page.locator("#launch-pageId").inputValue(), "124");
    assert.equal(
      await page.locator("#launch-instagramId").inputValue(),
      "",
      "Explicitly empty Instagram is retained on retry"
    );
    emptyIdentities = true;
    await refreshIdentities.click();
    await page.getByText(/Für dieses Werbekonto ist keine Facebook-Seite verfügbar/).waitFor();
    assert(await pausedButton.isDisabled(), "Unavailable IDs cannot silently remain valid");
    assert(await page.locator('#launch-pageId option[value="124"]').evaluate((option) => option.disabled));
    emptyIdentities = false;
    await refreshIdentities.click();
    await page.getByText(/Für dieses Werbekonto ist keine Facebook-Seite verfügbar/).waitFor({ state: "hidden" });
    await page.waitForLoadState("networkidle");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator("#launch-identities").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(output, `identity-dropdowns-${width}.png`) });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await pausedButton.click();
    await page.getByText("Adset pausiert erstellt", { exact: true }).waitFor();
    assert.equal(submitted.copy.pageId, "124");
    assert.equal(submitted.copy.instagramId, "");
    job = null;
    await page.goto(url, { waitUntil: "networkidle" });
    let releaseIdentity, identityStarted;
    const heldIdentity = new Promise((resolve) => {
      releaseIdentity = resolve;
    });
    const identityRequested = new Promise((resolve) => {
      identityStarted = resolve;
    });
    identityGate = { accountId: "account-b", promise: heldIdentity, started: identityStarted };
    await page.locator("#launch-account").selectOption("account-b");
    await Promise.race([identityRequested, new Promise((_, reject) => {
      setTimeout(() => reject(new Error("Identity request did not start")), 10_000).unref();
    })]);
    assert(await page.locator("#launch-pageId").isDisabled(), "Old account identities are not usable while switching");
    await page.locator("#launch-account").selectOption("account-a");
    await page.locator('#launch-pageId option[value="123"]:not([disabled])').waitFor({ state: "attached" });
    releaseIdentity();
    identityGate = null;
    await page.waitForLoadState("networkidle");
    assert.equal(
      await page.locator('#launch-pageId option[value="223"]').count(),
      0,
      "Late identity response from a previous account is discarded"
    );
    assert.equal(creationRequests, 5);
    const cancelledJob = {
      id: "cancelled-rouge",
      accountId: "account-a",
      metaAccountId: "act_111",
      folderId: "folder",
      campaignId: "789",
      name: "Cancelled Rouge",
      status: "cancelled",
      controlStatus: "cancel",
      activate: true,
      state: {
        adsetId: "100",
        media: { feed: { imageHash: "old" } },
        ads: { first: { creativeId: "200" } },
        step: "ad"
      },
      error: "Wähle ein Instagram-Konto oder eine Facebook-Seite aus.",
      adCount: 1,
      fileCount: 2,
      updatedAt: new Date().toISOString(),
      retryDraft: {
        aiDisclosure: true,
        campaignId: "789",
        templateId: "9789",
        settings: { dailyBudget: "83", countries: ["IT"], locales: [{ id: 5, name: "Deutsch" }] },
        copy: { ...variantCopy, pageId: "124", instagramId: "" }
      }
    };
    job = structuredClone(cancelledJob);
    visualFixture = true;
    await page.goto(url, { waitUntil: "networkidle" });
    const restart = page.getByRole("button", { name: "Einstellungen korrigieren und neu erstellen", exact: true });
    await restart.waitFor();
    assert.equal(await page.getByText(/Direkte Aktivierung ist beauftragt und läuft/).count(), 0);
    assert.equal(await page.locator("#launch-campaign").count(), 0);
    assert.equal(creationRequests, 5, "Viewing a cancelled job cannot start another upload");
    await page.setViewportSize({ width: 390, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(output, "cancelled-retry-action-390.png") });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.evaluate(() => {
      const location = new URL(window.location.href);
      location.searchParams.set("jobId", "cancelled-rouge");
      window.history.replaceState(window.history.state, "", location);
    });
    await restart.click();
    assert.equal(new URL(page.url()).searchParams.has("jobId"), false, "Old job deep link is cleared for retries");
    await page.locator("#launch-campaign").waitFor();
    assert.equal(await page.locator("#launch-campaign").inputValue(), "789");
    assert.equal(await page.locator("#launch-budget").inputValue(), "83");
    assert(await page.locator("#launch-ai-disclosure").isChecked(), "Retry restores AI disclosure");
    assert(await page.getByRole("checkbox", { name: "Italien", exact: true }).isChecked());
    assert.equal(await page.locator("#launch-text-5").inputValue(), variantCopy.primaryTexts[4]);
    assert.equal(await page.locator("#launch-headline-5").inputValue(), variantCopy.headlines[4]);
    assert.equal(await page.locator("#launch-description-5").inputValue(), variantCopy.descriptions[4]);
    assert.equal(await page.locator("#launch-pageId").inputValue(), "124");
    assert(await page.getByRole("link", { name: "Vorheriges Adset in Meta öffnen" }).isVisible());
    assert(await pausedButton.isDisabled(), "Fresh media pairing must be confirmed again");
    await page.locator("#launch-instagramId").selectOption("457");
    await page.getByRole("checkbox", { name: "Formatpaare geprüft", exact: true }).check();
    assert(await pausedButton.isEnabled(), "Corrected cancelled batch is not stuck on its old job");
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(output, `cancelled-retry-${width}.png`) });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await pausedButton.click();
    await page.getByText("Adset pausiert erstellt", { exact: true }).waitFor();
    assert.equal(submitted.activate, false, "Old activation choice is never silently reused");
    assert.equal(submitted.campaignId, cancelledJob.campaignId);
    assert.equal(submitted.aiDisclosure, true);
    assert.equal(submitted.copy.instagramId, "457");
    assert.equal(submitted.copy.primaryTexts[4], variantCopy.primaryTexts[4]);
    assert.equal(job.id, "job-1", "A separate job is created; cancelled history is not resumed");
    assert.equal(creationRequests, 6);
    job = { ...cancelledJob, retryDraft: undefined, state: { ...cancelledJob.state, inFlight: "ad:first" } };
    await page.goto(url, { waitUntil: "networkidle" });
    assert.equal(await restart.count(), 0, "Uncertain cancelled attempt cannot be restarted");
    await page.getByText(/ein neuer Versuch ist zum Schutz vor doppelten Anzeigen gesperrt/).waitFor();
    assert.equal(creationRequests, 6);
    job = null;
    visualFixture = false;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    await page.waitForLoadState("networkidle");
    await page.locator("#launch-instagramId").selectOption("17841402245652920");
    assert.equal(
      await page.locator("#launch-instagramId option:checked").textContent(),
      "@kohl_test (17841402245652920)"
    );
    partialIdentities = true;
    await refreshIdentities.click();
    const partialIdentityWarning = page
      .getByRole("alert")
      .filter({ hasText: "Verbundene Instagram-Konten konnten nicht geladen werden" });
    await partialIdentityWarning.waitFor();
    assert.equal(await page.locator("#launch-instagramId").inputValue(), "17841402245652920");
    assert(await pausedButton.isEnabled(), "Verified page-linked identities remain usable after a partial failure");
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator("#launch-identities").evaluate((element) => element.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: path.join(output, `connected-instagram-${width}.png`) });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    partialIdentities = false;
    await refreshIdentities.click();
    await partialIdentityWarning.waitFor({ state: "hidden" });
    await pausedButton.click();
    await page.getByText("Adset pausiert erstellt", { exact: true }).waitFor();
    assert.equal(submitted.copy.instagramId, "17841402245652920");
    assert.equal(creationRequests, 7);
    const previousJob = job;
    job = null;
    verticalVideos = true;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    const derived = page.locator('select[id$="-feedFileId"] option:checked').filter({ hasText: "Aus 9:16 zugeschnitten" });
    assert.equal(await derived.count(), 2);
    const portrait = page.getByRole("slider", { name: "Feed · 4:5 · Clip 1" });
    const square = page.getByRole("slider", { name: "Weitere · 1:1 · Clip 1" });
    await portrait.fill("18");
    await square.fill("77");
    assert.equal(await portrait.inputValue(), "18");
    assert.equal(await square.inputValue(), "77");
    assert.equal(await page.getByRole("slider", { name: "Feed · 4:5 · Clip 2" }).inputValue(), "50");
    const cropToggle = page.getByRole("checkbox", { name: /4:5 und 1:1 aus/ }).last();
    await cropToggle.uncheck();
    assert.equal(await derived.count(), 1);
    await cropToggle.check();
    await placementMode("reference").check();
    assert.equal(await derived.count(), 2);
    await page.getByRole("button", { name: /Advantage\+ mit Feed/ }).click();
    assert(await placementMode("advantage").isChecked());
    assert.equal(await portrait.inputValue(), "18");
    console.log("PASS single vertical videos have independent 4:5 and 1:1 crops across placement modes");
    verticalVideos = false;
    job = previousJob;
    holdJobUpdates = true;
    job = {
      ...job,
      name: "01.10.2026_102 - 3 Gr\u00fcnde VSL",
      status: "running",
      controlStatus: "run",
      adCount: 3,
      fileCount: 3,
      state: { adsetId: "100", step: "processing", media: { video: { videoId: "123", finished: true } }, ads: {} }
    };
    await page.goto(`${origin}/clients/test-client/batches/create?folderId=folder`, { waitUntil: "networkidle" });
    const progress = page.getByRole("progressbar", { name: "Fortschritt", exact: true });
    await progress.waitFor();
    assert.equal(await progress.getAttribute("aria-valuenow"), "0");
    assert.equal(await progress.getAttribute("aria-valuemax"), "6");
    assert.match(await progress.getAttribute("aria-valuetext"), /Meta verarbeitet das Video/);
    const activity = progress.locator(".upload-progress-activity");
    const firstTransform = await activity.evaluate((node) => getComputedStyle(node).transform);
    await page.waitForTimeout(250);
    assert.notEqual(await activity.evaluate((node) => getComputedStyle(node).transform), firstTransform);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      await progress.scrollIntoViewIfNeeded();
      const box = await progress.boundingBox();
      assert(box.height >= 8 && box.width > 100, "Visible, stable progress track");
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: path.join(output, `video-processing-${width}.png`) });
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await activity.evaluate((node) => getComputedStyle(node).animationName), "none");
    assert(await activity.isVisible(), "Reduced motion keeps a static activity indicator");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    job.state.media = { first: { ready: true }, second: { ready: true }, third: { ready: true } };
    job.state.step = "creative";
    await page.waitForFunction(() => document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") === "3");
    assert.equal(await progress.locator(":scope > div").first().evaluate((node) => node.style.width), "50%");
    job.status = "paused";
    job.controlStatus = "pause";
    await activity.waitFor({ state: "hidden" });
    assert.equal(await progress.getAttribute("aria-valuenow"), "3", "Pausing preserves progress");
    job.status = "completed";
    job.state.step = "done";
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await progress.getAttribute("aria-valuenow"), "6");
    assert.equal(await activity.count(), 0);
    holdJobUpdates = false;
    job = null;
    fixtureCurrency = "USD";
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("789");
    await page.getByText("Tagesbudget (USD)", { exact: true }).waitFor();
    assert.equal(await page.locator("#launch-budget").inputValue(), "65.00", "USD template budgets use cents");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator("#launch-budget").scrollIntoViewIfNeeded();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: path.join(output, `usd-budget-${width}.png`) });
    }
    await page.locator("#launch-campaign").selectOption("790");
    await page.getByText(new Intl.NumberFormat("de", { style: "currency", currency: "USD" }).format(100), { exact: true }).waitFor();
    fixtureCurrency = null;
    await page.goto(url, { waitUntil: "networkidle" });
    await page.locator("#launch-campaign").selectOption("790");
    await page.locator("#launch-blockers").getByRole("link", { name: /Die Kontowährung fehlt/ }).waitFor();
    assert(await pausedButton.isDisabled(), "Even CBO creation is blocked when the account currency is unknown");
    assert.equal(creationRequests, 7, "Currency checks never create Meta objects");
    fixtureCurrency = "EUR";
    const queueClient = "11111111-1111-4111-8111-111111111111";
    const queueJobs = ["running", "pending", "paused", "failed", "review", "completed", "cancelled"].map(
      (status, index) => ({
        id: `queue-${index}`,
        client_id: queueClient,
        client_name: "Karlo Testpartner",
        ad_account_id: "account-a",
        account_name: "Meta Testkonto",
        meta_account_id: "act_111",
        drive_folder_id: `folder-${index}`,
        name: `18.09.2026_Batch ${index + 1}`,
        status,
        control_status: "run",
        queue_enabled: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        queued_at: new Date().toISOString(),
        error:
          status === "failed"
            ? "Video konnte nicht verarbeitet werden."
            : status === "review"
              ? "Meta-Antwort unklar. Bitte prüfen."
              : null,
        lease_until: null,
        step: status === "completed" ? "done" : "processing",
        adset_id: "123",
        activate: false,
        activated: false,
        activation_started: false,
        ad_count: 3,
        file_count: 6,
        ads_done: status === "completed" ? 3 : 0,
        files_done: status === "completed" ? 6 : status === "running" ? 0 : 2,
        queue_position: index < 2 ? index + 1 : null
      })
    );
    let queueActionCount = 0;
    let queueReadCount = 0;
    await page.route("**/api/batch-uploads?**", async (route) => {
      queueReadCount++;
      const params = new URL(route.request().url()).searchParams;
      const statuses = {
        active: ["pending", "running"],
        attention: ["paused", "failed", "review"],
        completed: ["completed", "cancelled"]
      };
      const selected = statuses[params.get("status")];
      let queuePosition = 0;
      for (const job of queueJobs)
        job.queue_position = ["pending", "running"].includes(job.status) ? ++queuePosition : null;
      const jobs = queueJobs.filter((job) => !selected || selected.includes(job.status));
      await route.fulfill({
        json: {
          jobs,
          total: jobs.length,
          page: 0,
          clients: [{ id: queueClient, name: "Karlo Testpartner" }],
          runtime: {
            enabled: true,
            scheduler_seen_at: new Date().toISOString(),
            heartbeat_at: new Date().toISOString(),
            last_error: null
          }
        }
      });
    });
    await page.route(`**/api/clients/${queueClient}/batches/launch/queue-*`, async (route) => {
      assert.equal(route.request().method(), "POST");
      const action = route.request().postDataJSON().action;
      const id = new URL(route.request().url()).pathname.split("/").at(-1);
      const job = queueJobs.find((item) => item.id === id);
      queueActionCount++;
      job.status = action === "pause" ? "paused" : action === "resume" ? "pending" : "cancelled";
      job.control_status = action === "resume" ? "run" : action;
      await route.fulfill({ json: { job: { id: job.id, status: job.status } } });
    });
    await page.goto(`${origin}/uploads`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Batch-Uploads", exact: true }).waitFor();
    await page.getByText("Worker bereit", { exact: true }).waitFor();
    const firstQueueRow = page.getByRole("row").filter({ hasText: "18.09.2026_Batch 1" });
    assert.equal(await page.locator("tbody tr").count(), 2);
    const queueProgress = firstQueueRow.getByRole("progressbar", { name: "Fortschritt" });
    assert.equal(await queueProgress.getAttribute("aria-valuenow"), "0");
    assert.equal(await queueProgress.locator(".upload-progress-activity").count(), 1);
    assert.equal(await page.locator(".upload-progress-activity").count(), 1, "Queued jobs do not look active");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await queueProgress.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(output, `upload-active-${width}.png`) });
    }
    await firstQueueRow.getByRole("button", { name: "Upload anhalten", exact: true }).click();
    await firstQueueRow.waitFor({ state: "hidden" });
    await page.getByRole("tab", { name: "Handlungsbedarf", exact: true }).click();
    await firstQueueRow.waitFor();
    assert.equal(await queueProgress.locator(".upload-progress-activity").count(), 0, "Paused jobs do not animate");
    await firstQueueRow.getByRole("button", { name: "Upload fortsetzen", exact: true }).click();
    await firstQueueRow.waitFor({ state: "hidden" });
    const reviewRow = page.getByRole("row").filter({ hasText: "18.09.2026_Batch 5" });
    assert.equal(await reviewRow.getByRole("button", { name: "Upload fortsetzen", exact: true }).count(), 0);
    await page.getByRole("tab", { name: "Warteschlange", exact: true }).click();
    await firstQueueRow.waitFor();
    await firstQueueRow.getByRole("button", { name: "Upload abbrechen", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Beibehalten", exact: true }).click();
    assert.equal(queueActionCount, 2, "Dismissing cancellation does not mutate the job");
    await firstQueueRow.getByRole("button", { name: "Upload abbrechen", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Upload abbrechen", exact: true }).click();
    await firstQueueRow.waitFor({ state: "hidden" });
    assert.equal(queueActionCount, 3);
    await page.getByRole("tab", { name: "Alle", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 7);
    await page.locator("#upload-client").selectOption(queueClient);
    await page.waitForLoadState("networkidle");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(() => window.scrollTo(0, 0));
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "Upload page has no viewport overflow"
      );
      await page.screenshot({ path: path.join(output, `upload-queue-${width}.png`), fullPage: true });
      if (process.env.SMOKE_THEME === "dark") await checkTextContrast(page);
    }
    const readsBeforePolling = queueReadCount;
    await page.waitForTimeout(5200);
    assert(queueReadCount > readsBeforePolling, "Status polling continues without mutation requests");
    assert.equal(queueActionCount, 3, "Polling is read-only");
    job = null;
    holdJobUpdates = true;
    visualFixture = false;
    regionalFixture = false;
    failCopy = false;
    failOptions = false;
    failMedia = false;
    failIdentities = false;
    emptyIdentities = false;
    const beforeVariant = creationRequests;
    await page.goto(`${url}&sourceJobId=${sourceId}`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Batch als neue Variante erstellen" }).waitFor();
    const variantRequestId = new URL(page.url()).searchParams.get("requestId");
    assert(variantRequestId, "Server assigns a stable request key before showing the form");
    assert(await page.locator("#launch-account").isDisabled(), "A version retains the source account");
    assert(await placementMode("advantage").isVisible(), "Variants expose placements above the source details");
    assert(await placementMode("advantage").isChecked(), "Variants of older batches default to Advantage+");
    await placementMode("manual").check();
    assert(await page.locator('input[value="facebook.feed"]').isEnabled());
    await placementMode("reference").check();
    await placementMode("advantage").check();
    assert(await page.locator("#launch-ai-disclosure").isChecked(), "A version preserves the source disclosure");
    assert.equal(await page.locator("#launch-budget").inputValue(), "83");
    assert.equal(await page.locator("#launch-text-5").inputValue(), variantCopy.primaryTexts[4]);
    assert.equal(await page.locator("#launch-headline-5").inputValue(), variantCopy.headlines[4]);
    assert.equal(await page.locator("#launch-description-5").inputValue(), variantCopy.descriptions[4]);
    assert.equal(await page.getByRole("radio", { name: "Direkt aktivieren", exact: true }).isChecked(), false);
    await page.locator("#variant-label").fill("Neue Landingpage");
    assert.equal(await page.locator("#launch-name").inputValue(), `${source.name} - V2 - Neue Landingpage`);
    await page.locator("#launch-landingUrl").fill("https://example.com/new-landing");
    await page.locator("#launch-text-5").fill("Neuer Text 5");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((mode) => document.documentElement.classList.toggle("dark", mode === "dark"), theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(() => window.scrollTo(0, 0));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Variant form has no page overflow");
        await page.screenshot({ path: path.join(output, `variant-${theme}-${width}.png`), fullPage: true });
      }
    }
    await page.getByRole("button", { name: "Mit pausiertem Adset erstellen", exact: true }).click();
    await page.getByText("In Warteschlange", { exact: true }).waitFor();
    assert.equal(creationRequests, beforeVariant + 1);
    assert.equal(submitted.sourceJobId, sourceId);
    assert.equal(submitted.aiDisclosure, true);
    assert.equal(submitted.requestId, variantRequestId);
    assert.deepEqual(submitted.settings.placements, { mode: "advantage" });
    assert.equal(submitted.activate, false);
    assert.equal(submitted.copy.landingUrl, "https://example.com/new-landing");
    assert.equal(submitted.copy.primaryTexts[4], "Neuer Text 5");
    assert.deepEqual(submitted.settings.countries, ["DE", "AT"]);
    assert.deepEqual(submitted.settings.locales.map((item) => item.id), [5]);
    assert.equal(submitted.groups.length, 1, "Five descriptions are not five editable media groups");
    assert.equal(submitted.groups[0].feedFileId, "feed");
    assert.equal(submitted.groups[0].storyFileId, "story");
    persistedVariant = { ...source, id: job.id, source_job_id: sourceId, request_id: variantRequestId, variant_number: 2,
      name: `${source.name} - V2 - Neue Landingpage`, status: "pending", state: job.state,
      payload: { ...source.payload, input: submitted } };
    await page.goto(`${url}&sourceJobId=${sourceId}&requestId=${variantRequestId}`, { waitUntil: "networkidle" });
    await page.getByText("In Warteschlange", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Mit pausiertem Adset erstellen", exact: true }).count(), 0);
    assert.equal(creationRequests, beforeVariant + 1, "Reload returns the existing upload, never another variant");
    assert.deepEqual(errors, [], "Browser exceptions");
    console.log(
      "PASS description-variant totals and activation confirmation, cancelled retry, preserved settings, corrected identities, duplicate/activation protection, 5x3 copy variants, source selection, stale responses, recovery, languages, countries, progressive loading, matching, presets and favorites"
    );
    console.log("Screenshots:", output);
  } catch (error) {
    const failedPage = browser?.contexts()[0]?.pages()[0];
    if (failedPage) {
      console.error(
        await failedPage
          .locator("body")
          .innerText()
          .catch(() => "Page unavailable")
      );
      await failedPage.screenshot({ path: path.join(output, "failure.png"), fullPage: true }).catch(() => {});
    }
    console.error(logs.join("").slice(-12000));
    throw error;
  } finally {
    await browser?.close();
    if (server.exitCode === null) {
      if (process.platform === "win32")
        execFileSync("taskkill.exe", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      else server.kill("SIGTERM");
    }
    await new Promise((resolve) => mock.close(resolve));
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
