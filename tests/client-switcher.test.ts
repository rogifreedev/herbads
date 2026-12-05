import { describe, expect, it } from "vitest";
import { DEFAULT_VISIBLE_CLIENTS_LIMIT, filterClientsForSwitcher } from "@/lib/client-switcher";

const client = (id: string, name: string, adAccountId: string | null = null) => ({ id, name, adAccountId });
const many = Array.from({ length: 20 }, (_, index) => client(`c${index}`, `Client ${index}`, `act_${1000 + index}`));

describe("filterClientsForSwitcher", () => {
  it("caps an empty query to the default limit", () => {
    const result = filterClientsForSwitcher(many, { query: "  " });
    expect(DEFAULT_VISIBLE_CLIENTS_LIMIT).toBe(8);
    expect(result.items.map((item) => item.id)).toEqual(many.slice(0, 8).map((item) => item.id));
    expect(result).toMatchObject({ totalCount: 20, isFiltered: false, hasMore: true });
  });

  it("keeps an active client beyond the cap visible without duplicates", () => {
    const result = filterClientsForSwitcher(many, { query: "", activeClientId: "c15" });
    const ids = result.items.map((item) => item.id);
    expect(ids).toHaveLength(8);
    expect(ids[0]).toBe("c15");
    expect(new Set(ids).size).toBe(8);
    expect(result.hasMore).toBe(true);
  });

  it("does not move an active client that is already visible", () => {
    const result = filterClientsForSwitcher(many, { query: "", activeClientId: "c3" });
    expect(result.items.map((item) => item.id)).toEqual(many.slice(0, 8).map((item) => item.id));
  });

  it("ignores unknown active ids and honours a custom limit", () => {
    const result = filterClientsForSwitcher(many, { query: "", activeClientId: "missing", maxInitialItems: 3 });
    expect(result.items.map((item) => item.id)).toEqual(["c0", "c1", "c2"]);
  });

  it("shows every client when the list fits", () => {
    const few = many.slice(0, 8);
    const result = filterClientsForSwitcher(few, { query: "", activeClientId: "c7" });
    expect(result.items).toEqual(few);
    expect(result.hasMore).toBe(false);
  });

  it("searches names case-insensitively with partial and multi-word queries", () => {
    const clients = [client("a", "Alpenfein Shop"), client("b", "Südtirol Products"), client("c", "Pinus Alpium")];
    expect(filterClientsForSwitcher(clients, { query: "ALPEN" }).items.map((item) => item.id)).toEqual(["a"]);
    expect(filterClientsForSwitcher(clients, { query: "prod süd" }).items.map((item) => item.id)).toEqual(["b"]);
    expect(filterClientsForSwitcher(clients, { query: "alp" }).items.map((item) => item.id)).toEqual(["a", "c"]);
  });

  it("searches by ad account id beyond the initial cap", () => {
    const result = filterClientsForSwitcher(many, { query: "act_1017" });
    expect(result.items.map((item) => item.id)).toEqual(["c17"]);
    expect(result).toMatchObject({ isFiltered: true, hasMore: false, totalCount: 20 });
  });

  it("ranks name prefix matches ahead of substring matches", () => {
    const clients = [client("1", "Herb Rocco"), client("2", "Rocco Shop"), client("3", "Rocco")];
    expect(filterClientsForSwitcher(clients, { query: "rocco" }).items.map((item) => item.id)).toEqual(["3", "2", "1"]);
  });

  it("returns an empty filtered list when nothing matches", () => {
    expect(filterClientsForSwitcher(many, { query: "zzz" })).toEqual({ items: [], totalCount: 20, isFiltered: true, hasMore: false });
  });

  it("handles an empty client list", () => {
    expect(filterClientsForSwitcher([], { query: "", activeClientId: "c1" })).toEqual({ items: [], totalCount: 0, isFiltered: false, hasMore: false });
    expect(filterClientsForSwitcher([], { query: "x" })).toEqual({ items: [], totalCount: 0, isFiltered: true, hasMore: false });
  });
});
