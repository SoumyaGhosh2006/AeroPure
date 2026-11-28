import { useEffect, useState } from "react";

interface AeropureLoaderProps {
  messages?: string[];
  intervalMs?: number;
  fullScreen?: boolean;
  compact?: boolean;
}

export function AeropureLoader({
  messages,
  intervalMs = 2600,
  fullScreen = false,
  compact = false,
}: AeropureLoaderProps) {
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    if (!messages || messages.length <= 1) return;
    setIdx(0);
    const id = window.setInterval(() => {
      setIdx((prev) => (prev + 1) % messages.length);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [messages, intervalMs]);

  const wrapperClass = fullScreen
    ? "min-h-screen bg-[#F6F5F0] flex flex-col items-center justify-center px-6 text-center"
    : compact
      ? "flex flex-col items-center justify-center py-6 px-4 text-center"
      : "flex min-h-[260px] flex-col items-center justify-center px-4 py-12 text-center";

  const currentMsg = messages && messages.length > 0 ? messages[idx % messages.length] : null;

  return (
    <div role="status" aria-live="polite" aria-busy="true" className={wrapperClass}>
      <div
        className="h-11 w-11 rounded-full border-[3.5px] border-[#D8EAEF] border-t-[#0F5C6E] animate-spin"
        aria-hidden="true"
      />
      {currentMsg ? (
        <p className="mt-4 max-w-xs text-[15px] font-medium text-[#0F5C6E] transition-opacity duration-300">
          {currentMsg}
        </p>
      ) : (
        <span className="sr-only">Loading</span>
      )}
    </div>
  );
}
