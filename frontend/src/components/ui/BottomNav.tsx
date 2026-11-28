import { CalendarCheck2, MapPinned, Utensils } from "lucide-react";

export type NavTab = "today" | "room" | "copilot";

interface BottomNavProps {
  active: NavTab;
  onChange: (tab: NavTab) => void;
}

const ITEMS: { id: NavTab; label: string; Icon: typeof CalendarCheck2 }[] = [
  { id: "today", label: "Today", Icon: CalendarCheck2 },
  { id: "room", label: "Room Map", Icon: MapPinned },
  { id: "copilot", label: "Kitchen & Ask", Icon: Utensils },
];

export function BottomNav({ active, onChange }: BottomNavProps) {
  return (
    <nav
      aria-label="Primary"
      className="fixed bottom-0 left-0 right-0 z-30 border-t border-[#E4E1D8] bg-[#FFFFFF]/95 pb-[env(safe-area-inset-bottom)]"
    >
      <div className="mx-auto flex max-w-lg items-center justify-around px-2 py-1.5">
        {ITEMS.map(({ id, label, Icon }) => {
          const isActive = active === id;
          return (
            <button
              key={id}
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => onChange(id)}
              className={`flex min-h-12 min-w-[92px] flex-col items-center justify-center gap-1 rounded-xl px-3 py-1.5 text-[13px] font-semibold transition-colors cursor-pointer ${
                isActive
                  ? "bg-[#E7F2F4] text-[#0F5C6E]"
                  : "text-[#4C5953] hover:bg-[#F6F5F0]"
              }`}
            >
              <Icon className="h-5 w-5" strokeWidth={isActive ? 2.4 : 2} />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
