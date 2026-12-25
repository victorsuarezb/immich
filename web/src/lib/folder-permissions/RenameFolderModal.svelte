<script lang="ts">
  import { getAncestors, renameFolder } from '#lib/folder-permissions/api.ts';
  import { getFolderPermissionsText, translateProblem } from '#lib/folder-permissions/text.ts';
  import { FormModal, Input, Text, toastManager } from '@immich/ui';
  import { mdiFolderEditOutline } from '@mdi/js';
  import { untrack } from 'svelte';
  import { locale } from 'svelte-i18n';

  type RenameResult = { from: string; to: string };

  let { onClose, path }: { onClose: (result?: RenameResult) => void; path: string } = $props();

  const text = $derived(getFolderPermissionsText($locale));
  const getName = (folder: string) => folder.slice(folder.lastIndexOf('/') + 1);

  /** The folders above can be renamed too, because some have no album. The first one is a shared folder of the NAS */
  const folders = untrack(() => [path, ...getAncestors(path)].filter((folder) => folder.includes('/')));
  let folder = $state(untrack(() => path));
  let newName = $state(untrack(() => getName(path)));
  let busy = $state(false);

  const name = $derived(newName.trim());
  const canSubmit = $derived(!busy && !!name && name !== getName(folder));

  const onSubmit = async () => {
    if (!canSubmit) {
      return;
    }
    busy = true;
    try {
      const { folder: to } = await renameFolder({ folder, name });
      toastManager.success(`${text.rename_folder_done}: ${to}`);
      onClose({ from: folder, to });
    } catch (error) {
      toastManager.danger(translateProblem(text, (error as Error).message));
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  size="medium"
  title={text.rename_folder_title}
  icon={mdiFolderEditOutline}
  onClose={() => onClose()}
  {onSubmit}
  submitText={text.rename_folder_submit}
  disabled={!canSubmit}
>
  <div class="flex flex-col gap-4" data-testid="rename-folder">
    <Text size="small">{text.rename_folder_help}</Text>
    {#if folders.length > 1}
      <fieldset class="flex flex-col gap-1">
        <legend class="mb-1 text-sm font-semibold">{text.rename_folder_which}</legend>
        {#each folders as option (option)}
          <label class="flex items-center gap-2 py-1 text-sm">
            <input
              type="radio"
              name="folder"
              value={option}
              bind:group={folder}
              onchange={() => (newName = getName(option))}
            />
            <span class="break-all">{option}</span>
          </label>
        {/each}
      </fieldset>
    {:else}
      <Text size="small" color="muted">{folder}</Text>
    {/if}
    <label class="flex flex-col gap-1">
      <Text size="small" fontWeight="semi-bold">{text.rename_folder_name}</Text>
      <Input bind:value={newName} />
    </label>
  </div>
</FormModal>
