import type { ReactNode } from "react";

interface PageHeaderProps {
  icon: ReactNode;
  title: string;
  accent?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ icon, title, accent, subtitle, actions }: PageHeaderProps) {
  return (
    <header className="rounded-2xl border border-[#D8EAEF] bg-[#FFFFFF] px-4 py-3.5 shadow-[0_2px_12px_rgba(15,92,110,0.06)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E7F2F4] text-[#0F5C6E]">
            {icon}
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-[24px] sm:text-[26px] font-bold tracking-tight text-[#0F5C6E] truncate">
              {title}
              {accent && <span className="text-[#1C7C54]"> {accent}</span>}
            </h1>
            {subtitle && <div className="mt-0.5 text-[13.5px] font-medium text-[#4C5953]">{subtitle}</div>}
          </div>
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
