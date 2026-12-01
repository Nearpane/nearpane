// Tell the server how media flows (direct or via the TURN relay) and how much
// has gone over that path. Relay traffic counts against the workspace's
// monthly allowance (apps/server/src/plans); the desktop's history shows the path.

const EVERY_MS = 10_000;

export class PathReporter {
  private lastAt = 0;
  private lastKey = '';

  constructor(private readonly send: (msg: object) => void) {}

  /** Call with each stats report; sends at most every 10 s, or when the path changes. */
  report(stats: RTCStatsReport) {
    let pair: RTCIceCandidatePairStats | undefined;
    stats.forEach((r) => {
      if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId);
    });
    if (!pair) {
      stats.forEach((r) => {
        if (!pair && r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r;
      });
    }
    if (!pair) return;
    const local = stats.get(pair.localCandidateId);
    const remote = stats.get(pair.remoteCandidateId);
    const relay = local?.candidateType === 'relay' || remote?.candidateType === 'relay';
    const bytes = (pair.bytesSent ?? 0) + (pair.bytesReceived ?? 0);
    const key = `${relay}:${pair.id}`;
    const now = performance.now();
    if (key === this.lastKey && now - this.lastAt < EVERY_MS) return;
    this.lastKey = key;
    this.lastAt = now;
    this.send({ type: 'path', relay, bytes });
  }
}
