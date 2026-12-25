import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
import { getBaseUrl } from '@immich/sdk';
import { toastManager } from '@immich/ui';
import { locale } from 'svelte-i18n';
import { get } from 'svelte/store';

export type PhotoTurn = 90 | 270 | 'mirror';

type RotationResult = {
  running: boolean;
  rotated: number;
  skipped: { id: string; reason: 'format' | 'edited' | 'own' | 'missing' | 'failed' }[];
};

const requestRotation = async (assetIds: string[], turn: PhotoTurn): Promise<RotationResult> => {
  const response = await fetch(`${getBaseUrl()}/folder-permissions/rotation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(turn === 'mirror' ? { assetIds, mirror: true } : { assetIds, angle: turn }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((body as { message?: string }).message ?? response.statusText);
  }
  return body as RotationResult;
};

const CHUNK_SIZE = 1000;

/** The files of shared folders. For their own photos people have the editor of Immich */
export const canRotate = (assets: { ownerId: string }[], userId: string) =>
  assets.some(({ ownerId }) => ownerId !== userId) &&
  assets.every(({ ownerId }) => folderPermissionsManager.canEdit(ownerId));

export const rotateAssets = async (assetIds: string[], turn: PhotoTurn): Promise<boolean> => {
  const text = getFolderPermissionsText(get(locale));
  try {
    const total: RotationResult = { running: false, rotated: 0, skipped: [] };
    for (let index = 0; index < assetIds.length; index += CHUNK_SIZE) {
      const result = await requestRotation(assetIds.slice(index, index + CHUNK_SIZE), turn);
      total.running ||= result.running;
      total.rotated += result.rotated;
      total.skipped.push(...result.skipped);
    }
    if (total.rotated > 0) {
      const [done, running] =
        turn === 'mirror' ? [text.mirror_done, text.mirror_running] : [text.rotate_done, text.rotate_running];
      const message = total.running ? running : done;
      toastManager.success(message.replace('{count}', () => String(total.rotated)));
    }
    for (const reason of new Set(total.skipped.map((skip) => skip.reason))) {
      const count = total.skipped.filter((skip) => skip.reason === reason).length;
      const isFormat = turn === 'mirror' && reason === 'format';
      const why = isFormat ? text.mirror_skip_format : text[`rotate_skip_${reason}`];
      const title = turn === 'mirror' ? text.mirror_skipped : text.rotate_skipped;
      toastManager.warning(`${title} (${count}): ${why}`, { timeout: 10_000 });
    }
    return total.rotated > 0;
  } catch (error) {
    toastManager.danger((error as Error).message);
    return false;
  }
};
