"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { Search, Workflow, Bell, BookOpen, ChartColumn, History, Layers, Link2, Sparkles, CircleHelp, Library, GraduationCap } from "lucide-react";
import { ModeBadge } from "@/components/rextora/ModeBadge";
import { LifecycleNavigation } from "@/components/rextora/shell/LifecycleNavigation";
import {
  SHELL_NAVIGATION_GROUPS,
  SIDEBAR_NAV_ITEMS,
  V3_MOBILE_PRIMARY_NAV_IDS,
  V3_OPERATIONS_NAV_IDS,
  V3_STRATEGY_NAV_IDS,
  type ShellNavigationItem,
} from "@/components/rextora/shell/navigationModel";
import { AuthIdentity } from "@/components/rextora/auth/AuthIdentity";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";
import { isAdminConsoleNavVisible } from "@/src/lib/rextora/auth/adminUserPolicy";
import type { RextoraRole } from "@/src/lib/rextora/auth/authTypes";
import { OPERATOR_LABEL } from "@/src/lib/rextora/ui/operatorTerminology";
import { NavIcon } from "@/components/rextora/shell/NavIcons";

const sidebarNavigationGroups = SHELL_NAVIGATION_GROUPS;

function visibleShellNavItems(role: RextoraRole | null): ShellNavigationItem[] {
  return SIDEBAR_NAV_ITEMS.filter(
    (item) => item.id !== "admin-users" || isAdminConsoleNavVisible(role),
  );
}

function sidebarNavTestId(href: string): string {
  return `nav-${href.slice(1).replace(/\//g, "-")}`;
}

function SidebarNavLink({
  item,
  pathname,
  variant,
  shortLabel,
  onNavigate,
}: {
  item: ShellNavigationItem;
  pathname: string;
  variant: "desktop" | "mobile" | "bottom";
  shortLabel?: string;
  onNavigate?: () => void;
}) {
  const active = item.isActive(pathname);
  const label = shortLabel ?? item.label;

  if (variant === "desktop") {
    return (
      <Link
        href={item.href}
        prefetch={true}
        title={item.label}
        data-testid={sidebarNavTestId(item.href)}
        data-active={active ? "true" : "false"}
        aria-current={active ? "page" : undefined}
        className="rextora-sidebar-supporting-link v3-shell-nav-link v3-hover"
        onClick={onNavigate}
      >
        <span className="v3-shell-nav-ico" aria-hidden="true">
          <NavIcon id={item.id} />
        </span>
        <span className="v3-shell-nav-label">{item.id==="dashboard"?"워크스페이스":item.label}</span>
      </Link>
    );
  }

  if (variant === "bottom") {
    return (
      <Link
        href={item.href}
        prefetch={true}
        title={item.label}
        data-testid={`shell-bottom-nav-${item.id}`}
        data-active={active ? "true" : "false"}
        aria-current={active ? "page" : undefined}
        className={`v3-shell-bottom-link${active ? " is-active" : ""}`}
      >
        <span className="v3-shell-bottom-ico" aria-hidden="true">
          <NavIcon id={item.id} size={16} />
        </span>
        {label}
      </Link>
    );
  }

  return (
    <Link
      href={item.href}
      prefetch={true}
      title={item.label}
      className="rextora-sidebar-supporting-link v3-shell-nav-link v3-hover"
      data-active={active ? "true" : "false"}
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
    >
      <span className="v3-shell-nav-ico" aria-hidden="true">
        <NavIcon id={item.id} />
      </span>
      <span className="v3-shell-nav-label">{item.id==="dashboard"?"워크스페이스":item.label}</span>
    </Link>
  );
}

const shortcuts = [
  {label:"전략 빌더",href:"/strategies?expert=1",Icon:Workflow},
  {label:"전략 관리",href:"/results?tab=library",Icon:Library},
  {label:"AI 후보",href:"/ai-candidates",Icon:Sparkles},
  {label:"연구 자산·검증",href:"/results?tab=history",Icon:Layers},
  {label:"거래 기록",href:"/trades",Icon:History},
  {label:"거래소 연결",href:"/settings#exchange",Icon:Link2},
  {label:"알림 센터",href:"/alerts",Icon:Bell},
  {label:"AI 브리핑",href:"/ai-reports",Icon:BookOpen},
  {label:"학습 기록",href:"/learning-log",Icon:GraduationCap},
  {label:"비용 분석",href:"/cost-analysis",Icon:ChartColumn},
  {label:"도움말 · 시작 가이드 다시 보기",href:"/dashboard?firstRun=1",Icon:CircleHelp},
];

function isShortcutActive(href: string, pathname: string, search: string, hash: string): boolean {
  const [targetPath, rest = ""] = href.split(/(?=[?#])/);
  if (href.startsWith("/results?tab=library")) {
    return pathname === "/results" && new URLSearchParams(search).get("tab") === "library";
  }
  if (href.startsWith("/results?tab=history")) {
    return pathname === "/results" && new URLSearchParams(search).get("tab") === "history";
  }
  if (href === "/settings#exchange") {
    return pathname === "/settings" && hash === "#exchange";
  }
  if (rest.startsWith("?")) {
    const params = new URLSearchParams(search);
    const targetParams = new URLSearchParams(rest.slice(1));
    if (pathname !== targetPath) return false;
    return [...targetParams.entries()].every(([k, v]) => params.get(k) === v);
  }
  return pathname === targetPath && !rest;
}

export function Sidebar() {
  const pathname = usePathname();
  const [locationSearch, setLocationSearch] = useState("");
  const [locationHash, setLocationHash] = useState("");
  useEffect(() => {
    const sync = () => {
      setLocationSearch(window.location.search);
      setLocationHash(window.location.hash);
    };
    sync();
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    window.addEventListener("rextora:locationchange", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
      window.removeEventListener("rextora:locationchange", sync);
    };
  }, [pathname]);
  const resultsPath = pathname === "/results" || pathname.startsWith("/results/");
  const router = useRouter();
  const { role } = useAuth();
  useEffect(() => {
    if (pathname === "/results" || pathname.startsWith("/results/")) return;
    router.prefetch("/settings");
  }, [router, pathname]);
  const [menuOpen, setMenuOpen] = useState(false);
  const mobileDrawerRef = useRef<HTMLElement>(null);
  const fullMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const palette = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        palette.current?.showModal();
      }
    };
    window.addEventListener("keydown",keyDown);
    return () => window.removeEventListener("keydown",keyDown);
  }, []);
  const previousPathnameRef = useRef(pathname);
  const sidebarNavigationItems = visibleShellNavItems(role);
  const links = (start:number,end:number) => shortcuts.slice(start,end).map(({href,label,Icon})=>
    <Link key={href} href={href} prefetch={href==="/strategies?expert=1" ? true : undefined} title={label}
      onClick={()=>{
        setMenuOpen(false);
        const [, nextHash = ""] = href.split("#");
        const nextQuery = href.includes("?") ? "?" + href.split("?")[1]!.split("#")[0] : "";
        setLocationSearch(nextQuery);
        setLocationHash(nextHash ? `#${nextHash}` : "");
      }}
      className="rextora-sidebar-supporting-link v3-shell-nav-link"
      data-active={isShortcutActive(href, pathname, locationSearch, locationHash)}
      aria-current={isShortcutActive(href, pathname, locationSearch, locationHash) ? "page" : undefined}>
      <span className="v3-shell-nav-ico"><Icon size={17}/></span><span className="v3-shell-nav-label">{label}</span>
    </Link>);
  const displayLabelFor = (item: { id?: string; label: string }) =>
    item.id === "dashboard" ? "워크스페이스" : item.label;
  const matches = [...sidebarNavigationItems,...shortcuts]
    .map((item) => ({ ...item, label: displayLabelFor(item as { id?: string; label: string }) }))
    .filter((item,index,list)=>list.findIndex(other=>other.href===item.href)===index &&
      (item.label+" "+item.href).toLowerCase().includes(query.trim().toLowerCase()));
  const supportingNavItems = sidebarNavigationItems.filter((item) =>
    (V3_OPERATIONS_NAV_IDS as readonly string[]).includes(item.id),
  );
  const strategyNavItems = sidebarNavigationItems.filter((item) =>
    (V3_STRATEGY_NAV_IDS as readonly string[]).includes(item.id),
  );
  const mobilePrimaryItems = V3_MOBILE_PRIMARY_NAV_IDS.map((id) =>
    sidebarNavigationItems.find((item) => item.id === id),
  ).filter((item): item is ShellNavigationItem => item != null);
  const agentDeskItem = sidebarNavigationItems.find((item) => item.id === "ai-desk");

  useEffect(() => {
    if (previousPathnameRef.current === pathname) return;
    previousPathnameRef.current = pathname;
    if (!menuOpen) return;
    const closeFrame = window.requestAnimationFrame(() => {
      setMenuOpen(false);
      fullMenuTriggerRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(closeFrame);
  }, [menuOpen, pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    mobileDrawerRef.current
      ?.querySelector<HTMLElement>('a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])')
      ?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
        window.requestAnimationFrame(() => fullMenuTriggerRef.current?.focus());
        return;
      }
      if (event.key !== "Tab") return;
      const drawer = mobileDrawerRef.current;
      if (!drawer) return;
      const focusable = Array.from(drawer.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        drawer.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && (document.activeElement === first || !drawer.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !drawer.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  return (
    <>
      <dialog className="studio-picker" ref={palette} aria-label="메뉴 검색" onClose={()=>setQuery("")}>
        <form method="dialog"><button type="submit">닫기</button></form>
        <input aria-label="이동할 메뉴" placeholder="메뉴 검색" value={query} onChange={e=>setQuery(e.target.value)} autoFocus
          onKeyDown={event=>{
            if (event.nativeEvent.isComposing) return;
            const first=palette.current?.querySelector("a");
            if(event.key==="Enter") first?.click();
            if(event.key==="ArrowDown"){event.preventDefault();first?.focus();}
          }} />
        {!matches.length && <p role="status">일치하는 메뉴가 없습니다. 다른 검색어를 입력하세요.</p>}
        {matches.map(item=>
          <Link key={item.href} href={item.href} prefetch={true} onClick={()=>palette.current?.close()}>{item.label}</Link>)}
      </dialog>
      <aside className="rextora-desktop-sidebar v3-shell-sidebar sticky top-0 hidden h-screen min-[1180px]:flex">
        <header className="rextora-sidebar-identity rextora-sidebar-region v3-shell-brand">
          <Link
            href="/dashboard"
            prefetch={true}
            className="rextora-sidebar-brand-link"
            aria-label="Rextora 워크스페이스"
          >
            <Image
              className="rextora-brand-full-logo"
              src="/brand/rextora-v2-horizontal.svg"
              alt="Rextora"
              width={460}
              height={128}
              priority
              unoptimized
            />
            <Image
              className="rextora-brand-compact-icon"
              src="/brand/rextora-v2-mark.svg"
              alt="Rextora"
              width={114}
              height={114}
              priority
              unoptimized
            />
          </Link>
        </header>



        <button type="button" className="studio-search v5-find" onClick={()=>palette.current?.showModal()}>
          <Search size={16}/> 화면과 기능 검색 <kbd>⌘ K</kbd>
        </button>
        <nav
          aria-label="주요 메뉴"
          className="rextora-sidebar-nav"
          data-testid="main-nav"
          data-navigation-group={sidebarNavigationGroups[0]?.id}
        >
          <div className="studio-start">
            <p className="rextora-sidebar-section-label">시작</p>
            {sidebarNavigationItems.filter(item=>item.id==="dashboard").map(item=><SidebarNavLink key={item.id} item={item} pathname={pathname} variant="desktop" />)}
          </div>
          {agentDeskItem ? (
            <section
              className="rextora-sidebar-agent-entry"
              data-testid="sidebar-ai-desk-nav"
              aria-label="AI Desk"
            >
              <SidebarNavLink
                item={agentDeskItem}
                pathname={pathname}
                variant="desktop"
              />
            </section>
          ) : null}
          <section
            className="rextora-sidebar-lifecycle"
            data-testid="sidebar-lifecycle-nav"
            aria-label="전략 검증"
          >
            <p className="rextora-sidebar-section-label rextora-sidebar-section-label--pipeline">
              연구
            </p>
            <LifecycleNavigation variant="compact-sidebar" researchOnly />
            {links(0,4)}
          </section>

          <section
            className="rextora-sidebar-supporting"
            data-testid="sidebar-supporting-nav"
            aria-label="운영"
          >
            <p className="rextora-sidebar-section-label">운영</p>
            <div className="rextora-sidebar-supporting-links">
              {[...strategyNavItems.filter(item=>item.id==="paper-trading"||item.id==="live-trading"),...supportingNavItems.filter(item=>item.id==="scalp-arena"),...supportingNavItems.filter(item=>item.id==="risk")].map((item) => (
                <SidebarNavLink
                  key={item.href}
                  item={item}
                  pathname={pathname}
                  variant="desktop"
                />
              ))}
              {links(4,6)}
              <p className="rextora-sidebar-section-label">서비스</p>
              {links(6,11)}
            </div>
          </section>
        </nav>

        <div className="v3-shell-sidebar-pinned" aria-label="관리">
          {supportingNavItems.filter(item=>item.id==="settings"||item.id==="admin-users").map(item=>
            <SidebarNavLink
              key={item.id}
              item={item}
              pathname={item.id === "settings" && locationHash === "#exchange" ? "/__exchange_active__" : pathname}
              variant="desktop"
            />)}
        </div>

        <footer className="rextora-sidebar-footer v3-shell-account-wrap">
          <AuthIdentity />
        </footer>
      </aside>

      <div className="rextora-mobile-header v3-shell-compact-top sticky top-0 z-40 min-[1180px]:hidden">
        <div className="v3-shell-compact-top-row">
          <Link
            href="/dashboard"
            prefetch={true}
            className="v3-shell-compact-brand flex min-h-11 items-center"
            aria-label="Rextora 워크스페이스"
          >
            <Image
              src="/brand/rextora-v2-mark.svg"
              alt="Rextora"
              width={119}
              height={105}
              className="rextora-mobile-brand-mark"
              priority
              unoptimized
            />
          </Link>
          <button className="studio-search" aria-label="메뉴 검색" onClick={()=>palette.current?.showModal()}><Search size={18}/></button>
          <div className="v3-shell-compact-mode">
            <ModeBadge readOnlyMode={pathname === "/results/safe-read"} suppressRefresh={resultsPath} />
          </div>
        </div>
      </div>

      {menuOpen ? (
        <button
          type="button"
          className="v3-shell-menu-backdrop"
          aria-label="메뉴 닫기"
          onClick={() => setMenuOpen(false)}
        />
      ) : null}

      <aside
        ref={mobileDrawerRef}
        id="rextora-mobile-drawer"
        className="v3-shell-mobile-drawer"
        data-testid="mobile-nav"
        data-open={menuOpen ? "true" : "false"}
        role="dialog"
        aria-modal="true"
        aria-label="전체 메뉴"
        data-navigation-group={sidebarNavigationGroups[0]?.id}
        hidden={!menuOpen}
      >
        <header className="v3-shell-mobile-drawer-brand">
          <Link
            href="/dashboard"
            prefetch={true}
            className="rextora-sidebar-brand-link"
            aria-label="Rextora 워크스페이스"
            onClick={() => setMenuOpen(false)}
          >
            <Image
              src="/brand/rextora-v2-horizontal.svg"
              alt="Rextora"
              width={460}
              height={128}
              className="v3-shell-mobile-drawer-logo"
              unoptimized
            />
          </Link>
        </header>
        <section className="v3-shell-mode-card v3-shell-mobile-drawer-mode" aria-label="현재 거래 모드">
          <div className="rextora-sidebar-mode-row">
            <span className="rextora-sidebar-mode-label">{OPERATOR_LABEL.currentMode}</span>
            <ModeBadge readOnlyMode={pathname === "/results/safe-read"} suppressRefresh={resultsPath} />
          </div>
        </section>
        <nav aria-label="전체 메뉴">
          {agentDeskItem ? (
            <section
              className="rextora-sidebar-agent-entry rextora-sidebar-agent-entry--mobile"
              data-testid="mobile-ai-desk-nav"
              aria-label="AI Desk"
            >
              <SidebarNavLink
                item={agentDeskItem}
                pathname={pathname}
                variant="mobile"
                onNavigate={() => {
                  setMenuOpen(false);
                  window.requestAnimationFrame(() => fullMenuTriggerRef.current?.focus());
                }}
              />
            </section>
          ) : null}
          <div className="v3-shell-mobile-drawer-nav">
            <section aria-label="전략 검증">
              <p className="rextora-sidebar-section-label">전략 검증</p>
              <div className="rextora-sidebar-supporting-links">
                {links(0,4)}
                {strategyNavItems.map((item) => (
                  <SidebarNavLink
                    key={item.href}
                    item={item}
                    pathname={pathname}
                    variant="mobile"
                    onNavigate={() => {
                      setMenuOpen(false);
                      window.requestAnimationFrame(() => fullMenuTriggerRef.current?.focus());
                    }}
                  />
                ))}
              </div>
            </section>
            <section aria-label="운영">
              <p className="rextora-sidebar-section-label">운영</p>
              <div className="rextora-sidebar-supporting-links">
                {links(4,11)}
                {supportingNavItems.map((item) => (
                  <SidebarNavLink
                    key={item.href}
                    item={item}
                    pathname={pathname}
                    variant="mobile"
                    onNavigate={() => {
                      setMenuOpen(false);
                      window.requestAnimationFrame(() => fullMenuTriggerRef.current?.focus());
                    }}
                  />
                ))}
              </div>
            </section>
          </div>
        </nav>
        <footer className="v3-shell-mobile-drawer-footer">
          <AuthIdentity />
        </footer>
      </aside>

      <nav
        className="v3-shell-bottom-nav"
        aria-label="주요 이동"
        data-testid="shell-bottom-nav"
        data-drawer-open={menuOpen ? "true" : "false"}
      >
        {mobilePrimaryItems.map((item) => (
          <SidebarNavLink
            key={item.href}
            item={item}
            pathname={pathname}
            variant="bottom"
            shortLabel={item.id === "strategy-search" ? "탐색" : item.label}
          />
        ))}
        <button
          type="button"
          ref={fullMenuTriggerRef}
          className={`v3-shell-bottom-link${menuOpen ? " is-active" : ""}`}
          data-testid="shell-full-menu-open"
          aria-label="전체 메뉴"
          aria-expanded={menuOpen}
          aria-controls="rextora-mobile-drawer"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span className="v3-shell-bottom-ico" aria-hidden="true">
            <NavIcon id="menu" size={16} />
          </span>
          전체 메뉴
        </button>
      </nav>
    </>
  );
}
