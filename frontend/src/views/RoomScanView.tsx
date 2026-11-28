import { useEffect, useState } from "react";
import { Camera, Clock, HelpCircle, LayoutGrid, Plus, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { api } from "../services/api";
import { RoomHeatmapCanvas } from "../components/RoomHeatmapCanvas";
import { RoomPanTutorial } from "../components/RoomPanTutorial";
import { AeropureLoader } from "../components/ui/AeropureLoader";
import { HighlightText } from "../components/ui/HighlightText";
import { PageHeader } from "../components/ui/PageHeader";

const WALL_SLOTS = [
  { key: "north", label: "1. North", hint: "Front wall" },
  { key: "east", label: "2. East", hint: "Right wall" },
  { key: "south", label: "3. South", hint: "Back wall" },
  { key: "west", label: "4. West", hint: "Left wall" },
] as const;

const SUGGESTED_ROOMS = ["Master Bedroom", "Living Room", "Kitchen", "Bedroom 2", "Dining Room"];

interface RoomItem {
  localKey: string;
  room_id?: string;
  name: string;
  grid_20x20?: string[][];
  leaks?: any[];
  insights?: {
    source?: string;
    best_open_window?: string;
    best_open_naqi?: number;
    close_window?: string;
    close_naqi?: number;
    tips?: string[];
  };
  heatmap?: any;
  wall_photos?: { label: string; data_url: string }[];
  draftBlobs: (Blob | null)[];
  draftPreviews: (string | null)[];
  editingPhotos: boolean;
  windowOpen: boolean;
}

function hydrateRoom(r: any): RoomItem {
  const previews: (string | null)[] = [null, null, null, null];
  (r.wall_photos || []).forEach((p: { label: string; data_url: string }, i: number) => {
    const slotIdx = WALL_SLOTS.findIndex((s) => s.key === p.label);
    const idx = slotIdx >= 0 ? slotIdx : i;
    if (idx >= 0 && idx < 4) previews[idx] = p.data_url;
  });
  return {
    localKey: r.room_id || `draft_${Date.now()}`,
    room_id: r.room_id,
    name: r.name || "Master Bedroom",
    grid_20x20: r.grid_20x20,
    leaks: r.leaks,
    insights: r.insights,
    heatmap: r.heatmap,
    wall_photos: r.wall_photos || [],
    draftBlobs: [null, null, null, null],
    draftPreviews: previews,
    editingPhotos: !r.heatmap,
    windowOpen: false,
  };
}

function makeDraftRoom(index: number): RoomItem {
  return {
    localKey: `draft_${Date.now()}_${index}`,
    name: SUGGESTED_ROOMS[index % SUGGESTED_ROOMS.length],
    draftBlobs: [null, null, null, null],
    draftPreviews: [null, null, null, null],
    editingPhotos: true,
    windowOpen: false,
  };
}

async function compressImage(file: File, maxDim = 1400): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx?.drawImage(bitmap, 0, 0, w, h);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob || file), "image/jpeg", 0.85);
  });
}

export function RoomScanView() {
  const [rooms, setRooms] = useState<RoomItem[]>([makeDraftRoom(0)]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [showGuide, setShowGuide] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorByKey, setErrorByKey] = useState<Record<string, string>>({});

  useEffect(() => {
    api
      .listRooms()
      .then((res) => {
        if (res.rooms?.length) setRooms(res.rooms.map(hydrateRoom));
      })
      .catch(() => {})
      .finally(() => setInitialLoading(false));
  }, []);

  const updateRoom = (localKey: string, updater: (r: RoomItem) => RoomItem) => {
    setRooms((prev) => prev.map((r) => (r.localKey === localKey ? updater(r) : r)));
  };

  const handleAddRoom = () => {
    setRooms((prev) => [...prev, makeDraftRoom(prev.length)]);
  };

  const handleRenameBlur = async (item: RoomItem) => {
    const trimmed = item.name.trim();
    if (!item.room_id || trimmed.length < 2) return;
    try {
      await api.renameRoom(item.room_id, trimmed);
    } catch {
      // Keep local name; next scan will persist it
    }
  };

  const handleSlotFile = async (localKey: string, slotIdx: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErrorByKey((prev) => ({ ...prev, [localKey]: "" }));
    const compressed = await compressImage(file);
    const preview = URL.createObjectURL(compressed);
    updateRoom(localKey, (r) => ({
      ...r,
      draftBlobs: r.draftBlobs.map((b, i) => (i === slotIdx ? compressed : b)),
      draftPreviews: r.draftPreviews.map((p, i) => (i === slotIdx ? preview : p)),
    }));
  };

  const handleRetakePhotos = async (item: RoomItem) => {
    setErrorByKey((prev) => ({ ...prev, [item.localKey]: "" }));
    if (item.room_id) {
      try {
        await api.clearRoomPhotos(item.room_id);
      } catch {
        // Proceed clearing local previews so user can retake
      }
    }
    updateRoom(item.localKey, (r) => ({
      ...r,
      wall_photos: [],
      draftBlobs: [null, null, null, null],
      draftPreviews: [null, null, null, null],
      editingPhotos: true,
    }));
  };

  const handleDeleteRoom = async (item: RoomItem) => {
    setErrorByKey((prev) => ({ ...prev, [item.localKey]: "" }));
    if (item.room_id) {
      try {
        await api.deleteRoom(item.room_id);
      } catch (err) {
        setErrorByKey((prev) => ({
          ...prev,
          [item.localKey]: err instanceof Error ? err.message : "Could not delete room.",
        }));
        return;
      }
    }
    setRooms((prev) => {
      const next = prev.filter((r) => r.localKey !== item.localKey);
      return next.length ? next : [makeDraftRoom(0)];
    });
  };

  const handleScanRoom = async (item: RoomItem) => {
    const uploads = WALL_SLOTS.map((slot, i) => ({ slot, blob: item.draftBlobs[i] })).filter(
      (x): x is { slot: (typeof WALL_SLOTS)[number]; blob: Blob } => Boolean(x.blob)
    );
    if (!uploads.length) {
      setErrorByKey((prev) => ({ ...prev, [item.localKey]: "Please add at least 1 photo first." }));
      return;
    }
    setBusyKey(item.localKey);
    setErrorByKey((prev) => ({ ...prev, [item.localKey]: "" }));
    try {
      const fd = new FormData();
      fd.append("room_name", item.name.trim() || "Bedroom");
      fd.append("occupants_sleeping", "2");
      if (item.room_id) fd.append("room_id", item.room_id);
      fd.append("wall_labels", uploads.map((u) => u.slot.key).join(","));
      uploads.forEach((u) => fd.append("files", u.blob, `${u.slot.key}.jpg`));
      const scanned = await api.scanRoom(fd);
      updateRoom(item.localKey, () => hydrateRoom(scanned));
    } catch (err) {
      setErrorByKey((prev) => ({
        ...prev,
        [item.localKey]: err instanceof Error ? err.message : "Could not scan room.",
      }));
    } finally {
      setBusyKey(null);
    }
  };

  const handleMove = async (item: RoomItem, row: number, col: number, nextWindowOpen = item.windowOpen) => {
    if (!item.room_id) return;
    const res = await api.simulateMove(item.room_id, {
      purifier_x: row,
      purifier_y: col,
      sealing_applied: true,
      is_window_open: nextWindowOpen,
    });
    updateRoom(item.localKey, (r) => ({ ...r, windowOpen: nextWindowOpen, heatmap: res.heatmap }));
  };

  if (initialLoading) {
    return <AeropureLoader />;
  }

  return (
    <div className="space-y-4 pb-6">
      <PageHeader
        icon={<LayoutGrid className="h-5 w-5" />}
        title="Room"
        accent="Map"
        subtitle="Add rooms and scan 4 walls for airflow & daily care"
        actions={
          <>
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#D8EAEF] bg-[#F4F9FA] px-3 py-2 text-[13px] font-semibold text-[#0F5C6E] hover:bg-[#E7F2F4] cursor-pointer"
            >
              <HelpCircle className="h-4 w-4" />
              {showGuide ? "Hide Guide" : "Photo Guide"}
            </button>
            <button
              type="button"
              onClick={handleAddRoom}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#0F5C6E] px-3.5 py-2 text-[14px] font-semibold text-white hover:bg-[#0B4958] cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Add Room
            </button>
          </>
        }
      />

      {showGuide && <RoomPanTutorial />}

      {rooms.map((item) => {
        const scanning = busyKey === item.localKey;
        const hasNewUploads = item.draftBlobs.some(Boolean);
        const visiblePreviews = WALL_SLOTS.map((slot, i) => ({
          slot,
          src: item.draftPreviews[i],
        })).filter((x): x is { slot: (typeof WALL_SLOTS)[number]; src: string } => Boolean(x.src));
        const hm = item.heatmap;

        return (
          <section key={item.localKey} className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-5 space-y-4">
            {/* Room Header: Name + Retake + Delete */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={item.name}
                onChange={(e) => updateRoom(item.localKey, (r) => ({ ...r, name: e.target.value }))}
                onBlur={() => handleRenameBlur(item)}
                aria-label="Room name"
                className="min-h-11 flex-1 min-w-[150px] rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-3.5 text-[16px] font-semibold text-[#17221E]"
              />
              {visiblePreviews.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleRetakePhotos(item)}
                  disabled={scanning}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-3 py-2 text-[13px] font-semibold text-[#17221E] hover:bg-[#ECEAE2] cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                  Retake Photos
                </button>
              )}
              {(rooms.length > 1 || item.room_id) && (
                <button
                  type="button"
                  onClick={() => handleDeleteRoom(item)}
                  disabled={scanning}
                  aria-label={`Remove ${item.name}`}
                  className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[#F0C4BC] bg-[#FCECE9] px-3 text-[#8F2A1B] hover:bg-[#F9DDD7] cursor-pointer"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>

            {/* 4-Wall Photo Slots: shown when adding a new room or retaking photos */}
            {item.editingPhotos && (
              <div className="space-y-3">
                <p className="text-[13px] text-[#4C5953]">
                  Use your <strong>0.6x wide camera</strong> for North, East, South &amp; West walls — clearer photos give a better map.
                </p>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {WALL_SLOTS.map((slot, idx) => {
                    const preview = item.draftPreviews[idx];
                    return (
                      <label
                        key={slot.key}
                        className="relative flex h-24 cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-2xl border border-dashed border-[#B9C5C0] bg-[#F8FAF9] px-2 text-center hover:border-[#0F5C6E] hover:bg-[#E7F2F4]"
                      >
                        {preview ? (
                          <>
                            <img src={preview} alt={`${item.name} ${slot.label}`} className="h-full w-full object-cover" />
                            <span className="absolute left-1.5 bottom-1.5 rounded-md bg-[#17221E]/80 px-2 py-0.5 text-[11px] font-semibold text-white">
                              {slot.label}
                            </span>
                          </>
                        ) : (
                          <>
                            <Camera className="h-5 w-5 text-[#0F5C6E]" />
                            <span className="text-[13px] font-semibold text-[#17221E]">{slot.label}</span>
                            <span className="text-[11px] text-[#4C5953]">{slot.hint}</span>
                          </>
                        )}
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => handleSlotFile(item.localKey, idx, e)}
                          disabled={scanning}
                          className="hidden"
                        />
                      </label>
                    );
                  })}
                </div>

                {hasNewUploads && (
                  <button
                    type="button"
                    onClick={() => handleScanRoom(item)}
                    disabled={scanning}
                    className="w-full min-h-12 rounded-xl bg-[#0F5C6E] px-4 py-2.5 text-[15px] font-semibold text-white hover:bg-[#0B4958] cursor-pointer"
                  >
                    {scanning
                      ? "Analyzing room..."
                      : item.room_id
                        ? "Recalibrate Room Map"
                        : "Scan Room"}
                  </button>
                )}
              </div>
            )}

            {scanning && (
              <AeropureLoader
                compact
                intervalMs={3200}
                messages={[
                  "Reading details from your room photos...",
                  "Spotting windows, doors, and furniture...",
                  "Calculating room size and airflow corners...",
                  "Writing your daily window & room care tips...",
                ]}
              />
            )}

            {errorByKey[item.localKey] && (
              <p className="text-[14px] text-[#B83B28]">{errorByKey[item.localKey]}</p>
            )}

            {hm && item.grid_20x20 && (
              <div className="space-y-4 border-t border-[#E4E1D8] pt-4">
                <div className={visiblePreviews.length > 0 ? "grid grid-cols-1 gap-4 md:grid-cols-2 md:items-start" : ""}>
                  {visiblePreviews.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-[13px] font-semibold text-[#4C5953]">Saved Room Photos</div>
                      <div className={visiblePreviews.length === 1 ? "" : "grid grid-cols-2 gap-2"}>
                        {visiblePreviews.map((p) => (
                          <div key={p.slot.key} className="relative overflow-hidden rounded-2xl border border-[#E4E1D8]">
                            <img src={p.src} alt={`${item.name} ${p.slot.label}`} className="h-28 w-full object-cover" />
                            <span className="absolute left-1.5 bottom-1.5 rounded-md bg-[#17221E]/80 px-2 py-0.5 text-[11px] font-semibold text-white">
                              {p.slot.label}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div>
                    <RoomHeatmapCanvas
                      grid={item.grid_20x20}
                      ageOfAir={hm.age_of_air_grid}
                      purifierXy={hm.current_purifier_xy}
                      optimalXy={hm.optimal_purifier_xy}
                      onSelectCell={(r, c) => handleMove(item, r, c)}
                    />
                  </div>
                </div>

                {/* 14-Day Coordinate-Based Daily Care & Window Schedule (for everyone, with or without a purifier) */}
                {item.insights?.tips && item.insights.tips.length > 0 && (
                  <div className="rounded-2xl border border-[#D8EAEF] bg-[#F4F9FA] p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#0F5C6E]">
                        <Clock className="h-4 w-4" />
                        Daily Window &amp; Room Care
                      </span>
                      {item.insights.source && (
                        <span className="text-[12px] font-medium text-[#4C5953]">{item.insights.source}</span>
                      )}
                    </div>
                    <ul className="space-y-1.5 text-[14px] text-[#17221E]">
                      {item.insights.tips.map((tip, i) => (
                        <li key={i}>• {tip}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {hm.short_circuit_warning && (
                  <div className="rounded-2xl bg-[#FDF1E3] px-4 py-3 text-[14px] font-medium text-[#9A4D0A]">
                    {hm.short_circuit_warning}
                  </div>
                )}

                {/* Optional Purifier Simulation Controls */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleMove(item, hm.optimal_purifier_xy[0], hm.optimal_purifier_xy[1])}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#1C7C54] px-4 py-2 text-[14px] font-semibold text-white cursor-pointer"
                  >
                    <Sparkles className="h-4 w-4" />
                    Best Purifier Spot ★ ({Math.round(hm.optimal_efficiency * 100)}%)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !item.windowOpen;
                      const [pr, pc] = hm.current_purifier_xy || [10, 10];
                      handleMove(item, pr, pc, next);
                    }}
                    className="min-h-11 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-4 py-2 text-[14px] font-semibold text-[#17221E] cursor-pointer"
                  >
                    {item.windowOpen ? "Window: Open" : "Window: Sealed"}
                  </button>
                </div>

                {item.leaks && item.leaks.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <h3 className="font-display text-[16px] font-semibold text-[#17221E]">Quick Air-Leak Fixes</h3>
                    {item.leaks.map((lk: any, idx: number) => (
                      <div key={idx} className="rounded-2xl border border-[#E4E1D8] bg-[#FAF9F6] p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[14px] text-[#17221E]">{lk.location_desc}</span>
                          <HighlightText tone={lk.severity === "high" ? "severe" : "warn"}>
                            {lk.estimated_cost_inr === 0 ? "₹0 Free" : `~₹${lk.estimated_cost_inr}`}
                          </HighlightText>
                        </div>
                        <p className="mt-1 text-[13.5px] text-[#4C5953]">{lk.diy_fix}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
