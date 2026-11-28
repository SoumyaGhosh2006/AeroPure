interface CurvePoint {
  hour: number;
  pm25_plan: number;
  pm25_unsealed: number;
  co2_plan: number;
  co2_sealed: number;
}

export function DualCurveChart({ data }: { data: CurvePoint[] }) {
  if (!data.length) return null;

  const W = 340;
  const H = 160;
  const pad = 18;
  const maxCo2 = Math.max(1800, ...data.map((d) => d.co2_sealed));
  const maxPm = Math.max(250, ...data.map((d) => d.pm25_unsealed));

  const toX = (h: number) => pad + (h / 23) * (W - pad * 2);
  const toYCo2 = (v: number) => H - pad - (v / maxCo2) * (H - pad * 2);
  const toYPm = (v: number) => H - pad - (v / maxPm) * (H - pad * 2);

  const pathFor = (pts: [number, number][]) =>
    pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

  const co2SealedPath = pathFor(data.map((d) => [toX(d.hour), toYCo2(d.co2_sealed)]));
  const co2PlanPath = pathFor(data.map((d) => [toX(d.hour), toYCo2(d.co2_plan)]));
  const pmPlanPath = pathFor(data.map((d) => [toX(d.hour), toYPm(d.pm25_plan)]));

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full overflow-visible" role="img" aria-label="24-hour CO2 and PM2.5 simulation">
        <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} stroke="#E4E1D8" strokeWidth="1" />
        <path d={co2SealedPath} fill="none" stroke="#C76713" strokeWidth="2" strokeDasharray="4 4" />
        <path d={co2PlanPath} fill="none" stroke="#1C7C54" strokeWidth="2.5" />
        <path d={pmPlanPath} fill="none" stroke="#0F5C6E" strokeWidth="2.5" />
        <text x={pad} y={H - 3} fontSize="11" fill="#4C5953">00:00</text>
        <text x={W / 2 - 14} y={H - 3} fontSize="11" fill="#4C5953">12:00</text>
        <text x={W - pad - 28} y={H - 3} fontSize="11" fill="#4C5953">23:00</text>
      </svg>
      <div className="mt-2 flex flex-wrap gap-4 text-[13px] text-[#4C5953]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-[#1C7C54]" /> CO₂ with Flush
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 border-t-2 border-dashed border-[#C76713]" /> CO₂ if Sealed 24h
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-[#0F5C6E]" /> Indoor PM₂.₅
        </span>
      </div>
    </div>
  );
}
