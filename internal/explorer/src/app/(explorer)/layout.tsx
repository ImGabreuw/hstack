'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { Icon, type IconName } from '../../components/ui/icon.tsx';
import {
  NavigationMenu,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
} from '../../components/ui/navigation-menu.tsx';
import { Toaster } from '../../components/ui/sonner.tsx';
import {
  ExplorerProvider,
  useExplorer,
} from '../../features/shell/explorer-context.tsx';

const sections = [
  { href: '/', label: 'Graph', icon: 'graph' },
  { href: '/usage', label: 'Usage', icon: 'usage' },
  { href: '/sessions', label: 'Sessions', icon: 'sessions' },
  { href: '/diagnostics', label: 'Diagnostics', icon: 'diagnostics' },
  { href: '/report', label: 'Report', icon: 'report' },
] as const satisfies ReadonlyArray<{
  href: string;
  label: string;
  icon: IconName;
}>;

function isActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';

  return pathname === href || pathname.startsWith(`${href}/`);
}

function RefreshButton() {
  const { refresh } = useExplorer();

  return (
    <Button
      aria-label="Refresh data"
      onClick={refresh}
      title="Refresh data"
      type="button"
      variant="ghost"
      size="icon"
    >
      <Icon className="size-4" name="refresh" />
    </Button>
  );
}

export default function ExplorerLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  return (
    <ExplorerProvider>
      <Toaster />
      <header className="flex items-center gap-6 border-b border-border bg-card px-4 py-3 lg:px-6">
        <Link className="flex shrink-0 items-center gap-2" href="/">
          <Icon className="size-5" name="graph" />
          <span className="text-sm font-semibold tracking-tight">
            Hstack Explorer
          </span>
        </Link>
        <NavigationMenu aria-label="Explorer sections" className="lg:ml-auto">
          <NavigationMenuList>
            {sections.map((item) => {
              const active = isActive(pathname, item.href);

              return (
                <NavigationMenuItem key={item.href}>
                  <NavigationMenuLink
                    active={active}
                    render={
                      <Link
                        aria-current={active ? 'page' : undefined}
                        href={item.href}
                      />
                    }
                  >
                    <Icon className="size-4" name={item.icon} />
                    {item.label}
                  </NavigationMenuLink>
                </NavigationMenuItem>
              );
            })}
          </NavigationMenuList>
        </NavigationMenu>
        <RefreshButton />
      </header>

      <main id="main-content" tabIndex={-1}>
        {children}
      </main>
    </ExplorerProvider>
  );
}
