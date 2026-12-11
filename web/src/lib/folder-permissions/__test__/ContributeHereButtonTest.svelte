<script lang="ts">
  import ContributeHereButton from '#lib/folder-permissions/ContributeHereButton.svelte';
  import { TooltipProvider } from '@immich/ui';

  let { ownerId }: { ownerId: string } = $props();
</script>

<TooltipProvider>
  <ContributeHereButton
    album={{ albumName: 'Familia/Bodas', albumUsers: [{ role: 'owner', user: { id: ownerId } }] }}
  />
</TooltipProvider>
