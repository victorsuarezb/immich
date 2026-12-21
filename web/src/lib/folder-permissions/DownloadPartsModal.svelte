<script lang="ts">
  import { downloadPart, getPartName, type FolderDownload } from '#lib/folder-permissions/download.ts';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { getByteUnitString } from '#lib/utils/byte-units.ts';
  import { BasicModal, IconButton, Stack, Text } from '@immich/ui';
  import { mdiDownload, mdiReload } from '@mdi/js';
  import { locale } from 'svelte-i18n';
  import { SvelteSet } from 'svelte/reactivity';

  type Props = {
    download: FolderDownload;
    onClose: () => void;
  };

  const { download, onClose }: Props = $props();

  const text = $derived(getFolderPermissionsText($locale));
  const started = new SvelteSet<number>();

  const start = (index: number) => {
    downloadPart(download, index, text.download_part_of);
    started.add(index);
  };
</script>

<BasicModal title={text.download_title} {onClose}>
  <Stack gap={3}>
    <Text size="small">{text.download_parts_help}</Text>
    {#each download.archives as archive, index (archive.key)}
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <Text size="small" fontWeight="medium" class="truncate">
            {getPartName(download, index, text.download_part_of)}
          </Text>
          <Text size="tiny" color="muted">{getByteUnitString(archive.size, $locale ?? undefined)}</Text>
        </div>
        <IconButton
          color="secondary"
          variant="outline"
          shape="round"
          size="small"
          icon={started.has(index) ? mdiReload : mdiDownload}
          aria-label={`${text.download_confirm} ${getPartName(download, index, text.download_part_of)}`}
          onclick={() => start(index)}
        />
      </div>
    {/each}
  </Stack>
</BasicModal>
