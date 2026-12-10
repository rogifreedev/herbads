import { SidebarNav } from "@/components/sidebar-nav";
import { Topbar } from "@/components/topbar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { listClients } from "@/lib/clients";

export async function AppShell({ children }: { children: React.ReactNode }) {
  // Preload the (cached) client list so the switcher renders real clients without a mount fetch.
  const { clients } = await listClients().catch(() => ({ clients: [] }));
  return (
    <SidebarProvider>
      <SidebarNav />
      <SidebarInset>
        <Topbar initialClients={clients} />
        <main className="mx-auto min-h-[calc(100vh-var(--topbar-height))] w-full max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">{children}</main>
      </SidebarInset>
    </SidebarProvider>
  );
}
