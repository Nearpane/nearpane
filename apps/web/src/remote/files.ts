// File transfer over the agent's "file" data channel (protocol: see
// agent/src/files.rs). Uploads go to ~/Downloads on the remote, pasted files
// to the remote clipboard; files copied on the remote are offered for download.

import { reasonText, tr } from './text';

const CHUNK = 16 * 1024;
const HIGH_WATER = 1 << 20;
const LOW_WATER = 256 * 1024;

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < units.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

interface Row {
  progress(done: number): void;
  done(text: string, title?: string): void;
  fail(text: string): void;
}

interface OfferMsg {
  offer: number;
  files?: { name: string; size: number }[];
  skipped?: number;
}

export interface TransferUi {
  row(label: string, size: number, onCancel?: () => void): Row;
  offer(msg: OfferMsg, onDownload: () => void): void;
  notice(text: string): void;
}

/** The transfer list (bottom left) and the download prompt, inside `list`. */
export function createTransferUi(list: HTMLElement): TransferUi {
  function row(label: string, size: number, onCancel?: () => void): Row {
    const el = document.createElement('div');
    el.className = 'xfer';
    el.innerHTML =
      '<div class="xfer-top"><span class="xfer-name"></span><span class="xfer-status"></span><button class="xfer-x" >×</button></div><div class="xfer-bar"><div></div></div>';
    el.querySelector('.xfer-name')!.textContent = label;
    const status = el.querySelector<HTMLElement>('.xfer-status')!;
    const bar = el.querySelector<HTMLElement>('.xfer-bar > div')!;
    const x = el.querySelector<HTMLButtonElement>('.xfer-x')!;
    const close = () => el.remove();
    x.title = tr('cancel');
    x.onclick = () => (onCancel && !el.classList.contains('ended') ? onCancel() : close());
    status.textContent = fmtSize(size);
    list.append(el);
    const end = (cls: string, text: string, ms: number) => {
      el.classList.add('ended', cls);
      status.textContent = text;
      x.title = tr('close');
      if (ms) setTimeout(close, ms);
    };
    return {
      progress(done) {
        bar.style.width = `${size ? (100 * done) / size : 100}%`;
        status.textContent = `${fmtSize(done)} / ${fmtSize(size)}`;
      },
      done(text, title) {
        bar.style.width = '100%';
        if (title) el.title = title;
        end('ok', text, 6000);
      },
      fail(text) {
        end('err', reasonText(text), 15000);
      },
    };
  }

  let offerEl: HTMLElement | null = null;
  function offer(msg: OfferMsg, onDownload: () => void) {
    offerEl?.remove();
    const files = msg.files ?? [];
    if (!files.length) {
      if (msg.skipped) notice(tr('noFolderDownload'));
      return;
    }
    const total = files.reduce((a, f) => a + f.size, 0);
    const what = files.length === 1 ? files[0].name : tr('nFiles', { n: files.length });
    const el = (offerEl = document.createElement('div'));
    el.className = 'xfer offer';
    el.innerHTML =
      '<div class="xfer-top"><span class="xfer-name"></span><button class="xfer-x" >×</button></div><div class="offer-actions"><button class="primary"></button><span class="muted"></span></div>';
    el.querySelector('.xfer-name')!.textContent = tr('copied', { what });
    el.querySelector('.muted')!.textContent = fmtSize(total) + (msg.skipped ? ` · ${tr('skipped', { n: msg.skipped })}` : '');
    const x = el.querySelector<HTMLButtonElement>('.xfer-x')!;
    x.title = tr('dismiss');
    x.onclick = () => el.remove();
    const get = el.querySelector<HTMLButtonElement>('.primary')!;
    get.textContent = tr('download');
    get.onclick = () => {
      el.remove();
      onDownload();
    };
    list.prepend(el);
    setTimeout(() => el.remove(), 30000);
  }

  function notice(text: string) {
    row(text, 0).fail('');
  }

  return { row, offer, notice };
}

export interface FileChannel {
  upload(files: File[]): Promise<unknown>;
  pasteFiles(files: File[]): Promise<void>;
}

type Reply = { t: string; error?: string; path?: string; ok?: boolean };

/** Handles one session's "file" channel. */
export function attachFiles(dc: RTCDataChannel, ui: TransferUi): FileChannel {
  dc.binaryType = 'arraybuffer';
  dc.bufferedAmountLowThreshold = LOW_WATER;
  const waiting = new Map<number | string, (r: Reply) => void>(); // upload id or paste batch -> resolve
  let nextId = 1;
  let uploads: Promise<unknown> = Promise.resolve(); // one upload at a time, in order
  let incoming: { id: number; name: string; size: number; parts: ArrayBuffer[]; got: number; row: Row } | null = null;

  const send = (msg: object) => dc.send(JSON.stringify(msg));
  const reply = (key: number | string, ms = 0) =>
    new Promise<Reply>((resolve, reject) => {
      waiting.set(key, resolve);
      if (ms) setTimeout(() => waiting.delete(key) && reject(new Error('no answer from the remote')), ms);
    });
  const drained = () =>
    new Promise<void>((resolve, reject) => {
      if (dc.bufferedAmount <= LOW_WATER) return resolve();
      const done = () => {
        dc.removeEventListener('bufferedamountlow', done);
        dc.removeEventListener('close', done);
        if (dc.readyState === 'open') resolve();
        else reject(new Error('connection closed'));
      };
      dc.addEventListener('bufferedamountlow', done);
      dc.addEventListener('close', done);
    });

  dc.addEventListener('close', () => {
    for (const resolve of waiting.values()) resolve({ t: 'put-err', error: 'connection closed' });
    waiting.clear();
    incoming?.row.fail('connection closed');
    incoming = null;
  });

  dc.onmessage = (m) => {
    if (typeof m.data !== 'string') return onData(m.data as ArrayBuffer);
    const msg = JSON.parse(m.data);
    switch (msg.t) {
      case 'put-ok':
      case 'put-err': {
        const resolve = waiting.get(msg.id);
        waiting.delete(msg.id);
        resolve?.(msg);
        break;
      }
      case 'paste-ready': {
        const resolve = waiting.get(`paste:${msg.batch}`);
        waiting.delete(`paste:${msg.batch}`);
        resolve?.(msg);
        break;
      }
      case 'offer':
        ui.offer(msg, () => send({ t: 'get', offer: msg.offer }));
        break;
      case 'file': {
        const label = msg.of > 1 ? `↓ ${msg.name} (${msg.n + 1}/${msg.of})` : `↓ ${msg.name}`;
        incoming = { id: msg.id, name: msg.name, size: msg.size, parts: [], got: 0, row: ui.row(label, msg.size, () => send({ t: 'get-cancel' })) };
        break;
      }
      case 'file-end': {
        const f = incoming;
        if (f && f.id === msg.id) {
          if (f.got === f.size) {
            save(new Blob(f.parts), f.name);
            f.row.done(tr('downloaded'));
          } else {
            f.row.fail(tr('incomplete'));
          }
          incoming = null;
        }
        break;
      }
      case 'file-err':
        if (incoming && (incoming.id === msg.id || msg.id === 0)) incoming.row.fail(msg.error);
        else ui.notice(tr('downloadFailed', { error: reasonText(msg.error) }));
        incoming = null;
        break;
    }
  };

  function onData(buf: ArrayBuffer) {
    if (!incoming) return;
    incoming.parts.push(buf);
    incoming.got += buf.byteLength;
    incoming.row.progress(incoming.got);
  }

  async function sendFile(file: File, paste?: string) {
    const id = nextId++;
    let cancelled = false;
    const row = ui.row(`↑ ${file.name}`, file.size, () => (cancelled = true));
    try {
      if (dc.readyState !== 'open') throw new Error(tr('notConnected'));
      send({ t: 'put', id, name: file.name, size: file.size, paste });
      const answer = reply(id);
      const reader = file.stream().getReader();
      let sent = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (let o = 0; o < value.length; o += CHUNK) {
          if (cancelled) {
            reader.cancel().catch(() => {});
            send({ t: 'put-cancel', id });
            waiting.delete(id);
            throw new Error('cancelled');
          }
          if (dc.bufferedAmount > HIGH_WATER) await drained();
          if (dc.readyState !== 'open') throw new Error('connection closed');
          const chunk = value.subarray(o, o + CHUNK);
          dc.send(chunk);
          sent += chunk.length;
          row.progress(sent);
        }
      }
      send({ t: 'put-end', id });
      const res = await answer;
      if (res.t !== 'put-ok') throw new Error(res.error);
      row.done(paste ? tr('readyToPaste') : `→ ${res.path!.replace(/\/[^/]*$/, '')}`, res.path);
      return res;
    } catch (e) {
      row.fail((e as Error).message);
      throw e;
    }
  }

  // Queue so uploads run one after another (the channel carries one at a time).
  const queued = <T>(fn: () => Promise<T>) => {
    const p = uploads.then(fn, fn);
    uploads = p.catch(() => {});
    return p;
  };

  return {
    /** Upload to ~/Downloads on the remote. */
    upload(files) {
      return Promise.allSettled(files.map((f) => queued(() => sendFile(f))));
    },
    /** Upload, then put the files on the remote clipboard. Resolves when a
     *  paste keystroke will find them there. */
    pasteFiles(files) {
      const batch = Math.random().toString(36).slice(2, 12);
      return queued(async () => {
        for (const f of files) await sendFile(f, batch);
        const ready = reply(`paste:${batch}`, 5000);
        send({ t: 'paste-files', batch });
        if (!(await ready).ok) throw new Error('remote clipboard refused the files');
      });
    },
  };
}

function save(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** Folders in a drop or paste can't be sent (yet); returns the plain files. */
export function plainFiles(dataTransfer: DataTransfer | null): { files: File[]; folders: number } {
  const items = [...(dataTransfer?.items ?? [])].filter((i) => i.kind === 'file');
  const files: File[] = [];
  let folders = 0;
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      folders++;
      continue;
    }
    const f = item.getAsFile();
    if (f) files.push(f);
  }
  if (!items.length) files.push(...(dataTransfer?.files ?? []));
  return { files, folders };
}
