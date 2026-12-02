import { Briefcase, List, Newspaper, TrendingUp } from 'lucide-react';
import type { MobileTabType } from '../store/useAppStore';

export interface MobileBottomNavProps {
  activeTab: MobileTabType;
  onChangeTab: (tab: MobileTabType) => void;
  holdingsCount: number;
  watchlistCount: number;
}

interface NavTabItem {
  id: MobileTabType;
  label: string;
  icon: typeof List;
}

const NAV_ITEMS: NavTabItem[] = [
  { id: 'watchlist', label: '自選', icon: List },
  { id: 'chart', label: '圖表', icon: TrendingUp },
  { id: 'holdings', label: '庫存', icon: Briefcase },
  { id: 'info', label: '資訊', icon: Newspaper },
];

export function MobileBottomNav({
  activeTab,
  onChangeTab,
  holdingsCount,
  watchlistCount,
}: MobileBottomNavProps) {
  return (
    <nav
      aria-label="行動端主導覽列"
      className="shrink-0 border-t border-[#E2E8F0] bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm md:hidden dark:border-[#263142] dark:bg-[#111827]/95"
    >
      <div className="grid h-14 grid-cols-4">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          const badgeCount =
            item.id === 'holdings'
              ? holdingsCount
              : item.id === 'watchlist'
                ? watchlistCount
                : 0;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex cursor-pointer flex-col items-center justify-center gap-0.5 transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB] dark:focus-visible:ring-[#38BDF8] ${
                isActive
                  ? 'text-[#2563EB] dark:text-[#38BDF8]'
                  : 'text-[#64748B] hover:text-[#0F172A] dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]'
              }`}
            >
              {/* 頂部選中指示條 */}
              <span
                aria-hidden="true"
                className={`absolute top-0 h-[2px] w-8 rounded-full transition-all duration-200 ${
                  isActive ? 'bg-[#2563EB] opacity-100 dark:bg-[#38BDF8]' : 'opacity-0'
                }`}
              />

              <div className="relative flex items-center justify-center">
                <Icon className={`h-5 w-5 ${isActive ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} />
                {item.id === 'holdings' && badgeCount > 0 && (
                  <span className="font-num absolute -top-1 -right-2.5 flex min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 py-[1px] text-[9px] leading-none font-bold text-white dark:text-[#0B1120]">
                    {badgeCount > 99 ? '99+' : badgeCount}
                  </span>
                )}
                {item.id === 'watchlist' && badgeCount > 0 && (
                  <span className="font-num absolute -top-1 -right-3 flex min-w-[16px] items-center justify-center rounded-full bg-[#E2E8F0] px-1 py-[1px] text-[9px] leading-none font-semibold text-[#475569] dark:bg-[#1E293B] dark:text-[#94A3B8]">
                    {badgeCount > 99 ? '99+' : badgeCount}
                  </span>
                )}
              </div>

              <span className={`text-[11px] leading-tight ${isActive ? 'font-semibold' : 'font-medium'}`}>
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
