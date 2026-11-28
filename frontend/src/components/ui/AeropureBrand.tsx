interface AeropureBrandProps {
  size?: "md" | "lg";
}

/**
 * Custom Aeropure brand mark & two-tone wordmark (solid palette colors, zero gradients or black).
 * Emblem combines a protective home roofline (#0F5C6E) with a clean-air breeze & leaf curve (#1C7C54).
 */
export function AeropureBrand({ size = "lg" }: AeropureBrandProps) {
  const iconDim = size === "lg" ? "h-11 w-11" : "h-9 w-9";
  const textCls = size === "lg" ? "text-[34px]" : "text-2xl";

  return (
    <div className="inline-flex items-center gap-3">
      <svg
        viewBox="0 0 48 48"
        fill="none"
        className={`${iconDim} shrink-0`}
        aria-hidden="true"
      >
        <rect x="2" y="2" width="44" height="44" rx="13" fill="#E7F2F4" stroke="#C5DDE2" strokeWidth="1.5" />
        {/* Protective home / shelter arch */}
        <path
          d="M11 23L24 12L37 23"
          stroke="#0F5C6E"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Clean air breeze stream */}
        <path
          d="M13 28.5C17.5 28.5 19.5 24 24.5 24C28 24 30.5 26 30.5 28.5C30.5 31 28.5 32.5 25.5 32.5H16"
          stroke="#0F5C6E"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
        {/* Fresh canopy leaf / pure air accent */}
        <path
          d="M20 36.5H31.5C34.5 36.5 36.5 34.5 36.5 31.5C36.5 29.5 35 28 33 28"
          stroke="#1C7C54"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
        <circle cx="34.5" cy="17.5" r="2.5" fill="#1C7C54" />
      </svg>

      <h1
        aria-label="Aeropure"
        className={`font-display ${textCls} font-bold tracking-[-0.03em] leading-none`}
      >
        <span className="text-[#0F5C6E]" aria-hidden="true">Aero</span>
        <span className="text-[#1C7C54]" aria-hidden="true">pure</span>
      </h1>
    </div>
  );
}
