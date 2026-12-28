import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { Card, CardContent } from '@/components/ui/card';
import { api } from '@/lib/api';
import { useLang } from '@/lib/i18n';
import { RemoteScreen } from './Remote';

const EN = {
  cantOpen: 'Can’t open this link',
  askNew: 'Ask whoever sent it for a new one.',
  opening: 'Opening…',
};
type Key = keyof typeof EN;
const ZH: Partial<Record<Key, string>> = { cantOpen: '打不开这个链接', askNew: '请向发链接给你的人要一个新的。', opening: '正在打开…' };
const RU: Partial<Record<Key, string>> = { cantOpen: 'Не удаётся открыть ссылку', askNew: 'Попросите отправителя прислать новую.', opening: 'Открываем…' };

/** /s/<token>: a share link. No account needed; the server vouches for it. */
export default function SharePage() {
  const { token = '' } = useParams();
  const [share, setShare] = useState<{ deviceId: string; name: string } | null>(null);
  const [error, setError] = useState('');
  const { t } = useLang(EN, { zh: ZH, ru: RU });

  useEffect(() => {
    api<{ share: { deviceId: string; name: string } }>('GET', `/api/shares/${encodeURIComponent(token)}`).then(
      ({ share }) => {
        setShare(share);
        document.title = `${share.name} · Tabdoor`;
      },
      (e) => setError((e as Error).message),
    );
  }, [token]);

  if (share) return <RemoteScreen deviceId={share.deviceId} shareToken={token} />;
  return (
    <div className="dark grid min-h-svh place-items-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-md text-center">
        <CardContent className="grid gap-2">
          {error ? (
            <>
              <p className="font-medium text-destructive">{t('cantOpen')}</p>
              <p className="text-sm text-muted-foreground">{error}. {t('askNew')}</p>
            </>
          ) : (
            <p className="flex items-center justify-center gap-2.5 text-sm text-muted-foreground">
              <span className="live-pulse size-2 rounded-full bg-tally" aria-hidden />
              {t('opening')}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
