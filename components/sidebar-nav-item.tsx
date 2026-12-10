"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem
} from "@/components/ui/sidebar";
import type { NavItem } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { resolveClientHref } from "@/lib/routes";

// Hover/focus prefetch keeps navigation instant without eagerly prefetching every sidebar route on load.
const MAX_PREFETCHED_HREFS = 50;
const prefetchedHrefs = new Set<string>();

function shouldPrefetch(href: string) {
  if (prefetchedHrefs.has(href)) return false;
  if (prefetchedHrefs.size >= MAX_PREFETCHED_HREFS) {
    const oldest = prefetchedHrefs.values().next().value;
    if (oldest !== undefined) prefetchedHrefs.delete(oldest);
  }
  prefetchedHrefs.add(href);
  return true;
}

type SidebarNavItemProps = {
  item: NavItem;
  activeClientId?: string;
  onNavigate?: () => void;
};

export function SidebarNavItem({ item, activeClientId, onNavigate }: SidebarNavItemProps) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations("nav");
  const Icon = item.icon;
  const resolvedHref = resolveClientHref(item.href, activeClientId);
  const hasChildren = Boolean(item.children?.length);
  const isChildActive = useMemo(
    () => item.children?.some((child) => pathname === resolveClientHref(child.href, activeClientId)) ?? false,
    [activeClientId, item.children, pathname]
  );
  const isExtraActive = useMemo(
    () => item.activeHrefs?.some((href) => {
      const resolved = resolveClientHref(href, activeClientId);
      return pathname === resolved || pathname.startsWith(`${resolved}/`);
    }) ?? false,
    [activeClientId, item.activeHrefs, pathname]
  );
  const isActive = pathname === resolvedHref || isChildActive || isExtraActive;
  const [open, setOpen] = useState(isActive);
  const prefetch = (href: string) => {
    if (shouldPrefetch(href)) router.prefetch(href);
  };

  if (hasChildren) {
    return (
      <SidebarMenuItem>
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <SidebarMenuButton isActive={isActive}>
              {Icon ? <Icon className="h-4 w-4 text-primary" /> : null}
              <span className="flex-1 text-left group-data-[state=collapsed]/sidebar-wrapper:md:hidden">{t(item.title)}</span>
              <ChevronDown className={cn("h-4 w-4 transition-transform group-data-[state=collapsed]/sidebar-wrapper:md:hidden", open && "rotate-180")} />
            </SidebarMenuButton>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub>
              {item.children?.map((child) => {
                const childHref = resolveClientHref(child.href, activeClientId);
                const childActive =
                  pathname === childHref ||
                  (child.activeHrefs?.some((href) => {
                    const resolved = resolveClientHref(href, activeClientId);
                    return pathname === resolved || pathname.startsWith(`${resolved}/`);
                  }) ?? false);

                return (
                  <SidebarMenuSubItem key={child.title}>
                    <SidebarMenuSubButton asChild isActive={childActive}>
                      <Link
                        href={childHref}
                        prefetch={false}
                        onClick={onNavigate}
                        onMouseEnter={() => prefetch(childHref)}
                        onFocus={() => prefetch(childHref)}
                      >{t(child.title)}</Link>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                );
              })}
            </SidebarMenuSub>
          </CollapsibleContent>
        </Collapsible>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={isActive}>
        <Link
          href={resolvedHref}
          prefetch={false}
          onClick={onNavigate}
          onMouseEnter={() => prefetch(resolvedHref)}
          onFocus={() => prefetch(resolvedHref)}
        >
          {Icon ? <Icon className={cn("h-4 w-4", isActive ? "text-primary" : "text-muted-foreground")} /> : null}
          <span className="group-data-[state=collapsed]/sidebar-wrapper:md:hidden">{t(item.title)}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
