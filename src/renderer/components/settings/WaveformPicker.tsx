import { useEffect, useRef, type KeyboardEvent } from "react";
import {
  LevelHistory,
  STILL_FRAME,
  WAVE_HEIGHT,
  WAVE_WIDTH,
  drawWave,
  prepareWaveCanvas,
} from "@renderer/overlay/waveforms";
import { WAVEFORM_STYLES, type WaveformStyle } from "@shared/waveform";

const labels: Record<WaveformStyle, string> = {
  classic: "Classic",
  ribbon: "Ribbon",
  scroll: "Scroll",
  line: "Line",
  dots: "Dots",
  orb: "Orb",
};

// Speech-like level for the previews: syllables inside a slower phrase.
function sampleLevel(t: number): number {
  const phrase = Math.max(0, Math.sin(t * 1.3) + 0.55);
  return Math.min(1, phrase * (0.3 + 0.4 * Math.abs(Math.sin(t * 6.5))));
}

// Draws one style with the overlay's own renderer. Moves only while `playing`.
function Preview({ style, color, playing }: { style: WaveformStyle; color: string; playing: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvasRef.current && prepareWaveCanvas(canvasRef.current);
    if (!ctx) return;
    drawWave(ctx, style, color, STILL_FRAME);
    if (!playing || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const history = new LevelHistory();
    let last = performance.now();
    let raf = requestAnimationFrame(function frame(now) {
      history.step(sampleLevel(now / 1000), Math.min(0.1, (now - last) / 1000));
      last = now;
      drawWave(ctx, style, color, { level: history.level, at: (lag) => history.at(lag), t: now / 1000 });
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [style, color, playing]);
  return <canvas ref={canvasRef} style={{ width: WAVE_WIDTH, height: WAVE_HEIGHT }} aria-hidden="true" />;
}

// Lets the user pick the capsule waveform from live previews.
export default function WaveformPicker({ value, color, onChange }: {
  value: WaveformStyle;
  color: string;
  onChange: (style: WaveformStyle) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const count = WAVEFORM_STYLES.length;
    const next = (WAVEFORM_STYLES.indexOf(value) + step + count) % count;
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
    onChange(WAVEFORM_STYLES[next] ?? value);
  };
  return (
    <div role="radiogroup" aria-label="Capsule waveform" onKeyDown={onKeyDown} className="grid grid-cols-3 gap-2.5 py-3">
      {WAVEFORM_STYLES.map((style) => {
        const selected = style === value;
        return (
          <button
            key={style}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(style)}
            className={`flex flex-col items-center gap-2.5 rounded-2xl border-[1.5px] px-3 pb-2.5 pt-3.5 text-[12.5px] font-semibold text-ink transition-colors ${selected ? "border-accent bg-accent/10" : "border-line hover:bg-surface"}`}
          >
            <span className="grid h-9 place-items-center rounded-full border border-white/10 bg-[#121214] px-3.5">
              <Preview style={style} color={color} playing={selected} />
            </span>
            {labels[style]}
          </button>
        );
      })}
    </div>
  );
}
