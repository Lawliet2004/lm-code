import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** Commands of the organization pages. Personal use never loads this file. */
export const native = {
  policy: (workspace?: string) =>
    invoke<import('./settings').DevicePolicy>('enterprise_policy', { workspace: workspace ?? null }),
  signInOptions: (server: string, organization: string) =>
    invoke<import('./settings').SignInOptions>('enterprise_sign_in_options', { server, organization }),
  signIn: (input: { server: string; organization: string; connection?: string; code?: string }) =>
    invoke<void>('enterprise_sign_in', input),
  cancelSignIn: () => invoke<void>('enterprise_cancel_sign_in'),
  sync: () => invoke<void>('enterprise_sync'),
  signOut: () => invoke<void>('enterprise_sign_out'),
  leave: () => invoke<void>('enterprise_leave'),
  switch: (id: string) => invoke<void>('enterprise_switch', { id }),
  answer: (id: string, allow: boolean) => invoke<void>('enterprise_answer', { id, allow }),
  requestApproval: (reason: string) => invoke<void>('enterprise_request_approval', { reason }),
  request: (method: string, path: string, body?: unknown) =>
    invoke<{ ok?: unknown; error?: { code: string; message: string } }>('enterprise_request', { method, path, body: body ?? null }),
  resources: () => invoke<import('./settings').SharedResource[]>('enterprise_resources'),
  installResource: (id: string, accepted: string[] | null) =>
    invoke<void>('enterprise_install_resource', { id, accepted }),
  applyTemplate: (id: string, root: string) =>
    invoke<string[]>('enterprise_apply_template', { id, root }),
  share: (input: import('./ShareDialog').ShareInput) =>
    invoke<{ ok?: { id: string }; error?: { message: string; confirm: boolean } }>('enterprise_share', { input }),
  on: <T>(event: string, handler: (payload: T) => void) => listen<T>(event, item => handler(item.payload)),
};
