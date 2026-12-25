// Viewer choices made in the toolbar, remembered in this browser.

export interface Prefs {
  /**
   * 'relay' forces the TURN relay (some paths lose fewer packets that way);
   * 'direct' never uses it.
   */
  route: 'auto' | 'direct' | 'relay';
  /** Remote screen size relative to this window; smaller needs less data. */
  scale: 1 | 0.75 | 0.5;
  /** Play the remote machine's sound (browsers need a click to start it). */
  sound: boolean;
  /**
   * When there isn't bandwidth for everything: 'sharp' sends fewer frames
   * (clearer text), 'smooth' less data per frame (less delay).
   */
  picture: 'balanced' | 'sharp' | 'smooth';
  /** A fixed frame rate; null: whatever the link allows. */
  fps: null | 15 | 30 | 60 | 120 | 240;
}

/** Fixed frame rates offered; above 60 only on a fast local network (the agent caps it). */
export const FPS_CHOICES = [15, 30, 60, 120, 240] as const;

const KEY = 'rdesk.view';
const DEFAULTS: Prefs = { route: 'auto', scale: 1, sound: false, picture: 'balanced', fps: null };

export function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Prefs> | null;
    return {
      route: p?.route === 'relay' || p?.route === 'direct' ? p.route : DEFAULTS.route,
      scale: p?.scale === 0.75 || p?.scale === 0.5 ? p.scale : DEFAULTS.scale,
      sound: p?.sound === true,
      picture: p?.picture === 'sharp' || p?.picture === 'smooth' ? p.picture : DEFAULTS.picture,
      fps: FPS_CHOICES.includes(p?.fps as never) ? (p!.fps as Prefs['fps']) : DEFAULTS.fps,
    };
  } catch {
    return { ...DEFAULTS }; // storage blocked or garbled
  }
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // storage blocked: the choice lasts until the page closes
  }
}
