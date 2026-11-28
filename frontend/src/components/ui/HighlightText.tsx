import type { ReactNode } from "react";

interface HighlightTextProps {
  children: ReactNode;
  tone?: "safe" | "warn" | "severe" | "neutral";
}

const TONE_MAP = {
  safe: "bg-[#E7F5EE] text-[#145B3D]",
  warn: "bg-[#FDF1E3] text-[#9A4D0A]",
  severe: "bg-[#FCECE9] text-[#8F2A1B]",
  neutral: "bg-[#ECEAE2] text-[#17221E]",
};

export function HighlightText({ children, tone = "safe" }: HighlightTextProps) {
  return (
    <span
      className={`inline-block rounded-md px-1.5 py-0.5 font-bold tabular-nums text-[1.05em] leading-snug ${TONE_MAP[tone]}`}
    >
      {children}
    </span>
  );
}
