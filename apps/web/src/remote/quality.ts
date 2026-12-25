// A plain-words verdict on the connection, from the round trip and packet loss.

import { tr } from './text';

export interface Quality {
  level: 'good' | 'fair' | 'poor';
  /** e.g. "High delay (240 ms) and packet loss (11%)". */
  text: string;
  rttMs: number | null;
  lossPct: number;
}

const RTT_FAIR = 120;
const RTT_POOR = 250;
const LOSS_FAIR = 2;
const LOSS_POOR = 8;

export function judge(rttMs: number | null, lossPct: number): Quality {
  const loss = Math.round(lossPct);
  const level =
    lossPct >= LOSS_POOR || (rttMs ?? 0) >= RTT_POOR ? 'poor' : lossPct >= LOSS_FAIR || (rttMs ?? 0) >= RTT_FAIR ? 'fair' : 'good';
  const problems: string[] = [];
  if (rttMs != null && rttMs >= RTT_FAIR) problems.push(tr('highDelay', { ms: rttMs }));
  if (lossPct >= LOSS_FAIR) problems.push(tr('packetLoss', { pct: loss }));
  const [a, b] = problems;
  const text = b ? tr('and', { a, b }) : (a ?? (rttMs != null ? tr('goodMs', { ms: rttMs }) : tr('good')));
  return { level, text: text.replace(/^./, (c) => c.toUpperCase()), rttMs, lossPct: loss };
}
