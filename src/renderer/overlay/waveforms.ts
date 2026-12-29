// The six waveform styles from the approved overlay design, drawn in a 69 x 22 px lane.
import type { WaveformStyle } from "@shared/waveform";

export const WAVE_WIDTH = 69;
export const WAVE_HEIGHT = 22;
const BAR_COUNT = 13;
const MID = 6;
const BAR_WIDTH = 3;
const BAR_GAP = 2.5;
const HISTORY_HZ = 30;
const HISTORY_SIZE = 64;

export interface RibbonBar { x: number; width: number; height: number; alpha: number }

// Smooths the incoming level (fast attack, slower release) and keeps a short history the outer bars lag behind.
export class LevelHistory {
  level = 0;
  private readonly samples = new Float32Array(HISTORY_SIZE);
  private head = 0;
  private carry = 0;

  // Advances by `dt` seconds toward `target` (0-1).
  step(target: number, dt: number): void {
    const tau = target > this.level ? 0.035 : 0.14;
    this.level += (target - this.level) * (1 - Math.exp(-dt / tau));
    this.carry += dt;
    while (this.carry >= 1 / HISTORY_HZ) {
      this.carry -= 1 / HISTORY_HZ;
      this.head = (this.head + 1) % HISTORY_SIZE;
      this.samples[this.head] = this.level;
    }
  }

  // Level `lag` history frames ago, interpolated.
  at(lag: number): number {
    const whole = Math.floor(lag);
    const a = this.samples[(this.head - whole + HISTORY_SIZE * 2) % HISTORY_SIZE] ?? 0;
    const b = this.samples[(this.head - whole - 1 + HISTORY_SIZE * 2) % HISTORY_SIZE] ?? 0;
    return a + (b - a) * (lag - whole);
  }
}

// Bar geometry for one frame. `at(lag)` gives the level `lag` frames ago; `t` is seconds, for a slight shimmer.
export function ribbonBars(at: (lag: number) => number, t: number, height = WAVE_HEIGHT, width = WAVE_WIDTH): RibbonBar[] {
  const x0 = (width - (BAR_COUNT * BAR_WIDTH + (BAR_COUNT - 1) * BAR_GAP)) / 2;
  const bars: RibbonBar[] = [];
  for (let i = 0; i < BAR_COUNT; i += 1) {
    const d = Math.abs(i - MID);
    const v = clamp(at(d * 1.2) * (1 - 0.42 * Math.pow(d / MID, 1.3)) * (0.92 + 0.08 * Math.sin(t * 7 + i)));
    const lv = Math.pow(v, 0.75);
    bars.push({
      x: x0 + i * (BAR_WIDTH + BAR_GAP),
      width: BAR_WIDTH,
      height: 3 + lv * (height - 3),
      alpha: (0.55 + 0.45 * (1 - d / MID)) * (0.55 + 0.45 * lv),
    });
  }
  return bars;
}

/** One frame of input: `level` now, `at(lag)` the level `lag` history frames ago, `t` in seconds. */
export interface WaveFrame { level: number; at: (lag: number) => number; t: number }

// A plausible still frame, for previews that don't move.
export const STILL_FRAME: WaveFrame = {
  level: 0.72,
  at: (lag) => {
    const i = Math.floor(lag);
    return clamp(0.25 + 0.55 * Math.abs(Math.sin(i * 0.55)) * (0.6 + 0.4 * Math.sin(i * 0.21 + 1)));
  },
  t: 1.3,
};

type Draw = (ctx: CanvasRenderingContext2D, frame: WaveFrame) => void;

function fillBar(ctx: CanvasRenderingContext2D, x: number, width: number, height: number, alpha: number): void {
  ctx.globalAlpha = clamp(alpha);
  ctx.beginPath();
  ctx.roundRect(x, (WAVE_HEIGHT - height) / 2, width, height, width / 2);
  ctx.fill();
}

function ring(ctx: CanvasRenderingContext2D, radius: number, alpha: number): void {
  ctx.globalAlpha = clamp(alpha);
  ctx.beginPath();
  ctx.arc(WAVE_WIDTH / 2, WAVE_HEIGHT / 2, radius, 0, Math.PI * 2);
  ctx.stroke();
}

const DRAW: Record<WaveformStyle, Draw> = {
  classic: (ctx, { level, t }) => {
    const x0 = (WAVE_WIDTH - (9 * 2.5 + 8 * 2)) / 2;
    for (let i = 0; i < 9; i += 1) {
      const jitter = 0.55 + 0.45 * Math.sin(t * 9 + i * 1.9);
      const v = Math.pow(clamp(level * jitter * 1.25), 0.6);
      fillBar(ctx, x0 + i * 4.5, 2.5, 3 + v * 19, 0.35 + v * 0.65);
    }
  },
  ribbon: (ctx, { at, t }) => {
    for (const bar of ribbonBars(at, t)) fillBar(ctx, bar.x, bar.width, bar.height, bar.alpha);
  },
  scroll: (ctx, { at }) => {
    const x0 = (WAVE_WIDTH - (17 * 2.5 + 16 * 1.6)) / 2;
    for (let i = 0; i < 17; i += 1) {
      const v = Math.pow(clamp(at((16 - i) * 1.5)), 0.75);
      fillBar(ctx, x0 + i * 4.1, 2.5, 3 + v * (WAVE_HEIGHT - 3), 0.3 + 0.7 * v * (0.55 + (0.45 * i) / 16));
    }
  },
  line: (ctx, { level, t }) => {
    const mid = WAVE_HEIGHT / 2;
    ctx.globalAlpha = 0.45 + level * 0.55;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let x = 3; x <= WAVE_WIDTH - 3; x += 1.5) {
      const envelope = Math.pow(Math.max(0, Math.sin((Math.PI * (x - 3)) / (WAVE_WIDTH - 6))), 1.2);
      const wave = Math.sin(x * 0.33 + t * 9) * 0.7 + Math.sin(x * 0.17 - t * 5) * 0.3;
      ctx.lineTo(x, mid + envelope * level * (mid - 2.5) * wave);
    }
    ctx.stroke();
  },
  dots: (ctx, { at }) => {
    const x0 = (WAVE_WIDTH - 12 * 5.3) / 2;
    for (let i = 0; i < 13; i += 1) {
      const d = Math.abs(i - 6);
      const lit = Math.round(Math.pow(clamp(at(d * 1.2) * (1 - (0.35 * d) / 6)), 0.8) * 5);
      for (let row = -2; row <= 2; row += 1) {
        const on = lit > 0 && Math.abs(row) <= (lit - 1) / 2;
        ctx.globalAlpha = on ? 0.95 : row === 0 ? 0.3 : 0.14;
        ctx.beginPath();
        ctx.arc(x0 + i * 5.3, WAVE_HEIGHT / 2 + row * 4.4, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
  orb: (ctx, { level, at }) => {
    const radius = 3 + level * 3.2;
    ctx.lineWidth = 1.5;
    ring(ctx, radius + 3.5 + at(8) * 1.5, 0.18 + at(8) * 0.2);
    ring(ctx, radius + 2 + at(4) * 2, 0.35 + at(4) * 0.3);
    ctx.globalAlpha = 0.6 + level * 0.4;
    ctx.beginPath();
    ctx.arc(WAVE_WIDTH / 2, WAVE_HEIGHT / 2, radius, 0, Math.PI * 2);
    ctx.fill();
  },
};

// Sizes the canvas for the display once. Returns null when 2D drawing is unavailable.
export function prepareWaveCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(WAVE_WIDTH * dpr);
  canvas.height = Math.round(WAVE_HEIGHT * dpr);
  ctx.scale(dpr, dpr);
  return ctx;
}

export function drawWave(ctx: CanvasRenderingContext2D, style: WaveformStyle, color: string, frame: WaveFrame): void {
  ctx.clearRect(0, 0, WAVE_WIDTH, WAVE_HEIGHT);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  DRAW[style](ctx, frame);
  ctx.globalAlpha = 1;
}

// Text color that reads on the accent fill (Send button, primary action).
export function accentInk(hex: string): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match?.[1]) return "#ffffff";
  const n = parseInt(match[1], 16);
  const channel = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const luminance = 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
  return luminance > 0.4 ? "#14141a" : "#ffffff";
}

function clamp(v: number): number {
  return Math.min(1, Math.max(0, v));
}
