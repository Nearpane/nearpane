// Capture-to-screen latency of each video frame, measured in the browser.
//
// requestVideoFrameCallback hands over, per frame, its RTP timestamp, when its
// last packet arrived (receiveTime) and when it will be on screen
// (expectedDisplayTime). Once a second the agent says when the frame it last
// sent was captured, on this page's clock (`{"t":"clock","rtp","ms"}`, see
// capture_clock in agent/src/media.rs), which dates every other frame from its
// RTP timestamp. The first stretch therefore includes capture and encoding.
//
// (The browser's own captureTime needs RTCP XR round-trip reports, which
// GStreamer doesn't answer, so it never appears for this agent.)
//
// The agent matches the two clocks from data-channel probes, assuming they
// take as long each way: on an asymmetric path the figure is off by half the
// difference (with netem, shape both ends alike). Chromium and Safari (no
// Firefox: no RTP timestamps). Still screens send no frames, so there is
// nothing to measure until something on the remote moves.

interface Sample {
  /** performance.now() when the frame was shown. */
  at: number;
  /** Capture to display. */
  total: number;
  /** Capture to the last packet arriving: capture, encode, send, network. */
  net: number;
  /** Last packet to handed to the compositor: jitter buffer and decode. */
  decode: number;
  /** Compositor to the screen. */
  display: number;
}

export interface LatencySummary {
  /** Frames in the window. */
  frames: number;
  p50: number;
  p95: number;
  max: number;
  /** Medians of the three stretches (they don't add up to p50 exactly). */
  net: number;
  decode: number;
  display: number;
}

type FrameMeta = VideoFrameCallbackMetadata & { rtpTimestamp?: number; receiveTime?: number };

/** The agent's `clock` message: frame `rtp` was captured at `ms` (performance.now()). */
export interface CaptureClock {
  rtp: number;
  ms: number;
}

/** Video RTP clock rate (all the agent's codecs). */
const RTP_RATE = 90_000;

/** When the frame with RTP timestamp `rtp` was captured, from a reference frame. */
export function captureMs(clock: CaptureClock, rtp: number): number | null {
  const ticks = (rtp - clock.rtp) | 0; // 32-bit wrap-around
  const ms = clock.ms + (ticks * 1000) / RTP_RATE;
  return Math.abs(ticks) < 10 * RTP_RATE ? ms : null;
}

const KEEP_MS = 60_000;

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

export function summarize(samples: Sample[], since: number): LatencySummary | null {
  const w = samples.filter((s) => s.at >= since);
  if (!w.length) return null;
  const med = (k: keyof Sample) => percentile(w.map((s) => s[k]).sort((a, b) => a - b), 50);
  const totals = w.map((s) => s.total).sort((a, b) => a - b);
  const r = (n: number) => Math.round(n);
  return {
    frames: w.length,
    p50: r(percentile(totals, 50)),
    p95: r(percentile(totals, 95)),
    max: r(totals[totals.length - 1]),
    net: r(med('net')),
    decode: r(med('decode')),
    display: r(med('display')),
  };
}

export class LatencyMeter {
  private samples: Sample[] = [];
  private handle: number | null = null;
  private stopped = false;
  private clock: CaptureClock | null = null;
  /** Whether the agent dates frames (false until its first clock message). */
  supported = false;

  constructor(private readonly video: HTMLVideoElement) {}

  start() {
    if (!('requestVideoFrameCallback' in this.video)) return;
    this.stopped = false;
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (this.stopped) return;
      this.add(meta as FrameMeta);
      this.handle = this.video.requestVideoFrameCallback(onFrame);
    };
    this.handle = this.video.requestVideoFrameCallback(onFrame);
  }

  stop() {
    this.stopped = true;
    if (this.handle != null) this.video.cancelVideoFrameCallback(this.handle);
    this.handle = null;
  }

  setClock(clock: CaptureClock) {
    if (Number.isFinite(clock.rtp) && Number.isFinite(clock.ms)) this.clock = { rtp: clock.rtp, ms: clock.ms };
  }

  /** Forget what was measured, e.g. when the network conditions change. */
  reset() {
    this.samples = [];
  }

  /** Over the last `windowMs`, or null when no frame carried a capture time. */
  summary(windowMs = 5000): LatencySummary | null {
    return summarize(this.samples, performance.now() - windowMs);
  }

  private add(m: FrameMeta) {
    const { rtpTimestamp: rtp, receiveTime: recv } = m;
    if (!this.clock || rtp == null || recv == null) return;
    const cap = captureMs(this.clock, rtp);
    if (cap == null) return;
    this.supported = true;
    const shown = m.expectedDisplayTime;
    const s: Sample = {
      at: performance.now(),
      total: shown - cap,
      net: recv - cap,
      decode: m.presentationTime - recv,
      display: shown - m.presentationTime,
    };
    // A clock match still settling can put capture after display.
    if (!(s.total > 0) || s.total > 10_000) return;
    this.samples.push(s);
    const old = s.at - KEEP_MS;
    if (this.samples[0].at < old) this.samples = this.samples.filter((x) => x.at >= old);
  }
}
