import DeleteFromFolderModal from '#lib/folder-permissions/DeleteFromFolderModal.svelte';
import { deleteAssets, previewDeletion, type DeletionPreview } from '#lib/folder-permissions/api.ts';
import { newBatch } from '#lib/folder-permissions/repeats.ts';
import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { modalManager, toastManager } from '@immich/ui';
import { locale } from 'svelte-i18n';
import { get } from 'svelte/store';

type OwnedAsset = { id: string; ownerId: string };

const CHUNK_SIZE = 1000;

/** The photos of shared folders, only for the administrator. Their own photos have the delete button of Immich */
export const getDeletable = <T extends { ownerId: string }>(assets: T[]): T[] => {
  if (!authManager.authenticated || authManager.isSharedLink || !authManager.user.isAdmin) {
    return [];
  }
  const { id } = authManager.user;
  return assets.filter(({ ownerId }) => ownerId !== id && folderPermissionsManager.canEdit(ownerId));
};

const getChunks = (ids: string[]) =>
  Array.from({ length: Math.ceil(ids.length / CHUNK_SIZE) }, (_, index) =>
    ids.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE),
  );

const getPreview = async (chunks: string[][]): Promise<DeletionPreview> => {
  const total: DeletionPreview = { count: 0, skipped: 0, raws: [], days: 30 };
  for (const chunk of chunks) {
    const { count, skipped, raws, days } = await previewDeletion(chunk);
    total.count += count;
    total.skipped += skipped;
    total.raws.push(...raws);
    total.days = days;
  }
  return total;
};

/** Takes them out of the open view at once, whatever it is */
const leaveView = async (assetIds: string[]) => {
  await queryClient.invalidateQueries({ queryKey: QueryKeys.folderView() });
  eventManager.emit('AssetsDelete', assetIds);
};

/** Asks first. Returns whether anything was, or is being, deleted */
export const deleteFromFolders = async (assets: OwnedAsset[], onDeleted?: () => void): Promise<boolean> => {
  const text = getFolderPermissionsText(get(locale));
  const chunks = getChunks(getDeletable(assets).map(({ id }) => id));
  const others = assets.length - chunks.flat().length;
  try {
    const preview = await getPreview(chunks);
    if (preview.count === 0) {
      toastManager.warning(text.delete_nothing);
      return false;
    }
    if (!(await modalManager.show(DeleteFromFolderModal, { preview, others }))) {
      return false;
    }

    // One name for all of them, so that Changes shows and undoes them at once
    const batch = newBatch();
    let isRunning = false;
    let deleted = 0;
    let failed = 0;
    for (const chunk of chunks) {
      const result = await deleteAssets(chunk, batch);
      isRunning ||= result.running;
      deleted += result.deletedIds.length;
      failed += result.failed;
      if (result.deletedIds.length === 0) {
        continue;
      }
      onDeleted?.();
      await leaveView(result.deletedIds);
    }
    if (isRunning) {
      toastManager.success(text.delete_running, { timeout: 10_000 });
    } else if (deleted > 0) {
      toastManager.success(text.delete_done.replace('{count}', () => String(deleted)));
    }
    if (failed > 0) {
      toastManager.warning(
        text.delete_failed.replace('{count}', () => String(failed)),
        { timeout: 10_000 },
      );
    }
    return isRunning || deleted > 0;
  } catch (error) {
    toastManager.danger((error as Error).message);
    return false;
  }
};
