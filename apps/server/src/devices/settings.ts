// Desktop settings the dashboard may change, with their allowed values. The
// agent applies them live (video ones from the next connection); anything
// else in a request is ignored.

export const SETTINGS: Record<string, (v: unknown) => boolean> = {
  fps: (v) => Number.isInteger(v) && (v as number) >= 5 && (v as number) <= 60,
  bitrateKbps: (v) => Number.isInteger(v) && (v as number) >= 300 && (v as number) <= 50_000,
  /** On a fast local network; up to 4K at 240 Hz, given a GPU encoder that keeps up. */
  fastFps: (v) => Number.isInteger(v) && (v as number) >= 5 && (v as number) <= 240,
  fastBitrateKbps: (v) => Number.isInteger(v) && (v as number) >= 300 && (v as number) <= 300_000,
  allowResize: (v) => typeof v === 'boolean',
  /** Windows with the Virtual Display Driver: resize with an exact-size virtual monitor. */
  virtualDisplay: (v) => typeof v === 'boolean',
  clipboard: (v) => typeof v === 'boolean',
  fileTransfer: (v) => typeof v === 'boolean',
  /** Install updates on its own (default on); "Update now" works either way. */
  autoUpdate: (v) => typeof v === 'boolean',
  /** Send a small screen preview every minute for the dashboard (default off). */
  thumbnails: (v) => typeof v === 'boolean',
  /** What carries the stream (unset: the agent's own default). */
  transport: (v) => v === 'webrtcbin' || v === 'str0m',
};

export type Settings = Record<string, number | boolean | string>;

export function cleanSettings(input: unknown): Settings {
  const out: Settings = {};
  if (!input || typeof input !== 'object') return out;
  for (const [k, ok] of Object.entries(SETTINGS)) {
    const v = (input as Record<string, unknown>)[k];
    if (k in input && ok(v)) out[k] = v as number | boolean | string;
  }
  return out;
}
