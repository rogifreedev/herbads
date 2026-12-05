export const DEFAULT_VISIBLE_CLIENTS_LIMIT = 8;

type SwitcherClient = { id: string; name: string; adAccountId: string | null };

export type ClientSwitcherResult<T> = {
  items: T[];
  totalCount: number;
  isFiltered: boolean;
  hasMore: boolean;
};

export function filterClientsForSwitcher<T extends SwitcherClient>(
  clients: T[],
  options: { query: string; activeClientId?: string | null; maxInitialItems?: number }
): ClientSwitcherResult<T> {
  const tokens = options.query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  if (!tokens.length) {
    const limit = Math.max(1, options.maxInitialItems ?? DEFAULT_VISIBLE_CLIENTS_LIMIT);
    const items = clients.slice(0, limit);
    const active = options.activeClientId
      ? clients.find((client) => client.id === options.activeClientId)
      : undefined;

    if (active && !items.includes(active)) {
      items.pop();
      items.unshift(active);
    }

    return { items, totalCount: clients.length, isFiltered: false, hasMore: clients.length > items.length };
  }

  const ranked = clients
    .map((client, index) => {
      const haystack = `${client.name} ${client.adAccountId ?? ""}`.toLowerCase();
      if (!tokens.every((token) => haystack.includes(token))) return null;
      const name = client.name.toLowerCase();
      const query = tokens.join(" ");
      const rank = name === query ? 0 : name.startsWith(tokens[0]) ? 1 : 2;
      return { client, index, rank };
    })
    .filter((entry): entry is { client: T; index: number; rank: number } => entry !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  return { items: ranked.map((entry) => entry.client), totalCount: clients.length, isFiltered: true, hasMore: false };
}
