import type { Metadata } from "next";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { SiteHeader } from "@/components/site-header";
import { isLocalDevelopmentEnabled } from "@/lib/dev-mode";
import { LOCAL_DEVELOPMENT_CALENDAR_DISABLED_MESSAGE } from "@/lib/google-calendar/constants";

export const metadata: Metadata = {
  title: { absolute: "ホーム｜Shifta" },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <TooltipProvider>
      <SidebarProvider
        style={
          {
            "--sidebar-width": "18rem",
            "--header-height": "4.25rem",
          } as React.CSSProperties
        }
      >
        <AppSidebar variant="inset" />
        <SidebarInset>
          <SiteHeader />
          {isLocalDevelopmentEnabled() && (
            <p className="border-b border-border bg-muted px-4 py-2 text-sm text-muted-foreground">
              {LOCAL_DEVELOPMENT_CALENDAR_DISABLED_MESSAGE}
            </p>
          )}
          {children}
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
