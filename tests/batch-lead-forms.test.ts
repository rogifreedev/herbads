import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const supabase = vi.hoisted(() => ({ rows: [] as { raw: unknown }[], fail: false, accountIds: [] as string[] }));
vi.mock("@/lib/supabase/service-role", () => ({
  createSupabaseServiceRoleClient: () => ({
    from: () => ({
      select: () => ({
        eq: (_column: string, value: string) => {
          supabase.accountIds.push(value);
          return {
            limit: async () => (supabase.fail ? { data: null, error: { message: "db down" } } : { data: supabase.rows, error: null })
          };
        }
      })
    })
  })
}));

type Handler = (url: URL, init?: RequestInit) => Response | undefined;
let routes: Handler[];
let fetcher: ReturnType<typeof vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>>;
const auth = (init?: RequestInit) => (init?.headers as Record<string, string> | undefined)?.Authorization;
const metaError = () => Response.json({ error: { message: "(#200) Missing permission", code: 200 } }, { status: 403 });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("META_SYSTEM_USER_ACCESS_TOKEN", "system-token");
  supabase.rows = [];
  supabase.fail = false;
  supabase.accountIds = [];
  routes = [];
  fetcher = vi.fn(async (url: URL, init?: RequestInit) => {
    for (const route of routes) {
      const response = route(url, init);
      if (response) return response;
    }
    return Response.json({ data: [] });
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const pageToken: Handler = (url) =>
  url.pathname.endsWith("/555") && url.searchParams.get("fields") === "access_token"
    ? Response.json({ access_token: "page-secret", id: "555" })
    : undefined;
const pageForms =
  (forms: unknown[]): Handler =>
  (url, init) =>
    url.pathname.endsWith("/555/leadgen_forms") && auth(init) === "Bearer page-secret" ? Response.json({ data: forms }) : undefined;

describe("live Meta lead form discovery", () => {
  it("loads page forms with the page access token, sorted active first", async () => {
    routes.push(
      pageToken,
      pageForms([
        { id: "3", name: "Zeta", status: "ACTIVE", locale: "de_DE" },
        { id: "2", name: "Old", status: "ARCHIVED" },
        { id: "1", name: "Alpha", status: "ACTIVE" }
      ])
    );
    const { getLiveBatchLeadForms } = await import("@/lib/meta/batch-lead-forms");
    const result = await getLiveBatchLeadForms("act_111", "555");
    expect(result).toEqual({
      forms: [
        { id: "1", name: "Alpha", status: "ACTIVE", locale: null, source: "page" },
        { id: "3", name: "Zeta", status: "ACTIVE", locale: "de_DE", source: "page" },
        { id: "2", name: "Old", status: "ARCHIVED", locale: null, source: "page" }
      ],
      templateFormId: null
    });
    const formsCall = fetcher.mock.calls.find(([url]) => url.pathname.endsWith("/leadgen_forms"))!;
    expect(fetcher.mock.calls.map(([url]) => url.pathname)).toEqual(["/v27.0/555", "/v27.0/555/leadgen_forms"]);
    expect(formsCall[0].toString()).not.toContain("page-secret");
    expect(fetcher.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
    // Cached for the picker.
    await getLiveBatchLeadForms("act_111", "555");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("falls back to the system user token when no page token is available", async () => {
    routes.push(
      (url) => (url.searchParams.get("fields") === "access_token" ? metaError() : undefined),
      (url, init) =>
        url.pathname.endsWith("/555/leadgen_forms") && auth(init) === "Bearer system-token"
          ? Response.json({ data: [{ id: "7", name: "Direct", status: "ACTIVE" }] })
          : undefined
    );
    const { getLiveBatchLeadForms } = await import("@/lib/meta/batch-lead-forms");
    expect((await getLiveBatchLeadForms("act_111", "555")).forms).toEqual([
      { id: "7", name: "Direct", status: "ACTIVE", locale: null, source: "page" }
    ]);
    expect(fetcher.mock.calls.map(([url]) => url.pathname)).toEqual(["/v27.0/555", "/v27.0/555/leadgen_forms"]);
  });

  it("keeps cursor requests on the v27 page endpoint even when Meta returns an old next URL", async () => {
    vi.stubEnv("META_API_VERSION", "v20.0");
    routes.push(pageToken, (url, init) => {
      if (auth(init) !== "Bearer page-secret") return;
      return url.searchParams.get("after") === "cursor+2"
        ? Response.json({ data: [{ id: "2", name: "B", status: "ACTIVE" }] })
        : Response.json({ data: [{ id: "1", name: "A", status: "ACTIVE" }],
            paging: { next: "https://graph.facebook.com/v20.0/555/leadgen_forms", cursors: { after: "cursor+2" } } });
    });
    const { getLiveBatchLeadForms } = await import("@/lib/meta/batch-lead-forms");
    const { forms } = await getLiveBatchLeadForms("act_111", "555");
    expect(forms.map((item) => item.id)).toEqual(["1", "2"]);
    expect(fetcher.mock.calls.map(([url]) => url.pathname)).toEqual([
      "/v27.0/555", "/v27.0/555/leadgen_forms", "/v27.0/555/leadgen_forms"
    ]);
  });

  it("detects the template form and enriches its name when the page list is unavailable, without caching", async () => {
    routes.push(
      (url) => (url.pathname.includes("/555") ? metaError() : undefined),
      (url) =>
        url.pathname.endsWith("/987/ads")
          ? Response.json({
              data: [
                { id: "a1", effective_status: "ARCHIVED", creative: { object_story_spec: { link_data: { call_to_action: { value: { lead_gen_form_id: "111" } } } } } },
                { id: "a2", effective_status: "ACTIVE", creative: { asset_feed_spec: { call_to_actions: [{ value: { lead_gen_form_id: "222" } }] } } }
              ]
            })
          : undefined,
      (url) => (url.pathname.endsWith("/222") ? Response.json({ id: "222", name: "Template form", status: "ACTIVE" }) : undefined)
    );
    const { getLiveBatchLeadForms } = await import("@/lib/meta/batch-lead-forms");
    const result = await getLiveBatchLeadForms("act_111", "555", { templateId: "987" });
    expect(result).toEqual({
      forms: [{ id: "222", name: "Template form", status: "ACTIVE", locale: null, source: "template" }],
      templateFormId: "222",
      warnings: ["pageFormsUnavailable"]
    });
    const calls = fetcher.mock.calls.length;
    await getLiveBatchLeadForms("act_111", "555", { templateId: "987" });
    expect(fetcher.mock.calls.length).toBeGreaterThan(calls);
  });

  it("reports template lookup failures as warnings", async () => {
    routes.push(pageToken, pageForms([{ id: "1", name: "Alpha", status: "ACTIVE" }]), (url) =>
      url.pathname.endsWith("/987/ads") ? metaError() : undefined
    );
    const { getLiveBatchLeadForms } = await import("@/lib/meta/batch-lead-forms");
    const result = await getLiveBatchLeadForms("act_111", "555", { templateId: "987" });
    expect(result.warnings).toEqual(["templateFormsUnavailable"]);
    expect(result.forms).toHaveLength(1);
  });

  it("adds account creative forms for the selected page with a fallback name", async () => {
    supabase.rows = [
      { raw: { object_story_spec: { page_id: "555", link_data: { call_to_action: { value: { lead_gen_form_id: "301" } } } } } },
      { raw: { object_story_spec: { page_id: "999", link_data: { call_to_action: { value: { lead_gen_form_id: "302" } } } } } },
      { raw: { asset_feed_spec: { call_to_actions: [{ value: { lead_gen_form_id: "303" } }] } } },
      { raw: null }
    ];
    routes.push(
      pageToken,
      pageForms([{ id: "301", name: "Page copy", status: "ACTIVE" }]),
      (url) => (url.pathname.endsWith("/303") ? metaError() : undefined)
    );
    const { getLiveBatchLeadForms } = await import("@/lib/meta/batch-lead-forms");
    const result = await getLiveBatchLeadForms("act_111", "555", { accountId: "acc-1" });
    expect(supabase.accountIds).toEqual(["acc-1"]);
    expect(result.forms).toEqual([
      { id: "301", name: "Page copy", status: "ACTIVE", locale: null, source: "page" },
      { id: "303", name: "Meta Formular 303", status: "UNKNOWN", locale: null, source: "account" }
    ]);
  });

  it("validates inputs and returns nothing without a page", async () => {
    const { getLiveBatchLeadForms } = await import("@/lib/meta/batch-lead-forms");
    await expect(getLiveBatchLeadForms("111", "555")).rejects.toThrow(/Werbekonto/);
    await expect(getLiveBatchLeadForms("act_111", "abc")).rejects.toThrow(/Facebook-Seite/);
    expect(await getLiveBatchLeadForms("act_111", "")).toEqual({ forms: [], templateFormId: null });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("live Meta lead form validation", () => {
  it("accepts active page forms and rejects archived or foreign forms", async () => {
    routes.push(
      pageToken,
      pageForms([
        { id: "1", name: "Active", status: "ACTIVE" },
        { id: "2", name: "Archived", status: "ARCHIVED" }
      ])
    );
    const { validateLiveBatchLeadForm } = await import("@/lib/meta/batch-lead-forms");
    await expect(validateLiveBatchLeadForm("act_111", "555", "1")).resolves.toBeUndefined();
    await expect(validateLiveBatchLeadForm("act_111", "555", "2")).rejects.toThrow(/archiviert/);
    await expect(validateLiveBatchLeadForm("act_111", "555", "9")).rejects.toThrow(/gehoert nicht/);
    await expect(validateLiveBatchLeadForm("act_111", "555", "abc")).rejects.toThrow(/Lead-Formular/);
  });

  it("uses direct lookups and discovered creatives when the page list is unavailable", async () => {
    supabase.rows = [{ raw: { object_story_spec: { page_id: "555", link_data: { call_to_action: { value: { lead_gen_form_id: "40" } } } } } }];
    routes.push(
      (url) => (url.pathname.includes("/555") ? metaError() : undefined),
      (url) => (url.pathname.endsWith("/41") ? Response.json({ id: "41", name: "Old", status: "ARCHIVED" }) : undefined),
      (url) => (url.pathname.endsWith("/42") ? Response.json({ id: "42", name: "Live", status: "ACTIVE" }) : undefined),
      (url) => (/\/(40|43)$/.test(url.pathname) ? metaError() : undefined)
    );
    const { validateLiveBatchLeadForm } = await import("@/lib/meta/batch-lead-forms");
    await expect(validateLiveBatchLeadForm("act_111", "555", "40", { accountId: "acc-1" })).resolves.toBeUndefined();
    await expect(validateLiveBatchLeadForm("act_111", "555", "41", { accountId: "acc-1" })).rejects.toThrow(/archiviert/);
    await expect(validateLiveBatchLeadForm("act_111", "555", "42", { accountId: "acc-1" })).resolves.toBeUndefined();
    await expect(validateLiveBatchLeadForm("act_111", "555", "43", { accountId: "acc-1" })).rejects.toThrow(/nicht gefunden/);
  });
});
