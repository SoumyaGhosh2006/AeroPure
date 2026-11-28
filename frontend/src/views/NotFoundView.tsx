export function NotFoundView({ onGoHome }: { onGoHome: () => void }) {
  return (
    <div className="mx-auto max-w-lg px-4 py-16 text-center">
      <h1 className="font-display text-3xl font-bold text-[#17221E]">Page not found</h1>
      <p className="mt-2 text-[16px] text-[#4C5953]">Let&apos;s take you back to today&apos;s air quality plan.</p>
      <button
        type="button"
        onClick={onGoHome}
        className="mt-6 min-h-12 rounded-xl bg-[#0F5C6E] px-6 py-3 text-[16px] font-semibold text-white cursor-pointer"
      >
        Back to Today
      </button>
    </div>
  );
}
