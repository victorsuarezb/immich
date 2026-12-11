<script lang="ts">
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { IconButton } from '@immich/ui';
  import { mdiImagePlusOutline } from '@mdi/js';
  import { locale } from 'svelte-i18n';
  import { goto } from '$app/navigation';

  let { album }: { album: { albumName: string; albumUsers: { role: string; user: { id: string } }[] } } = $props();

  const ownerId = $derived(
    album.albumUsers.find(({ role }) => role === 'owner')?.user.id ?? album.albumUsers[0]?.user.id ?? '',
  );

  const text = $derived(getFolderPermissionsText($locale));
  const visible = $derived(
    authManager.authenticated &&
      !!ownerId &&
      ownerId !== authManager.user.id &&
      folderPermissionsManager.canEdit(ownerId),
  );
  const href = $derived(`${Route.contribute()}?${new URLSearchParams({ ownerId, album: album.albumName })}`);
</script>

{#if visible}
  <IconButton
    shape="round"
    variant="ghost"
    color="secondary"
    aria-label={text.contribute_here}
    onclick={() => goto(href)}
    icon={mdiImagePlusOutline}
  />
{/if}
