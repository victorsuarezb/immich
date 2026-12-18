<script lang="ts">
  import DownloadFolderButton from '#lib/folder-permissions/DownloadFolderButton.svelte';
  import { TooltipProvider } from '@immich/ui';

  let { path }: { path: string } = $props();
</script>

<TooltipProvider>
  <DownloadFolderButton {path} />
</TooltipProvider>
