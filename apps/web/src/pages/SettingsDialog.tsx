import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { api, canManage, type Device, type Settings, type Workspace, versionText } from '@/lib/api';

const NUMBERS = [
  { key: 'fps', label: 'Frame rate', min: 5, max: 60, step: 1, placeholder: '30' },
  { key: 'bitrateKbps', label: 'Bitrate cap (kbps)', min: 300, max: 50000, step: 100, placeholder: '4000' },
  { key: 'fastFps', label: 'On a LAN: frame rate (up to 240)', min: 5, max: 240, step: 1, placeholder: '60' },
  { key: 'fastBitrateKbps', label: 'On a LAN: bitrate cap', min: 300, max: 300000, step: 100, placeholder: '20000' },
] as const;

const FLAGS = [
  { key: 'allowResize', label: 'Let the browser resize the remote screen' },
  {
    key: 'virtualDisplay',
    label: 'Windows: resize with a virtual display (exact sizes; installs a virtual display driver and turns off this computer’s own screens while on)',
  },
  { key: 'clipboard', label: 'Clipboard sync' },
  { key: 'fileTransfer', label: 'File transfer' },
  { key: 'autoUpdate', label: 'Install updates automatically' },
  { key: 'thumbnails', label: 'Screen preview on the dashboard (every minute)' },
] as const;

type NumKey = (typeof NUMBERS)[number]['key'];
type FlagKey = (typeof FLAGS)[number]['key'];

export default function SettingsDialog({
  device,
  workspaces,
  onClose,
  onSaved,
}: {
  device: Device | null;
  /** Yours; desktops can move to the ones you administer. */
  workspaces: Workspace[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [nums, setNums] = useState<Record<NumKey, string>>({ fps: '', bitrateKbps: '', fastFps: '', fastBitrateKbps: '' });
  const [flags, setFlags] = useState<Record<FlagKey, boolean>>({
    allowResize: true,
    virtualDisplay: false,
    clipboard: true,
    fileTransfer: true,
    autoUpdate: true,
    thumbnails: false,
  });
  const [tags, setTags] = useState('');
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [target, setTarget] = useState('');

  useEffect(() => {
    if (!device) return;
    const s = device.settings;
    setName(device.name);
    setNums({
      fps: s.fps?.toString() ?? '',
      bitrateKbps: s.bitrateKbps?.toString() ?? '',
      fastFps: s.fastFps?.toString() ?? '',
      fastBitrateKbps: s.fastBitrateKbps?.toString() ?? '',
    });
    setFlags({
      allowResize: s.allowResize ?? true,
      virtualDisplay: s.virtualDisplay ?? false,
      clipboard: s.clipboard ?? true,
      fileTransfer: s.fileTransfer ?? true,
      autoUpdate: s.autoUpdate ?? true,
      thumbnails: s.thumbnails ?? false,
    });
    setTags(device.tags.join(', '));
    setError('');
    setConfirmRemove(false);
    setTarget(device.workspace.id);
  }, [device]);

  if (!device) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    const settings: Settings = { ...flags };
    // Empty = back to the agent's default: send nothing, and drop the stored value.
    const clear: NumKey[] = [];
    for (const { key } of NUMBERS) {
      if (nums[key] === '') {
        if (device!.settings[key] !== undefined) clear.push(key);
      } else settings[key] = Number(nums[key]);
    }
    try {
      await api('PATCH', `/api/devices/${device!.id}`, { name, settings, clear, tags: tags.split(',') });
      if (target && target !== device!.workspace.id) await api('POST', `/api/devices/${device!.id}/move`, { workspaceId: target });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function updateNow() {
    try {
      await api('POST', `/api/devices/${device!.id}/update`, {});
      toast.success('Asked the desktop to update', { description: 'It downloads the new version and switches once nobody is connected.' });
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  async function remove() {
    try {
      await api('DELETE', `/api/devices/${device!.id}`, {});
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const linkOnly = device.info.access === 'link';
  const manage = canManage(device.role);
  const moveTo = workspaces.filter((w) => canManage(w.role));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {manage ? 'Settings' : 'Details'} · {device.name}
            </DialogTitle>
            <DialogDescription>
              {linkOnly
                ? 'Access: link only (set on that machine). The dashboard shows its status but cannot connect.'
                : 'Access: members of this account can connect from the dashboard; its connect link works too. To allow only the link, run `rdesk-agent access link-only` on that machine.'}
            </DialogDescription>
          </DialogHeader>

          {!manage && <p className="text-sm text-muted-foreground">You can see and connect to this desktop; admins and owners of its team change its settings.</p>}

          <fieldset disabled={!manage} className="contents">
          <div className="grid gap-2">
            <Label htmlFor="s-name">Name</Label>
            <Input id="s-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="s-tags">Tags</Label>
            <Input id="s-tags" placeholder="e.g. office, build" value={tags} onChange={(e) => setTags(e.target.value)} />
          </div>

          {manage && moveTo.length > 1 && (
            <div className="grid gap-2">
              <Label>Workspace</Label>
              <Select value={target} onValueChange={setTarget}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {moveTo.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.personal ? 'Personal' : w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <fieldset className="grid gap-3 rounded-lg border p-3">
            <legend className="px-1 text-xs text-muted-foreground">Video</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {NUMBERS.map((n) => (
                <div key={n.key} className="grid gap-1.5">
                  <Label htmlFor={`s-${n.key}`} className="text-xs text-muted-foreground">
                    {n.label}
                  </Label>
                  <Input
                    id={`s-${n.key}`}
                    type="number"
                    min={n.min}
                    max={n.max}
                    step={n.step}
                    placeholder={n.placeholder}
                    value={nums[n.key]}
                    onChange={(e) => setNums({ ...nums, [n.key]: e.target.value })}
                  />
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">Empty = the agent's default. Applies from the next connection.</p>
          </fieldset>

          <fieldset className="grid gap-3 rounded-lg border p-3">
            <legend className="px-1 text-xs text-muted-foreground">Features</legend>
            {FLAGS.map((f) => (
              <div key={f.key} className="flex items-center justify-between gap-3">
                <Label htmlFor={`s-${f.key}`}>{f.label}</Label>
                <Switch id={`s-${f.key}`} checked={flags[f.key]} onCheckedChange={(v) => setFlags({ ...flags, [f.key]: v })} />
              </div>
            ))}
            <p className="text-xs text-muted-foreground">These apply right away.</p>
          </fieldset>

          <fieldset className="grid gap-2 rounded-lg border p-3">
            <legend className="px-1 text-xs text-muted-foreground">Version</legend>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                {versionText(device.info) ?? 'Unknown'}
                {device.info.build === 0 && <span className="text-muted-foreground"> (local build, doesn't update)</span>}
              </span>
              {manage && device.update.available && (
                <Button type="button" size="sm" variant="outline" disabled={!device.online} onClick={updateNow}>
                  Update to {versionText(device.update.latest!)}
                </Button>
              )}
            </div>
            {device.info.update?.ready && (
              <p className="text-xs text-muted-foreground">Version {device.info.update.ready} is downloaded; it switches once nobody is connected.</p>
            )}
            {device.info.update?.error && <p className="text-xs text-destructive">Last update check: {device.info.update.error}</p>}
            {!device.update.available && !device.info.update?.ready && device.update.latest && (
              <p className="text-xs text-muted-foreground">Up to date.</p>
            )}
          </fieldset>
          </fieldset>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          {manage ? (
          <DialogFooter className="items-center gap-2 sm:justify-between">
            {confirmRemove ? (
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                Remove it? Its connect link keeps working.
                <Button type="button" variant="destructive" size="sm" onClick={remove}>
                  Remove
                </Button>
              </span>
            ) : (
              <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => setConfirmRemove(true)}>
                Remove from account
              </Button>
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">Save</Button>
            </div>
          </DialogFooter>
          ) : (
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Close
              </Button>
            </DialogFooter>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
