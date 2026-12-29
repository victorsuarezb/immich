<script lang="ts">
  import FolderPicker from '#lib/folder-permissions/FolderPicker.svelte';
  import { getMoveFolders, isSameOrBelow, moveAssets, moveFolder } from '#lib/folder-permissions/api.ts';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { FormModal, Input, LoadingSpinner, Text, toastManager } from '@immich/ui';
  import { mdiFolderMoveOutline } from '@mdi/js';
  import { untrack } from 'svelte';
  import { locale } from 'svelte-i18n';

  type MoveResult = { albumId?: string; movedIds?: string[] };

  type Props = { onClose: (result?: MoveResult) => void; assetIds?: string[]; source?: string };

  let { onClose, assetIds = [], source }: Props = $props();

  const text = $derived(getFolderPermissionsText($locale));
  let folders = $state<string[] | null>(null);
  let loadError = $state<string | null>(null);
  let folder = $state('');
  let newFolder = $state(untrack(() => source?.slice(source.lastIndexOf('/') + 1) ?? ''));
  let busy = $state(false);

  const options = $derived((folders ?? []).filter((name) => !source || !isSameOrBelow(name, source)));
  const name = $derived(newFolder.trim());
  const canSubmit = $derived(!!folder && !busy && (!source || !!name));

  getMoveFolders()
    .then((result) => (folders = result.folders))
    .catch((error: Error) => (loadError = error.message));

  const move = async (): Promise<MoveResult> => {
    if (source) {
      const result = await moveFolder({ source, folder, name });
      toastManager.success(`${text.move_folder_done}: ${result.folder}`);
      return { albumId: result.albumId };
    }
    const { moved, movedIds, alreadyThere, skipped } = await moveAssets({
      assetIds,
      folder,
      ...(name && { newFolder: name }),
    });
    const notMoved = skipped - alreadyThere;
    if (moved > 0) {
      toastManager.success(`${text.move_done}: ${moved}`);
    }
    if (alreadyThere > 0) {
      toastManager.info(
        assetIds.length === 1 ? text.move_already_there_one : `${text.move_already_there}: ${alreadyThere}`,
      );
    }
    if (notMoved > 0) {
      toastManager.warning(`${notMoved} ${text.move_skipped}`);
    }
    return { movedIds };
  };

  const onSubmit = async () => {
    if (!canSubmit) {
      return;
    }
    busy = true;
    try {
      onClose(await move());
    } catch (error) {
      toastManager.danger((error as Error).message);
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  size="medium"
  title={source ? `${text.move_folder_title}: ${source}` : text.move_title}
  icon={mdiFolderMoveOutline}
  onClose={() => onClose()}
  {onSubmit}
  submitText={text.move_submit}
  disabled={!canSubmit}
>
  <div class="flex flex-col gap-3" data-testid="move-to-folder">
    <Text size="small">{source ? text.move_folder_help : text.move_help}</Text>
    {#if loadError}
      <Text color="danger">{loadError}</Text>
    {:else if !folders}
      <LoadingSpinner />
    {:else}
      <FolderPicker
        folders={options}
        bind:value={folder}
        label={source ? text.move_folder_parent : text.move_folder}
        {text}
      />
      <label class="flex flex-col gap-1">
        <Text size="small" fontWeight="semi-bold">{source ? text.move_folder_name : text.move_new_folder}</Text>
        <Input bind:value={newFolder} disabled={!folder} />
      </label>
      {#if folder}
        <Text size="small" color="muted">
          {text.contribute_saved_in}: {name ? `${folder}/${name}` : folder}
        </Text>
      {/if}
    {/if}
  </div>
</FormModal>
