<script lang="ts">
  import type { DeletionPreview } from '#lib/folder-permissions/api.ts';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { ConfirmModal, Text } from '@immich/ui';
  import { mdiDeleteOutline } from '@mdi/js';
  import { locale } from 'svelte-i18n';

  type Props = { preview: DeletionPreview; others: number; onClose: (confirmed?: boolean) => void };

  let { preview, others, onClose }: Props = $props();

  const MAX_NAMES = 5;

  const text = $derived(getFolderPermissionsText($locale));
  const withCount = (message: string, count: number) => message.replace('{count}', () => String(count));
  const rawNames = $derived(preview.raws.slice(0, MAX_NAMES).join(', ') + (preview.raws.length > MAX_NAMES ? '…' : ''));
</script>

<ConfirmModal
  title={text.delete_title}
  icon={mdiDeleteOutline}
  confirmText={withCount(text.delete_submit, preview.count)}
  {onClose}
>
  {#snippet prompt()}
    <div class="flex flex-col gap-3" data-testid="delete-from-folder">
      <Text fontWeight="semi-bold">{withCount(text.delete_count, preview.count)}</Text>
      <Text>{text.delete_help.replace('{days}', () => String(preview.days))}</Text>
      {#if preview.raws.length > 0}
        <Text>{withCount(text.delete_raws, preview.raws.length)} <span class="wrap-break-word">{rawNames}</span></Text>
      {/if}
      {#if others > 0}
        <Text>{withCount(text.delete_own, others)}</Text>
      {/if}
      {#if preview.skipped > 0}
        <Text color="danger">{withCount(text.delete_missing, preview.skipped)}</Text>
      {/if}
    </div>
  {/snippet}
</ConfirmModal>
