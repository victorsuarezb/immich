<script lang="ts">
  import MoveToFolderModal from '#lib/folder-permissions/MoveToFolderModal.svelte';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { IconButton, modalManager } from '@immich/ui';
  import { mdiFolderMoveOutline } from '@mdi/js';
  import { locale } from 'svelte-i18n';
  import { goto, invalidateAll } from '$app/navigation';

  type Props = {
    album: { id: string; albumName: string; albumUsers: { role: string; user: { id: string } }[] };
  };

  let { album }: Props = $props();

  const text = $derived(getFolderPermissionsText($locale));
  const ownerId = $derived(album.albumUsers.find(({ role }) => role === 'owner')?.user.id);
  const visible = $derived(
    authManager.authenticated && authManager.user.isAdmin && !!ownerId && ownerId !== authManager.user.id,
  );

  const onclick = async () => {
    const result = await modalManager.show(MoveToFolderModal, { source: album.albumName });
    if (!result) {
      return;
    }
    await (result.albumId === album.id ? invalidateAll() : goto(Route.albums()));
  };
</script>

{#if visible}
  <IconButton
    shape="round"
    variant="ghost"
    color="secondary"
    aria-label={text.move_folder_title}
    {onclick}
    icon={mdiFolderMoveOutline}
  />
{/if}
