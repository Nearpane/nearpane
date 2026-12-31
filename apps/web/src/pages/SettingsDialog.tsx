import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { wsLabel } from '@/components/AppShell';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { api, canManage, type Device, type Settings, type Workspace, versionText } from '@/lib/api';
import { tr, useT } from '@/lib/t';

const NUMBERS = [
  { key: 'fps', label: 'set.fps', min: 5, max: 60, step: 1, placeholder: '30' },
  { key: 'bitrateKbps', label: 'set.bitrate', min: 300, max: 50000, step: 100, placeholder: '4000' },
  { key: 'fastFps', label: 'set.fastFps', min: 5, max: 240, step: 1, placeholder: '60' },
  { key: 'fastBitrateKbps', label: 'set.fastBitrate', min: 300, max: 300000, step: 100, placeholder: '20000' },
] as const;

const FLAGS = [
  { key: 'allowResize', label: 'set.allowResize' },
  { key: 'virtualDisplay', label: 'set.virtualDisplay' },
  { key: 'clipboard', label: 'set.clipboard' },
  { key: 'fileTransfer', label: 'set.fileTransfer' },
  { key: 'autoUpdate', label: 'set.autoUpdate' },
  { key: 'thumbnails', label: 'set.thumbnails' },
] as const;

const TRANSPORTS = [
  { value: 'default', label: 'set.transportDefault' },
  { value: 'webrtcbin', label: 'set.transportStable' },
  { value: 'str0m', label: 'set.transportNew' },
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
  const t = useT();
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
  const [transport, setTransport] = useState<(typeof TRANSPORTS)[number]['value']>('default');
  const [tags, setTags] = useState('');
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [target, setTarget] = useState('');

  // Fill the form when the dialog opens, not on every new `device`: the desktop
  // page polls, and each refresh would undo what was changed but not saved yet.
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
    setTransport(s.transport ?? 'default');
    setTags(device.tags.join(', '));
    setError('');
    setConfirmRemove(false);
    setTarget(device.workspace.id);
  }, [device?.id]);

  if (!device) return null;

  const manage = canManage(device.role);
  /** Agents from before the setting would ignore it. */
  const pickTransport = !!device.info.transports?.includes('str0m');
  const moveTo = workspaces.filter((w) => canManage(w.role));
  /** The other workspace picked, if any: saving moves the desktop there. */
  const moving = moveTo.find((w) => w.id === target && w.id !== device.workspace.id);

  async function save(e: FormEvent) {
    e.preventDefault();
    const settings: Settings = { ...flags };
    // Empty = back to the agent's default: send nothing, and drop the stored value.
    const clear: (keyof Settings)[] = [];
    for (const { key } of NUMBERS) {
      if (nums[key] === '') {
        if (device!.settings[key] !== undefined) clear.push(key);
      } else settings[key] = Number(nums[key]);
    }
    if (pickTransport) {
      if (transport !== 'default') settings.transport = transport;
      else if (device!.settings.transport !== undefined) clear.push('transport');
    }
    try {
      await api('PATCH', `/api/devices/${device!.id}`, { name, settings, clear, tags: tags.split(',') });
      if (moving) {
        await api('POST', `/api/devices/${device!.id}/move`, { workspaceId: target });
        toast.success(tr('set.moved', { name: name.trim() || device!.name, to: wsLabel(moving) }));
      }
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function updateNow() {
    try {
      await api('POST', `/api/devices/${device!.id}/update`, {});
      toast.success(tr('set.updateAsked'), { description: tr('set.updateAskedDesc') });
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

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {t(manage ? 'common.settings' : 'common.details')} · {device.name}
            </DialogTitle>
            <DialogDescription>{t(linkOnly ? 'set.accessLink' : 'set.accessAccount')}</DialogDescription>
          </DialogHeader>

          {!manage && <p className="text-sm text-muted-foreground">{t('set.readOnly')}</p>}

          <fieldset disabled={!manage} className="contents">
          <div className="grid gap-2">
            <Label htmlFor="s-name">{t('set.name')}</Label>
            <Input id="s-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="s-tags">{t('set.tags')}</Label>
            <Input id="s-tags" placeholder={t('set.tagsPh')} value={tags} onChange={(e) => setTags(e.target.value)} />
          </div>

          {manage && moveTo.length > 0 && (
            <div className="grid gap-2">
              <Label htmlFor="s-workspace">{t('set.workspace')}</Label>
              <Select value={target} onValueChange={setTarget} disabled={moveTo.length < 2}>
                <SelectTrigger id="s-workspace" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {moveTo.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {wsLabel(w)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {moving ? t('set.moveOnSave', { to: wsLabel(moving) }) : t(moveTo.length < 2 ? 'set.moveNowhere' : 'set.moveHint')}
              </p>
            </div>
          )}

          <fieldset className="grid gap-3 rounded-lg border p-3">
            <legend className="px-1 text-xs text-muted-foreground">{t('set.video')}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {NUMBERS.map((n) => (
                <div key={n.key} className="grid gap-1.5">
                  <Label htmlFor={`s-${n.key}`} className="text-xs text-muted-foreground">
                    {t(n.label)}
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
            {pickTransport && (
              <div className="grid gap-1.5">
                <Label htmlFor="s-transport" className="text-xs text-muted-foreground">
                  {t('set.transport')}
                </Label>
                <Select value={transport} onValueChange={(v) => setTransport(v as typeof transport)} disabled={!manage}>
                  <SelectTrigger id="s-transport" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TRANSPORTS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {t(o.label)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{t('set.transportHint')}</p>
              </div>
            )}
            <p className="text-xs text-muted-foreground">{t('set.videoHint')}</p>
          </fieldset>

          <fieldset className="grid gap-3 rounded-lg border p-3">
            <legend className="px-1 text-xs text-muted-foreground">{t('set.features')}</legend>
            {FLAGS.map((f) => (
              <div key={f.key} className="flex items-center justify-between gap-3">
                <Label htmlFor={`s-${f.key}`}>{t(f.label)}</Label>
                <Switch id={`s-${f.key}`} checked={flags[f.key]} onCheckedChange={(v) => setFlags({ ...flags, [f.key]: v })} />
              </div>
            ))}
            <p className="text-xs text-muted-foreground">{t('set.featuresHint')}</p>
          </fieldset>

          <fieldset className="grid gap-2 rounded-lg border p-3">
            <legend className="px-1 text-xs text-muted-foreground">{t('set.version')}</legend>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                {versionText(device.info) ?? t('common.unknown')}
                {device.info.build === 0 && <span className="text-muted-foreground">{t('set.localBuild')}</span>}
              </span>
              {manage && device.update.available && (
                <Button type="button" size="sm" variant="outline" disabled={!device.online} onClick={updateNow}>
                  {t('set.updateTo', { version: versionText(device.update.latest!) ?? '' })}
                </Button>
              )}
            </div>
            {device.info.update?.ready && (
              <p className="text-xs text-muted-foreground">{t('set.downloaded', { version: device.info.update.ready })}</p>
            )}
            {device.info.update?.error && <p className="text-xs text-destructive">{t('set.lastCheck', { error: device.info.update.error })}</p>}
            {!device.update.available && !device.info.update?.ready && device.update.latest && (
              <p className="text-xs text-muted-foreground">{t('set.upToDate')}</p>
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
                {t('set.removeConfirm')}
                <Button type="button" variant="destructive" size="sm" onClick={remove}>
                  {t('common.remove')}
                </Button>
              </span>
            ) : (
              <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => setConfirmRemove(true)}>
                {t('set.removeFromAccount')}
              </Button>
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.save')}</Button>
            </div>
          </DialogFooter>
          ) : (
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t('common.close')}
              </Button>
            </DialogFooter>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
