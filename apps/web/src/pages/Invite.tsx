import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError, api } from '@/lib/api';
import { fmt, useLang } from '@/lib/i18n';
import { rememberWorkspace } from '@/lib/workspace';

const EN = {
  title: 'Team invite',
  invitedBy: '{who} invited {email} to join {workspace} as {role}.',
  invited: 'You are invited: {email} to join {workspace} as {role}.',
  otherAccount: "You're logged in with another account. Log out and log in (or sign up) as {email} to accept.",
  join: 'Join {workspace}',
  desktops: 'Go to desktops',
  'role.owner': 'owner',
  'role.admin': 'admin',
  'role.member': 'member',
};
type Key = keyof typeof EN;

const ZH: Partial<Record<Key, string>> = {
  title: '团队邀请',
  invitedBy: '{who} 邀请 {email} 以{role}身份加入 {workspace}。',
  invited: '你收到了邀请：{email} 以{role}身份加入 {workspace}。',
  otherAccount: '你当前登录的是另一个账号。请退出后用 {email} 登录（或注册），再接受邀请。',
  join: '加入 {workspace}',
  desktops: '前往我的桌面',
  'role.owner': '所有者',
  'role.admin': '管理员',
  'role.member': '成员',
};

const RU: Partial<Record<Key, string>> = {
  title: 'Приглашение в команду',
  invitedBy: '{who} приглашает {email} в {workspace} с ролью «{role}».',
  invited: 'Вас приглашают: {email} в {workspace} с ролью «{role}».',
  otherAccount: 'Вы вошли под другим аккаунтом. Выйдите и войдите (или зарегистрируйтесь) как {email}, чтобы принять приглашение.',
  join: 'Вступить в {workspace}',
  desktops: 'К рабочим столам',
  'role.owner': 'владелец',
  'role.admin': 'администратор',
  'role.member': 'участник',
};

interface InviteInfo {
  workspace: string;
  email: string;
  role: string;
  invitedBy: string | null;
  forYou: boolean;
}

export default function Invite() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { t } = useLang(EN, { zh: ZH, ru: RU });
  const title = t('title');

  useEffect(() => {
    document.title = `${title} · Tabdoor`;
  }, [title]);

  useEffect(() => {
    api<InviteInfo>('GET', `/api/invites/${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) {
          navigate(`/login?next=${encodeURIComponent(`/invite/${token}`)}`, { replace: true });
        } else setError((e as Error).message);
      });
  }, [token, navigate]);

  async function accept() {
    setBusy(true);
    try {
      const { workspaceId } = await api<{ workspaceId: string }>('POST', `/api/invites/${encodeURIComponent(token)}/accept`, {});
      rememberWorkspace(workspaceId);
      navigate('/', { replace: true });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const roleName = (r: string) => (['owner', 'admin', 'member'].includes(r) ? t(`role.${r}` as Key) : r);

  return (
    <main className="grid min-h-svh place-items-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          {info && (
            <CardDescription>
              {fmt(t(info.invitedBy ? 'invitedBy' : 'invited'), {
                who: info.invitedBy,
                email: <b>{info.email}</b>,
                workspace: <b>{info.workspace}</b>,
                role: roleName(info.role),
              })}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {info && !info.forYou && !error && (
            <p className="text-sm text-muted-foreground">
              {fmt(t('otherAccount'), { email: info.email })}
            </p>
          )}
        </CardContent>
        <CardFooter className="gap-2">
          {info?.forYou && !error && (
            <Button variant="live" onClick={accept} disabled={busy}>
              {fmt(t('join'), { workspace: info.workspace })}
            </Button>
          )}
          <Button variant="outline" asChild>
            <Link to="/">{t('desktops')}</Link>
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}
