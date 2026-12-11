<script lang="ts">
  import MoveFolderButton from '#lib/folder-permissions/MoveFolderButton.svelte';
  import { TooltipProvider } from '@immich/ui';

  let { ownerId }: { ownerId: string } = $props();
</script>

<TooltipProvider>
  <MoveFolderButton
    album={{ id: 'album-1', albumName: 'Aportaciones/Madre', albumUsers: [{ role: 'owner', user: { id: ownerId } }] }}
  />
</TooltipProvider>
