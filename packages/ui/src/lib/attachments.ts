import type { Agent, UploadRes } from '@axo/protocol';
import type { NodeClient } from './client.ts';

/**
 * Composer attachments. Messages are text, so a file is uploaded into the agent's folder under
 * .axo/uploads/ and its absolute path goes into the message; Claude reads images and files by path.
 */
export const UPLOAD_DIR = '.axo/uploads';
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** Timestamped, filesystem-safe name so repeated "image.png" pastes don't overwrite each other. */
export function attachmentName(name: string, now = new Date()): string {
  const safe = name.replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(-80) || 'file';
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  return `${stamp}-${safe}`;
}

/** The text sent for a message with attachments. */
export function withAttachments(text: string, paths: string[]): string {
  if (!paths.length) return text;
  const list = paths.map((p) => `- ${p}`).join('\n');
  return `${text ? `${text}\n\n` : ''}Attached file${paths.length > 1 ? 's' : ''}:\n${list}`;
}

const readBase64 = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});

/** Upload files into the agent's folder; returns their absolute paths. */
export async function uploadAttachments(client: NodeClient, agent: Agent, files: File[]): Promise<string[]> {
  const big = files.find((f) => f.size > MAX_ATTACHMENT_BYTES);
  if (big) throw new Error(`${big.name} is over ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`);
  const list = await Promise.all(files.map(async (f) => ({ name: attachmentName(f.name || 'pasted.png'), content: await readBase64(f) })));
  // Keep uploads out of git without touching the project's own .gitignore.
  list.push({ name: '.gitignore', content: btoa('*\n') });
  const res = await client.post<UploadRes>(`/projects/${agent.projectId}/files/upload?agent=${encodeURIComponent(agent.id)}`, { dir: UPLOAD_DIR, files: list });
  const root = agent.workdir.replace(/\/+$/, '');
  return res.uploaded.filter((u) => !u.path.endsWith('/.gitignore')).map((u) => `${root}/${u.path}`);
}

/** Split a sent message back into its text and attachment paths (the inverse of withAttachments). */
export function parseAttachments(message: string): { text: string; paths: string[] } {
  const m = message.match(/(?:^|\n\n)Attached files?:\n((?:- .+(?:\n|$))+)$/);
  if (!m) return { text: message, paths: [] };
  return { text: message.slice(0, m.index).trim(), paths: m[1].split('\n').filter(Boolean).map((l) => l.slice(2).trim()) };
}

/** An attachment's path relative to the agent's folder (what the file API wants), or null if it lives elsewhere. */
export function relativeToWorkdir(workdir: string, path: string): string | null {
  const root = workdir.replace(/\/+$/, '') + '/';
  return path.startsWith(root) ? path.slice(root.length) : null;
}

/** "20261201-124212-Screenshot.png" → "Screenshot.png" (drop the upload timestamp). */
export const displayName = (path: string) => (path.split('/').pop() ?? path).replace(/^\d{8}-\d{6}-/, '');
