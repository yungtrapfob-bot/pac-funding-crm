'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { cn } from '@/lib/utils';

const sections = [
  { label: 'Workspace', links: [{ href: '/dashboard', label: 'Dashboard' }, { href: '/hot-leads', label: 'Hot Leads' }, { href: '/deals', label: 'Deals' }, { href: '/performance', label: 'My Performance', repOnly: true }, { href: '/commissions', label: 'Commissions' }] },
  { label: 'ADMIN', links: [{ href: '/admin', label: 'Sales Performance Center' }, { href: '/admin/pipeline', label: 'Admin Pipeline' }, { href: '/admin/processing', label: 'Processing Queue' }, { href: '/admin/funders', label: 'Funder Master' }, { href: '/admin/users', label: 'Users' }, { href: '/admin/calltools', label: 'CallTools' }], adminOnly: true }
];

export function Sidebar({ isAdmin, userName, userEmail, userRole }: { isAdmin: boolean; userName: string; userEmail: string; userRole: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [isSigningOut, setIsSigningOut] = useState(false);
  async function handleSignOut() { setIsSigningOut(true); try { await fetch('/api/auth/signout', { method: 'POST' }); } finally { router.replace('/login'); router.refresh(); setIsSigningOut(false);} }
  return <aside className="flex w-full shrink-0 flex-col border-b border-border bg-[hsl(var(--panel))] p-3 md:sticky md:top-0 md:h-screen md:w-[216px] md:border-b-0 md:border-r md:p-4">
    <div className="border-b border-border pb-4">
      <div className="flex items-center gap-3">
        <div className="flex h-8 w-8 items-center justify-center rounded-sm bg-primary text-sm font-semibold text-primary-foreground">P</div>
        <div>
          <p className="tracked-label text-primary">PARAGON</p>
          <p className="tracked-label text-muted-foreground">Capital Desk</p>
        </div>
      </div>
    </div>
    <Link href="/hot-leads/new" className="mt-4 rounded-md bg-primary px-3 py-2 text-center text-sm font-semibold text-primary-foreground">New lead</Link>
    <nav className="mt-3 space-y-2 md:mt-4 md:space-y-4">{sections.filter((s)=>isAdmin || !s.adminOnly).map((section)=><div key={section.label}><p className="tracked-label mb-1 text-muted-foreground">{section.label}</p><div className="flex flex-wrap gap-1 md:block md:space-y-1">{section.links.filter(link => !isAdmin || !('repOnly' in link)).map((link)=>{const active=pathname===link.href || (link.href!=='/dashboard'&&pathname?.startsWith(`${link.href}/`));return <Link key={link.href} href={link.href} className={cn('block rounded-md px-3 py-2 text-sm transition duration-120 ease-out',active?'bg-primary/12 text-foreground':'text-muted-foreground hover:bg-muted/60 hover:text-foreground')}>{link.label}</Link>;})}</div></div>)}</nav>
    <div className="mt-3 border-t md:mt-auto border-border pt-3"><p className="tracked-label text-muted-foreground">ACCOUNT</p><div className="mt-2 hidden rounded-md border border-border bg-card p-2 md:block"><p className="text-sm font-medium">{userName}</p><p className="text-xs text-muted-foreground">{userEmail}</p><p className="tracked-label mt-1 text-muted-foreground">{userRole}</p></div><button type="button" className="mt-2 text-xs text-muted-foreground hover:text-foreground" onClick={handleSignOut} disabled={isSigningOut}>{isSigningOut?'Signing Out...':'Sign Out'}</button></div>
  </aside>;
}
