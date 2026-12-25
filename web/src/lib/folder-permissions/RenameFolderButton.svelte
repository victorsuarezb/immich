<script lang="ts">
  import RenameFolderModal from '#lib/folder-permissions/RenameFolderModal.svelte';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
  import { IconButton, modalManager } from '@immich/ui';
  import { mdiFolderEditOutline } from '@mdi/js';
  import { locale } from 'svelte-i18n';

  type Props = {
    /** Relative to the archive, as in the names of the albums of its folders */
    path: string;
    /** Of the album, if there is one: those of the administrator are not of folders */
    ownerId?: string;
    onRename: (path: string) => Promise<unknown>;
  };

  let { path, ownerId, onRename }: Props = $props();

  const text = $derived(getFolderPermissionsText($locale));
  const visible = $derived(
    authManager.authenticated &&
      authManager.user.isAdmin &&
      ownerId !== authManager.user.id &&
      (!ownerId || folderPermissionsManager.canEdit(ownerId)) &&
      path.includes('/') &&
      folderPermissionsManager.canDownloadFolder(path),
  );

  const onclick = async () => {
    const result = await modalManager.show(RenameFolderModal, { path });
    if (result) {
      await onRename(result.to + path.slice(result.from.length));
    }
  };
</script>

{#if visible}
  <IconButton
    shape="round"
    variant="ghost"
    color="secondary"
    aria-label={text.rename_folder_title}
    {onclick}
    icon={mdiFolderEditOutline}
  />
{/if}
