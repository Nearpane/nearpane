// Viewer choices made in the toolbar, remembered in this browser.

export interface Prefs {
  /** 'relay' forces the TURN relay (some paths lose fewer packets that way). */
  route: 'auto' | 'relay';
  /** Remote screen size relative to this window; smaller needs less data. */
  scale: 1 | 0.75 | 0.5;
  /** Play the remote machine's sound (browsers need a click to start it). */
  sound: boolean;
}

const KEY = 'rdesk.view';
const DEFAULTS: Prefs = { route: 'auto', scale: 1, sound: false };

export function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Prefs> | null;
    return {
      route: p?.route === 'relay' ? 'relay' : DEFAULTS.route,
      scale: p?.scale === 0.75 || p?.scale === 0.5 ? p.scale : DEFAULTS.scale,
      sound: p?.sound === true,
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
