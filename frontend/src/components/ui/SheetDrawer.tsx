import type { ReactNode } from "react";
import { Drawer } from "vaul";

interface SheetDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
}

export function SheetDrawer({ open, onOpenChange, title, description, children }: SheetDrawerProps) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-[#17221E]/40" />
        <Drawer.Content className="fixed bottom-0 left-0 right-0 z-50 mx-auto flex max-h-[88vh] max-w-lg flex-col rounded-t-3xl border-t border-[#E4E1D8] bg-[#FFFFFF] focus:outline-none">
          <div className="mx-auto my-3 h-1.5 w-12 shrink-0 rounded-full bg-[#D5D1C7]" />
          <div className="overflow-y-auto px-5 pb-8 pt-1">
            <Drawer.Title className="font-display text-xl font-semibold text-[#17221E]">
              {title}
            </Drawer.Title>
            {description && (
              <Drawer.Description className="mt-1 text-[15px] text-[#4C5953]">
                {description}
              </Drawer.Description>
            )}
            <div className="mt-4">{children}</div>
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
