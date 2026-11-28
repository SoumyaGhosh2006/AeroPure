export function RoomPanTutorial() {
  return (
    <div className="rounded-2xl border border-[#D8EAEF] bg-[#F4F9FA] p-4">
      <div className="grid grid-cols-1 items-center gap-4 sm:grid-cols-[180px_1fr]">
        {/* Animated 4-Wall Wide-Angle Compass Illustration */}
        <div className="flex flex-col items-center justify-center rounded-xl border border-[#DCE7E4] bg-white px-3 py-2.5">
          <svg
            viewBox="0 0 180 116"
            className="h-24 w-full max-w-[172px]"
            role="img"
            aria-label="Animation showing a 0.6x wide-angle camera turning North, East, South, and West"
          >
            {/* Room outline */}
            <rect
              x="36"
              y="18"
              width="108"
              height="80"
              rx="6"
              fill="#F8FAF8"
              stroke="#C9D6D2"
              strokeWidth="2"
            />
            {/* Compass Labels */}
            <text x="90" y="12" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#0F5C6E">
              1. NORTH
            </text>
            <text x="159" y="61" textAnchor="middle" fontSize="9" fontWeight="700" fill="#4C5953">
              2. E
            </text>
            <text x="90" y="111" textAnchor="middle" fontSize="9" fontWeight="700" fill="#4C5953">
              3. SOUTH
            </text>
            <text x="21" y="61" textAnchor="middle" fontSize="9" fontWeight="700" fill="#4C5953">
              4. W
            </text>

            {/* Rotating 0.6x wide-angle cone */}
            <g className="animate-compass-turn">
              <path d="M90 58 L62 21 L118 21 Z" fill="#0F5C6E" opacity="0.16" />
              <path
                d="M90 58 L62 21 M90 58 L118 21"
                stroke="#0F5C6E"
                strokeWidth="1.4"
                strokeDasharray="3 2"
                opacity="0.7"
              />
              <rect x="82" y="51" width="16" height="14" rx="3" fill="#17221E" />
              <circle cx="90" cy="56" r="2.2" fill="#E7F2F4" />
            </g>
          </svg>
          <span className="mt-1 text-[11px] font-semibold text-[#0F5C6E]">
            0.6x wide camera · N → E → S → W
          </span>
        </div>

        {/* Clear step-by-step guidance */}
        <div className="space-y-1.5 text-[13.5px] text-[#2F3E38]">
          <p className="font-semibold text-[#17221E]">How to take 3–4 clear wall photos</p>
          <ul className="space-y-1 text-[#4C5953]">
            <li>1. Turn on your phone&apos;s <strong>0.6x wide-angle camera</strong> so each wall and corner fits.</li>
            <li>2. Face <strong>North</strong> first, then <strong>East</strong>, <strong>South</strong>, and <strong>West</strong> (3–4 photos).</li>
            <li>3. Keep the room bright and steady — <strong>clearer photos give a much better map</strong>.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
