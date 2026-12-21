<script lang="ts">
  import DownloadPartsModal from '#lib/folder-permissions/DownloadPartsModal.svelte';
  import { downloadPart, getFolderDownload } from '#lib/folder-permissions/download.ts';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
  import { getByteUnitString } from '#lib/utils/byte-units.ts';
  import { Button, modalManager, toastManager } from '@immich/ui';
  import { mdiFolderDownloadOutline } from '@mdi/js';
  import { locale } from 'svelte-i18n';

  let { path }: { path: string } = $props();

  const text = $derived(getFolderPermissionsText($locale));
  const visible = $derived(folderPermissionsManager.canDownloadFolder(path));
  let loading = $state(false);

  const describe = (totalSize: number, parts: number) => {
    const size = `${text.download_size}: ${getByteUnitString(totalSize, $locale ?? undefined)}, ${parts} ${text.download_parts}.`;
    return [text.download_help, size, parts > 1 ? text.download_parts_help : ''].filter(Boolean).join(' ');
  };

  const handleDownload = async () => {
    loading = true;
    try {
      const download = await getFolderDownload(path);
      if (download.archives.length === 0) {
        toastManager.primary(text.download_empty);
        return;
      }
      const confirmed = await modalManager.showDialog({
        title: text.download_title,
        prompt: describe(download.totalSize, download.archives.length),
        confirmText: text.download_confirm,
        icon: mdiFolderDownloadOutline,
      });
      if (!confirmed) {
        return;
      }
      if (download.archives.length === 1) {
        downloadPart(download, 0, text.download_part_of);
      } else {
        await modalManager.show(DownloadPartsModal, { download });
      }
    } catch (error) {
      toastManager.danger(`${text.download_error}: ${(error as Error).message}`);
    } finally {
      loading = false;
    }
  };
</script>

{#if visible}
  <Button
    leadingIcon={mdiFolderDownloadOutline}
    size="small"
    variant="ghost"
    color="secondary"
    {loading}
    onclick={handleDownload}
  >
    {path ? text.download_folder : text.download_all}
  </Button>
{/if}
