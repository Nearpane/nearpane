// The phone keyboard: a hidden text field takes what the on-screen keyboard
// types and sends it to the remote. Newer agents type the text themselves in
// any language (`{t:'text'}`, announced with `{t:'caps', text:true}`). For
// older ones it goes as key presses (US layout), and text with no key there
// (Chinese from an IME, emoji) through the remote clipboard and a paste.

const SHIFTED: Record<string, string> = {
  '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', $: 'Digit4', '%': 'Digit5', '^': 'Digit6', '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0',
  _: 'Minus', '+': 'Equal', '{': 'BracketLeft', '}': 'BracketRight', '|': 'Backslash', ':': 'Semicolon', '"': 'Quote', '<': 'Comma', '>': 'Period', '?': 'Slash', '~': 'Backquote',
};
const PLAIN: Record<string, string> = {
  ' ': 'Space', '\n': 'Enter', '\t': 'Tab', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash', '`': 'Backquote',
};

/** The key for one character, or null when the US layout has none. */
export function keyFor(ch: string): { code: string; shift: boolean } | null {
  if (/^[a-z]$/.test(ch)) return { code: `Key${ch.toUpperCase()}`, shift: false };
  if (/^[A-Z]$/.test(ch)) return { code: `Key${ch}`, shift: true };
  if (/^[0-9]$/.test(ch)) return { code: `Digit${ch}`, shift: false };
  if (PLAIN[ch]) return { code: PLAIN[ch], shift: false };
  if (SHIFTED[ch]) return { code: SHIFTED[ch], shift: true };
  return null;
}

type Send = (msg: object) => void;

export function tap(send: Send, code: string, mods: string[] = []) {
  for (const m of mods) send({ t: 'kd', code: m });
  send({ t: 'kd', code });
  send({ t: 'ku', code });
  for (const m of [...mods].reverse()) send({ t: 'ku', code: m });
}

export interface TypeOptions {
  /** The agent types text itself (newer agents): one message, any language. */
  textInput: boolean;
  /** Modifiers armed on the keys row (Ctrl, Alt, …): they apply to keys only. */
  mods?: string[];
}

/**
 * Type text on the remote. Newer agents take the text itself; otherwise keys
 * where the US layout has them and a paste for the rest. With modifiers armed
 * (Ctrl+C from the keys row), characters go as keys with them held.
 */
export function typeText(send: Send, text: string, opts: TypeOptions = { textInput: false }) {
  const mods = opts.mods ?? [];
  if (mods.length) {
    for (const ch of text) {
      const k = keyFor(ch.toLowerCase());
      if (k) tap(send, k.code, [...mods, ...(k.shift || ch !== ch.toLowerCase() ? ['ShiftLeft'] : [])]);
    }
    return;
  }
  if (opts.textInput) {
    send({ t: 'text', s: text });
    return;
  }
  let rest = '';
  const flush = () => {
    if (!rest) return;
    send({ t: 'clip', text: rest });
    tap(send, 'KeyV', ['ControlLeft']);
    rest = '';
  };
  for (const ch of text) {
    const k = keyFor(ch);
    if (!k) {
      rest += ch;
      continue;
    }
    flush();
    tap(send, k.code, k.shift ? ['ShiftLeft'] : []);
  }
  flush();
}

/**
 * Wire a text field to the remote. The field is kept non-empty so the
 * keyboard's Backspace has something to delete (and fires an input event).
 * `options()` is asked at each keystroke: whether the agent takes text, and
 * the armed modifiers (it clears them once used).
 */
export function attachSoftKeyboard(field: HTMLTextAreaElement, send: Send, options: () => TypeOptions = () => ({ textInput: false })): () => void {
  const SENTINEL = ' ';
  const reset = () => {
    field.value = SENTINEL;
    field.setSelectionRange(1, 1);
  };
  reset();
  let composing = false;
  const type = (text: string) => typeText(send, text, options());
  const key = (code: string) => tap(send, code, options().mods ?? []);
  const onInput = (e: Event) => {
    if (composing) return;
    const ev = e as InputEvent;
    if (ev.inputType === 'deleteContentBackward') key('Backspace');
    else if (ev.inputType === 'insertLineBreak') key('Enter');
    else if (ev.data) type(ev.data);
    else {
      const typed = field.value.slice(SENTINEL.length);
      if (typed) type(typed);
    }
    reset();
  };
  const onCompStart = () => (composing = true);
  const onCompEnd = (e: CompositionEvent) => {
    composing = false;
    if (e.data) type(e.data);
    reset();
  };
  // Hardware keys and Enter on some keyboards arrive as keydown only.
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation(); // the page's own key handler would send them again
    if (e.key === 'Enter') {
      e.preventDefault();
      key('Enter');
    }
  };
  field.addEventListener('input', onInput);
  field.addEventListener('compositionstart', onCompStart);
  field.addEventListener('compositionend', onCompEnd);
  const onKeyUp = (e: KeyboardEvent) => e.stopPropagation();
  field.addEventListener('keydown', onKeyDown);
  field.addEventListener('keyup', onKeyUp);
  return () => {
    field.removeEventListener('keyup', onKeyUp);
    field.removeEventListener('input', onInput);
    field.removeEventListener('compositionstart', onCompStart);
    field.removeEventListener('compositionend', onCompEnd);
    field.removeEventListener('keydown', onKeyDown);
  };
}
