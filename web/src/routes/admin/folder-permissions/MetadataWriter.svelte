<script lang="ts">
  import {
    getMetadataStatus,
    previewMetadata,
    writeMetadata,
    type MetadataField,
    type MetadataPreview,
    type MetadataStatus,
  } from '#lib/folder-permissions/api.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, LoadingSpinner, Text } from '@immich/ui';
  import { onDestroy } from 'svelte';

  let { text, pollMs = 5000 }: { text: FolderPermissionsText; pollMs?: number } = $props();

  let status = $state<MetadataStatus | null>(null);
  let preview = $state<MetadataPreview | null>(null);
  let error = $state<string | null>(null);
  let message = $state<string | null>(null);
  let loadingPreview = $state(false);
  let starting = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const fieldText = (field: MetadataField) => text[`metadata_field_${field}`];

  const stateText = (value: MetadataStatus['state']) => {
    switch (value) {
      case 'finished': {
        return text.metadata_state_finished;
      }
      case 'stopped-busy': {
        return text.metadata_state_stopped_busy;
      }
      case 'failed': {
        return text.metadata_state_failed;
      }
      default: {
        return text.metadata_state_running;
      }
    }
  };

  const refresh = async () => {
    try {
      status = await getMetadataStatus();
      error = null;
    } catch (loadError) {
      error = (loadError as Error).message;
    }
    clearTimeout(timer);
    if (status?.running) {
      timer = setTimeout(() => void refresh(), pollMs);
    }
  };

  const showPreview = async () => {
    loadingPreview = true;
    message = null;
    try {
      preview = await previewMetadata();
      error = null;
    } catch (previewError) {
      error = (previewError as Error).message;
    } finally {
      loadingPreview = false;
    }
  };

  const start = async () => {
    starting = true;
    try {
      await writeMetadata();
      message = text.metadata_started;
      preview = null;
      error = null;
      await refresh();
    } catch (startError) {
      error = (startError as Error).message;
    } finally {
      starting = false;
    }
  };

  void refresh();

  onDestroy(() => clearTimeout(timer));
</script>

<Text class="mb-4" color="muted">{text.metadata_help}</Text>

<div class="mb-4 flex flex-wrap gap-2">
  <Button size="small" color="secondary" loading={loadingPreview} onclick={() => void showPreview()}>
    {text.metadata_preview}
  </Button>
  <Button size="small" loading={starting} disabled={status?.running} onclick={() => void start()}>
    {text.metadata_write}
  </Button>
</div>

{#if error}
  <Text class="mb-4" color="danger">{error}</Text>
{/if}
{#if message}
  <Text class="mb-4">{message}</Text>
{/if}

{#if !status}
  <LoadingSpinner />
{:else}
  <section class="mb-6 rounded-xl border border-gray-200 p-4 dark:border-gray-700" data-testid="metadata-status">
    {#if status.running}
      <Text class="mb-2" fontWeight="semi-bold">{text.metadata_running}</Text>
    {/if}
    {#if status.startedAt}
      <Text>
        {text.metadata_last_run}: {new Date(status.startedAt).toLocaleString()} ({status.mode === 'nightly'
          ? text.metadata_nightly
          : text.metadata_manual}), {stateText(status.state)}
      </Text>
      <ul class="mt-2 text-sm">
        <li>{status.checked} {text.metadata_checked}</li>
        <li>{status.written} {text.metadata_written}</li>
        {#if status.sidecarsRemoved > 0}
          <li>{status.sidecarsRemoved} {text.metadata_sidecars}</li>
        {/if}
        {#if status.personTagsRemoved > 0}
          <li>{status.personTagsRemoved} {text.metadata_person_tags}</li>
        {/if}
        {#if status.failed > 0}
          <li class="text-danger">{status.failed} {text.metadata_failed}</li>
        {/if}
      </ul>
      {#if status.errors.length > 0}
        <ul class="mt-2 text-xs text-danger">
          {#each status.errors as item, index (index)}
            <li>{item}</li>
          {/each}
        </ul>
      {/if}
    {:else if !status.running}
      <Text>{text.metadata_never}</Text>
    {/if}
  </section>
{/if}

{#if preview}
  <section data-testid="metadata-preview">
    {#if preview.busy}
      <Text class="mb-2" color="warning">{text.metadata_busy}</Text>
    {/if}
    {#if preview.written === 0 && preview.sidecarsRemoved === 0 && preview.personTagsRemoved === 0}
      <Text>{text.metadata_nothing}</Text>
    {:else}
      <ul class="mb-4 text-sm">
        <li>{preview.written} {text.metadata_to_write}</li>
        {#if preview.sidecarsRemoved > 0}
          <li>{preview.sidecarsRemoved} {text.metadata_sidecars_to_remove}</li>
        {/if}
        {#if preview.personTagsRemoved > 0}
          <li>{preview.personTagsRemoved} {text.metadata_person_tags_to_remove}</li>
        {/if}
      </ul>
      <Text fontWeight="semi-bold">{text.metadata_examples}</Text>
      <ul class="mt-2 flex flex-col gap-1 text-sm">
        {#each preview.samples as sample (sample.path)}
          <li>
            <span class="font-mono">{sample.path}</span>:
            {[
              ...sample.fields.map((field) => fieldText(field)),
              ...(sample.removeSidecar ? [text.metadata_remove_sidecar] : []),
              ...sample.personTags,
            ].join(', ')}
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}
