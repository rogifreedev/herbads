import Link from "next/link";
import { cn } from "@/lib/utils";

type Props = {
  clientId: string;
  active: "batches" | "performance" | "settings";
};

export function BatchesSectionNav({ clientId, active }: Props) {
  const items = [
    { id: "batches", label: "Batches", href: `/clients/${clientId}/batches` },
    { id: "performance", label: "Performance", href: `/clients/${clientId}/batches/performance` },
    { id: "uploads", label: "Uploads", href: `/uploads?clientId=${clientId}` },
    { id: "settings", label: "Settings", href: `/clients/${clientId}/batches/settings` }
  ] as const;

  return (
    <nav className="flex flex-wrap gap-2" aria-label="Batches">
      {items.map((item) => {
        const isActive = active === item.id;
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "rounded-lg border px-3 py-2 text-sm font-medium transition",
              isActive
                ? "border-primary bg-primary text-primary-foreground"
                : "border-herb-border bg-card text-muted-foreground hover:border-primary/60 hover:text-foreground"
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
