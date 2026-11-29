import { useState } from "react";
import { Loader2, Send, Utensils } from "lucide-react";
import { api } from "../services/api";
import { AeropureLoader } from "../components/ui/AeropureLoader";
import { HighlightText } from "../components/ui/HighlightText";
import { PageHeader } from "../components/ui/PageHeader";

const PRESETS = [
  { label: "Dal Tadka", style: "tadka" },
  { label: "Deep Frying", style: "deep_fry" },
  { label: "Stir Fry", style: "stir_fry" },
];

export function CopilotView() {
  const [dish, setDish] = useState("Dal Tadka");
  const [style, setStyle] = useState("tadka");
  const [stove, setStove] = useState<"gas" | "induction">("gas");
  const [cookRes, setCookRes] = useState<any>(null);
  const [cookBusy, setCookBusy] = useState(false);
  const [cookError, setCookError] = useState("");

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<any>(null);
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState("");

  const runCookingPrep = async () => {
    setCookBusy(true);
    setCookError("");
    try {
      const fd = new FormData();
      fd.append("dish_name", dish);
      fd.append("cooking_style", style);
      fd.append("stove_type", stove);
      setCookRes(await api.cookingPrep(fd));
    } catch (err) {
      setCookError(err instanceof Error ? err.message : "Could not get cooking smoke plan. Please try again.");
    } finally {
      setCookBusy(false);
    }
  };

  const runAsk = async (q = question) => {
    const trimmed = q.trim();
    if (!trimmed) {
      setAskError("Please type a question first.");
      return;
    }
    if (trimmed.length < 3) {
      setAskError("Please type at least a few words so I can answer clearly.");
      return;
    }
    setAskBusy(true);
    setAskError("");
    try {
      setAnswer(await api.askCopilot(trimmed));
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "Could not get an answer right now. Please try again.");
    } finally {
      setAskBusy(false);
    }
  };

  return (
    <div className="space-y-6 pb-6">
      <PageHeader
        icon={<Utensils className="h-5 w-5" />}
        title="Kitchen &"
        accent="Ask"
        subtitle="Keep cooking smoke out of bedrooms or ask any air question"
      />

      {/* TadkaGuard */}
      <section className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-5 space-y-4">
        <h2 className="font-display text-xl font-semibold text-[#17221E]">TadkaGuard Cooking Prep</h2>

        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                setDish(p.label);
                setStyle(p.style);
              }}
              className={`min-h-11 rounded-xl border px-3.5 py-2 text-[14px] font-semibold cursor-pointer ${
                dish === p.label
                  ? "border-[#0F5C6E] bg-[#E7F2F4] text-[#0F5C6E]"
                  : "border-[#E4E1D8] bg-[#F6F5F0] text-[#17221E]"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          {(["gas", "induction"] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStove(s)}
              className={`min-h-11 flex-1 rounded-xl border px-3 py-2 text-[14px] font-semibold capitalize cursor-pointer ${
                stove === s
                  ? "border-[#0F5C6E] bg-[#E7F2F4] text-[#0F5C6E]"
                  : "border-[#E4E1D8] bg-[#F6F5F0] text-[#17221E]"
              }`}
            >
              {s} Stove
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={cookBusy}
          onClick={runCookingPrep}
          className="w-full min-h-12 rounded-xl bg-[#0F5C6E] px-5 py-3 text-[16px] font-semibold text-white hover:bg-[#0B4958] cursor-pointer"
        >
          {cookBusy ? "Checking smoke spread..." : "Get 3-Step Smoke Control Plan"}
        </button>

        {cookError && (
          <p role="alert" className="text-[14px] text-[#B83B28]">
            {cookError}
          </p>
        )}

        {cookRes && (
          <div className="space-y-3 border-t border-[#E4E1D8] pt-4">
            <div className="flex flex-wrap gap-2">
              <HighlightText tone="safe">
                -{cookRes.metrics.bedroom_exposure_reduction_pct}% bedroom smoke
              </HighlightText>
              <HighlightText tone="neutral">
                +{cookRes.metrics.hepa_days_saved_monthly} HEPA days saved
              </HighlightText>
            </div>
            <ul className="space-y-2 text-[15px] text-[#17221E]">
              {cookRes.containment_steps.map((step: string, i: number) => (
                <li key={i} className="rounded-xl bg-[#F6F5F0] px-3.5 py-2.5">
                  {step}
                </li>
              ))}
            </ul>
            <p className="rounded-xl bg-[#E7F5EE] px-3.5 py-2.5 text-[14px] font-medium text-[#145B3D]">
              Cleaner Cooking Swap: {cookRes.low_emission_swap}
            </p>
          </div>
        )}
      </section>

      {/* What-If Copilot */}
      <section className="rounded-3xl border border-[#E4E1D8] bg-[#FFFFFF] p-5 space-y-3">
        <h2 className="font-display text-xl font-semibold text-[#17221E]">Ask About Your Air</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runAsk();
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Can I open the balcony for 10 mins?"
            className="min-h-12 flex-1 rounded-xl border border-[#E4E1D8] bg-[#F6F5F0] px-3.5 text-[15px] text-[#17221E]"
          />
          <button
            type="submit"
            disabled={askBusy}
            aria-label="Send question"
            className="flex min-h-12 w-12 items-center justify-center rounded-xl bg-[#0F5C6E] text-white hover:bg-[#0B4958] disabled:opacity-60 cursor-pointer"
          >
            {askBusy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
          </button>
        </form>

        {askBusy && (
          <AeropureLoader
            compact
            intervalMs={2000}
            messages={[
              "Sending your question...",
              "Checking live outdoor air and your room...",
            ]}
          />
        )}

        {askError && (
          <p role="alert" className="text-[14px] text-[#B83B28]">
            {askError}
          </p>
        )}

        {answer && !askBusy && (
          <div className="rounded-2xl bg-[#F6F5F0] p-4 space-y-2">
            <p className="text-[15px] text-[#17221E]">{answer.answer}</p>
            <HighlightText tone="safe">{answer.recommended_action_now}</HighlightText>
          </div>
        )}
      </section>
    </div>
  );
}
