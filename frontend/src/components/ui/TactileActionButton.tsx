import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";

interface TactileActionButtonProps {
  checked: boolean;
  label?: string;
  doneLabel?: string;
  impactFloatText?: string;
  onToggle: (nextChecked: boolean) => Promise<void> | void;
}

export function TactileActionButton({
  checked,
  label = "Mark Done",
  doneLabel = "Completed",
  impactFloatText,
  onToggle,
}: TactileActionButtonProps) {
  const [busy, setBusy] = useState(false);
  const [showFloat, setShowFloat] = useState(false);

  useEffect(() => {
    if (!showFloat) return;
    const t = setTimeout(() => setShowFloat(false), 1800);
    return () => clearTimeout(t);
  }, [showFloat]);

  const handlePress = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!checked && typeof navigator !== "undefined" && "vibrate" in navigator) {
        navigator.vibrate(12);
      }
      await onToggle(!checked);
      if (!checked && impactFloatText) {
        setShowFloat(true);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative inline-flex items-center">
      <AnimatePresence>
        {showFloat && impactFloatText && (
          <motion.span
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: -22 }}
            exit={{ opacity: 0, y: -30 }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-none absolute -top-2 right-0 whitespace-nowrap rounded-full bg-[#1C7C54] px-2.5 py-0.5 text-xs font-semibold text-white tabular-nums"
          >
            {impactFloatText}
          </motion.span>
        )}
      </AnimatePresence>

      <motion.button
        type="button"
        aria-pressed={checked}
        disabled={busy}
        whileTap={{ scale: 0.96 }}
        transition={{ type: "spring", stiffness: 420, damping: 26 }}
        onClick={handlePress}
        className={`inline-flex min-h-12 items-center gap-2.5 rounded-xl px-4 py-2.5 text-[15px] font-semibold transition-colors duration-200 cursor-pointer ${
          checked
            ? "bg-[#E7F5EE] text-[#145B3D] border border-[#B4DFCA]"
            : "bg-[#0F5C6E] text-white hover:bg-[#0B4958]"
        }`}
      >
        <span
          className={`flex h-6 w-6 items-center justify-center rounded-md border transition-colors ${
            checked ? "border-[#1C7C54] bg-[#1C7C54] text-white" : "border-white/50 bg-white/10 text-transparent"
          }`}
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <motion.path
              d="M20 6L9 17l-5-5"
              initial={false}
              animate={{ pathLength: checked ? 1 : 0, opacity: checked ? 1 : 0 }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            />
          </svg>
        </span>
        <span>{checked ? doneLabel : label}</span>
      </motion.button>
    </div>
  );
}
