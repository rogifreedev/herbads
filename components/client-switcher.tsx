"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { filterClientsForSwitcher } from "@/lib/client-switcher";
import { mockClients } from "@/lib/mock-data";
import { getActiveClientId, replaceClientInPath } from "@/lib/routes";

type ClientOption = {
  id: string;
  name: string;
  status: string;
  adAccountId: string | null;
  source: "supabase" | "mock";
};

const fallbackClients: ClientOption[] = mockClients.map((client) => ({
  id: client.id,
  name: client.name,
  status: client.status,
  adAccountId: client.adAccountId,
  source: "mock"
}));

export function ClientSwitcher({ initialClients }: { initialClients?: ClientOption[] }) {
  const t = useTranslations("common");
  const pathname = usePathname();
  const router = useRouter();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const [clients, setClients] = useState<ClientOption[]>(() => (initialClients && initialClients.length > 0 ? initialClients : fallbackClients));
  const hasInitialClients = Boolean(initialClients && initialClients.length > 0);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [highlightedId, setHighlightedId] = useState("");
  const activeClientId = getActiveClientId(pathname) ?? clients[0]?.id;
  const activeClient = useMemo(
    () => clients.find((client) => client.id === activeClientId) ?? clients[0],
    [activeClientId, clients]
  );
  const { items: visibleClients, totalCount, isFiltered, hasMore } = useMemo(
    () => filterClientsForSwitcher(clients, { query: search, activeClientId }),
    [activeClientId, clients, search]
  );
  const highlighted = visibleClients.find((client) => client.id === highlightedId) ?? visibleClients[0];

  useEffect(() => {
    let ignore = false;

    async function loadClients() {
      const response = await fetch("/api/clients", { cache: "no-store" });
      const result = await response.json();

      if (!ignore && Array.isArray(result.clients)) {
        setClients(result.clients);
      }
    }

    // Server-preloaded clients make the mount fetch redundant; live updates still refresh the list.
    if (!hasInitialClients) {
      loadClients().catch(() => {
        if (!ignore) setClients(fallbackClients);
      });
    }
    const handleClientsChanged = () => {
      loadClients().catch(() => {});
    };
    window.addEventListener("herbads-clients-changed", handleClientsChanged);

    return () => {
      ignore = true;
      window.removeEventListener("herbads-clients-changed", handleClientsChanged);
    };
  }, [hasInitialClients]);

  useEffect(() => {
    const firstClient = clients[0];
    const activeClient = clients.find((client) => client.id === getActiveClientId(pathname));

    if (activeClient) {
      window.localStorage.setItem("herbads-active-client-id", activeClient.id);
    } else if (firstClient) {
      window.localStorage.setItem("herbads-active-client-id", firstClient.id);
    }
  }, [clients, pathname]);

  useEffect(() => {
    if (open) activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [open, highlighted?.id]);

  function choose(clientId: string) {
    setOpen(false);
    router.push(replaceClientInPath(pathname, clientId));
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setSearch("");
          setHighlightedId(activeClientId ?? "");
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" className="hidden min-w-[220px] justify-between border-herb-border bg-card text-foreground shadow-[var(--shadow-xs)] hover:bg-secondary sm:inline-flex">
          <span className="flex min-w-0 items-center gap-2 truncate">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
              {activeClient?.name.slice(0, 1) ?? "K"}
            </span>
            <span className="truncate text-left leading-tight">
              <span className="block truncate">{activeClient?.name ?? t("selectClient")}</span>
              {activeClient?.adAccountId ? <span className="block truncate font-mono text-[10px] text-muted-foreground">{activeClient.adAccountId}</span> : null}
            </span>
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex max-h-[var(--radix-popover-content-available-height)] w-72 max-w-[calc(100vw-2rem)] flex-col overflow-hidden p-0"
        aria-label={t("switchClient")}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
      >
        <div className="relative shrink-0 border-b border-border p-2">
          <Search className="pointer-events-none absolute left-5 top-5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input
            ref={input}
            role="combobox"
            aria-label={t("searchClient")}
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listId}
            aria-activedescendant={highlighted ? `${listId}-${highlighted.id}` : undefined}
            placeholder={t("searchClient")}
            className="pl-9"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setHighlightedId("");
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (!visibleClients.length) return;
                const index = visibleClients.findIndex((client) => client.id === highlighted?.id);
                const offset = event.key === "ArrowDown" ? 1 : -1;
                setHighlightedId(visibleClients[(index + offset + visibleClients.length) % visibleClients.length].id);
              } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (highlighted) choose(highlighted.id);
              }
            }}
          />
        </div>
        <div
          id={listId}
          role="listbox"
          aria-label={t("switchClient")}
          className="max-h-72 min-h-0 overflow-y-auto overscroll-contain p-1"
        >
          {visibleClients.map((client) => (
            <button
              key={client.id}
              id={`${listId}-${client.id}`}
              ref={highlighted?.id === client.id ? activeOption : undefined}
              type="button"
              role="option"
              aria-selected={client.id === activeClientId}
              tabIndex={-1}
              className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm ${highlighted?.id === client.id ? "bg-accent text-accent-foreground" : ""}`}
              onPointerMove={() => setHighlightedId(client.id)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(client.id)}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/15 font-heading text-xs text-primary">
                {client.name.slice(0, 1)}
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate">{client.name}</span>
                {client.adAccountId ? <span className="block truncate font-mono text-[10px] text-muted-foreground">{client.adAccountId}</span> : null}
              </span>
              {client.id === activeClientId ? <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
        {clients.length === 0 ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">{t("noClientCreated")}</p>
        ) : isFiltered && !visibleClients.length ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">{t("noResults")}</p>
        ) : null}
        {!isFiltered && hasMore ? (
          <p className="shrink-0 border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {t("showingClientsHint", { visible: visibleClients.length, total: totalCount })}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
