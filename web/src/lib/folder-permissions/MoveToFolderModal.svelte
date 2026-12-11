<script lang="ts">
  import { getMoveFolders, moveAssets } from '#lib/folder-permissions/api.ts';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { FormModal, Input, LoadingSpinner, Text, toastManager } from '@immich/ui';
  import { mdiFolderMoveOutline } from '@mdi/js';
  import { locale } from 'svelte-i18n';

  type Props = { onClose: (moved?: boolean) => void; assetIds: string[] };

  let { onClose, assetIds }: Props = $props();

  const text = $derived(getFolderPermissionsText($locale));
  let folders = $state<string[] | null>(null);
  let loadError = $state<string | null>(null);
  let filter = $state('');
  let folder = $state('');
  let newFolder = $state('');
  let busy = $state(false);

  const normalize = (value: string) =>
    value
      .normalize('NFD')
      .replaceAll(/\p{Diacritic}/gu, '')
      .toLowerCase();
  const visible = $derived(
    (folders ?? []).filter((name) => normalize(name).includes(normalize(filter.trim()))).slice(0, 200),
  );

  getMoveFolders()
    .then((result) => (folders = result.folders))
    .catch((error: Error) => (loadError = error.message));

  const onSubmit = async () => {
    if (!folder || busy) {
      return;
    }
    busy = true;
    try {
      const { moved, skipped } = await moveAssets({
        assetIds,
        folder,
        ...(newFolder.trim() && { newFolder: newFolder.trim() }),
      });
      toastManager.success(`${text.move_done}: ${moved}`);
      if (skipped > 0) {
        toastManager.warning(`${skipped} ${text.move_skipped}`);
      }
      onClose(true);
    } catch (error) {
      toastManager.danger((error as Error).message);
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  size="medium"
  title={text.move_title}
  icon={mdiFolderMoveOutline}
  {onClose}
  {onSubmit}
  submitText={text.move_submit}
  disabled={!folder || busy}
>
  <div class="flex flex-col gap-3" data-testid="move-to-folder">
    <Text size="small">{text.move_help}</Text>
    {#if loadError}
      <Text color="danger">{loadError}</Text>
    {:else if !folders}
      <LoadingSpinner />
    {:else}
      <Input bind:value={filter} placeholder={text.move_filter} />
      <div class="flex flex-col gap-1">
        <Text size="small" fontWeight="semi-bold">{text.move_folder}</Text>
        <div class="max-h-64 overflow-y-auto rounded-lg border border-gray-300 dark:border-gray-700" role="listbox">
          {#each visible as name (name)}
            <button
              type="button"
              role="option"
              aria-selected={folder === name}
              class="block w-full px-3 py-1 text-start text-sm hover:bg-gray-100 dark:hover:bg-gray-800 {folder === name
                ? 'bg-primary/20 font-semibold'
                : ''}"
              onclick={() => (folder = name)}
            >
              {name}
            </button>
          {/each}
        </div>
      </div>
      <label class="flex flex-col gap-1">
        <Text size="small" fontWeight="semi-bold">{text.move_new_folder}</Text>
        <Input bind:value={newFolder} disabled={!folder} />
      </label>
      {#if folder}
        <Text size="small" color="muted">
          {text.contribute_saved_in}: {newFolder.trim() ? `${folder}/${newFolder.trim()}` : folder}
        </Text>
      {/if}
    {/if}
  </div>
</FormModal>
