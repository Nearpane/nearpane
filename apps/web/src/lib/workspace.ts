// Which workspace the dashboard shows, remembered per browser.

const CURRENT_KEY = 'rdesk.workspace';

export function rememberWorkspace(id: string) {
  try {
    localStorage.setItem(CURRENT_KEY, id);
  } catch {
    // storage blocked
  }
}

export function rememberedWorkspace(): string | null {
  try {
    return localStorage.getItem(CURRENT_KEY);
  } catch {
    return null;
  }
}
