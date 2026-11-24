// The server's JSON API (apps/server). Errors come back as {error}.

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error || `HTTP ${res.status}`, res.status);
  return data as T;
}

export interface User {
  id: string;
  email: string;
}

export interface DeviceInfo {
  hostname?: string;
  os?: string;
  desktop?: string;
  version?: string;
  screen?: [number, number];
  access?: 'account' | 'link';
}

export type Settings = Partial<{
  fps: number;
  bitrateKbps: number;
  fastFps: number;
  fastBitrateKbps: number;
  allowResize: boolean;
  clipboard: boolean;
  fileTransfer: boolean;
}>;

export type Role = 'owner' | 'admin' | 'member';
export const canManage = (role?: Role | null) => role === 'owner' || role === 'admin';

export interface Workspace {
  id: string;
  name: string;
  personal: boolean;
  role: Role;
  members: number;
  devices: number;
}

export interface Device {
  id: string;
  name: string;
  workspace: { id: string; name: string };
  /** Your role in the desktop's workspace. */
  role: Role;
  info: DeviceInfo;
  settings: Settings;
  lastSeen: string;
  online: boolean;
  active: boolean;
}
