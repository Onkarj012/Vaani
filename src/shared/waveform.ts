export const WAVEFORM_STYLES = ["classic", "ribbon", "scroll", "line", "dots", "orb"] as const;
export type WaveformStyle = (typeof WAVEFORM_STYLES)[number];
