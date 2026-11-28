import { useEffect, useRef } from "react";

interface RoomHeatmapCanvasProps {
  grid: string[][];
  ageOfAir: number[][];
  purifierXy: [number, number] | null;
  optimalXy: [number, number];
  onSelectCell?: (row: number, col: number) => void;
}

const RAMP: [number, number, number][] = [
  [203, 239, 219], // Fresh air (soft mint)
  [238, 246, 218], // Comfortable
  [249, 222, 192], // Warm / stuffy
  [242, 175, 162], // Trapped / still air
];

function sampleColor(t: number): [number, number, number] {
  const scaled = Math.min(1, Math.max(0, t)) * (RAMP.length - 1);
  const idx = Math.min(RAMP.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const a = RAMP[idx];
  const b = RAMP[idx + 1];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

export function RoomHeatmapCanvas({
  grid,
  ageOfAir,
  purifierXy,
  optimalXy,
  onSelectCell,
}: RoomHeatmapCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || grid.length !== 20 || ageOfAir.length !== 20) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const size = 320;
    const cell = size / 20;
    ctx.clearRect(0, 0, size, size);

    const flat = ageOfAir.flat();
    const minTau = Math.min(...flat);
    const maxTau = Math.max(...flat, minTau + 1);

    // 1. Smooth bilinear scalar interpolation for interior air quality (eliminates blocky grid)
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      const gy = Math.min(18.999, Math.max(0, (y / size) * 20 - 0.5));
      const r0 = Math.floor(gy);
      const r1 = Math.min(19, r0 + 1);
      const fy = gy - r0;
      for (let x = 0; x < size; x++) {
        const gx = Math.min(18.999, Math.max(0, (x / size) * 20 - 0.5));
        const c0 = Math.floor(gx);
        const c1 = Math.min(19, c0 + 1);
        const fx = gx - c0;

        const v00 = ageOfAir[r0][c0];
        const v10 = ageOfAir[r0][c1];
        const v01 = ageOfAir[r1][c0];
        const v11 = ageOfAir[r1][c1];
        const tau =
          v00 * (1 - fx) * (1 - fy) +
          v10 * fx * (1 - fy) +
          v01 * (1 - fx) * fy +
          v11 * fx * fy;

        const t = (tau - minTau) / (maxTau - minTau);
        const [r, g, b] = sampleColor(t);
        const p = (y * size + x) * 4;
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // 2. Architectural layer drawn crisp on top: walls, windows, doors (with swing arc), furniture
    for (let r = 0; r < 20; r++) {
      for (let c = 0; c < 20; c++) {
        const kind = grid[r][c];
        const x = c * cell;
        const y = r * cell;
        if (kind === "WALL") {
          ctx.fillStyle = "#24312C";
          ctx.fillRect(x, y, cell + 0.5, cell + 0.5);
        } else if (kind === "WINDOW") {
          ctx.fillStyle = "#DDF0F4";
          ctx.fillRect(x, y, cell + 0.5, cell + 0.5);
          ctx.fillStyle = "#2D829B";
          if (r === 0 || r === 19) {
            ctx.fillRect(x, y + cell * 0.3, cell + 0.5, cell * 0.4);
          } else {
            ctx.fillRect(x + cell * 0.3, y, cell * 0.4, cell + 0.5);
          }
        } else if (kind === "DOOR") {
          ctx.fillStyle = "#8B6F47";
          ctx.fillRect(x, y, cell + 0.5, cell + 0.5);
        } else if (kind === "OBSTACLE") {
          ctx.fillStyle = "#DDD9CE";
          ctx.fillRect(x, y, cell + 0.5, cell + 0.5);
          ctx.strokeStyle = "#A9A395";
          ctx.lineWidth = 0.8;
          ctx.strokeRect(x + 0.4, y + 0.4, cell - 0.8, cell - 0.8);
        } else if (kind === "HEAT") {
          ctx.fillStyle = "#D95D39";
          ctx.fillRect(x, y, cell + 0.5, cell + 0.5);
        }
      }
    }

    // 3. Subtle airflow wave rings around purifier to show circulation direction
    if (purifierXy) {
      const [pr, pc] = purifierXy;
      const px = pc * cell + cell / 2;
      const py = pr * cell + cell / 2;
      ctx.save();
      ctx.strokeStyle = "rgba(15, 92, 110, 0.28)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      [cell * 1.8, cell * 3.1].forEach((rad) => {
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.stroke();
      });
      ctx.restore();
    }

    // 4. Optimal spot badge (★)
    const [or, oc] = optimalXy;
    const ox = oc * cell + cell / 2;
    const oy = or * cell + cell / 2;
    ctx.fillStyle = "#FFFFFF";
    ctx.beginPath();
    ctx.arc(ox, oy, cell * 0.72, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#1C7C54";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = "#1C7C54";
    ctx.font = "bold 12px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("★", ox, oy + 0.5);

    // 5. Current purifier badge (P)
    if (purifierXy) {
      const [pr, pc] = purifierXy;
      const px = pc * cell + cell / 2;
      const py = pr * cell + cell / 2;
      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(px, py, cell * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#0F5C6E";
      ctx.beginPath();
      ctx.arc(px, py, cell * 0.58, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "bold 10px sans-serif";
      ctx.fillText("P", px, py + 0.5);
    }
  }, [grid, ageOfAir, purifierXy, optimalXy]);

  const handleTap = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onSelectCell || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const col = Math.min(19, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * 20)));
    const row = Math.min(19, Math.max(0, Math.floor(((e.clientY - rect.top) / rect.height) * 20)));
    if (grid[row]?.[col] === "FREE" || grid[row]?.[col] === "PURIFIER") {
      onSelectCell(row, col);
    }
  };

  return (
    <div className="flex flex-col items-center">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#0F5C6E]">
        North (Photo 1)
      </div>
      <div className="flex w-full items-center justify-center gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#62706A] [writing-mode:vertical-rl] rotate-180">
          West (Photo 4)
        </span>
        <div className="aspect-square w-full max-w-[320px] overflow-hidden rounded-2xl border border-[#D4D0C5] bg-[#F8FAF8]">
          <canvas
            ref={canvasRef}
            width={320}
            height={320}
            onClick={handleTap}
            className="h-full w-full cursor-pointer touch-manipulation"
            aria-label="Interactive 2D room airflow and purifier placement map"
          />
        </div>
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[#62706A] [writing-mode:vertical-rl]">
          East (Photo 2)
        </span>
      </div>
      <div className="mt-1 text-[11px] font-semibold uppercase tracking-wider text-[#62706A]">
        South (Photo 3)
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1.5 text-[13px] text-[#4C5953]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full bg-[#0F5C6E]" /> Purifier (P)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full border-2 border-[#1C7C54]" /> Best Spot (★)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-[#2D829B]" /> Window
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-[#8B6F47]" /> Door
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-[#DDD9CE] border border-[#A9A395]" /> Furniture
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-[#CBEFDB]" /> Fresh Air
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-[#F2AFA2]" /> Trapped / Still Air
        </span>
      </div>
    </div>
  );
}
