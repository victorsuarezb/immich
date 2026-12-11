<script lang="ts">
  import {
    finishContribution,
    getContributionFolders,
    uploadContribution,
    type ContributionFolders,
  } from '#lib/folder-permissions/contributions.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, LoadingSpinner, Text, toastManager } from '@immich/ui';
  import { mdiImagePlusOutline, mdiUpload } from '@mdi/js';

  type Item = { file: File; status: 'pending' | 'uploading' | 'uploaded' | 'failed'; error?: string; savedAs?: string };

  let {
    text,
    initialOwnerId,
    initialAlbum = '',
  }: { text: FolderPermissionsText; initialOwnerId?: string; initialAlbum?: string } = $props();

  let data = $state<ContributionFolders | null>(null);
  let error = $state<string | null>(null);
  let ownerId = $state('');
  let album = $state('');
  let items = $state<Item[]>([]);
  let busy = $state(false);
  let input = $state<HTMLInputElement>();

  const selected = $derived(data?.folders.find((folder) => folder.ownerId === ownerId));
  const pending = $derived(items.filter((item) => item.status === 'pending' || item.status === 'failed'));
  const uploaded = $derived(items.filter((item) => item.status === 'uploaded').length);

  const load = async () => {
    try {
      data = await getContributionFolders();
      const initial = data.folders.find((folder) => folder.ownerId === initialOwnerId);
      ownerId = initial?.ownerId ?? data.folders[0]?.ownerId ?? '';
      album = initial?.albums.includes(initialAlbum) ? initialAlbum : '';
    } catch (loadError) {
      error = (loadError as Error).message;
    }
  };

  void load();

  const handleFiles = (files: FileList | null) => {
    items = [...items, ...[...(files ?? [])].map((file): Item => ({ file, status: 'pending' }))];
    if (input) {
      input.value = '';
    }
  };

  const handleUpload = async () => {
    busy = true;
    const saved: string[] = [];
    for (const item of items) {
      if (item.status === 'uploaded') {
        continue;
      }
      item.status = 'uploading';
      try {
        const { file } = await uploadContribution(ownerId, item.file, album || undefined);
        item.savedAs = file;
        item.status = 'uploaded';
        saved.push(file);
      } catch (uploadError) {
        item.status = 'failed';
        item.error = (uploadError as Error).message;
      }
    }
    try {
      if (saved.length > 0) {
        await finishContribution(ownerId, saved, album || undefined);
        toastManager.success(text.contribute_done);
      }
    } catch (finishError) {
      toastManager.danger((finishError as Error).message);
    } finally {
      busy = false;
    }
  };

  const statusText = (item: Item) =>
    item.status === 'pending'
      ? text.contribute_pending
      : item.status === 'uploading'
        ? text.contribute_uploading
        : item.status === 'uploaded'
          ? text.contribute_uploaded
          : `${text.contribute_failed}: ${item.error ?? ''}`;
</script>

<div class="m-auto flex w-full max-w-2xl flex-col gap-4 p-4" data-testid="folder-permissions-contribute">
  {#if error}
    <Text color="danger">{error}</Text>
  {:else if !data}
    <LoadingSpinner />
  {:else if data.folders.length === 0}
    <Text>{text.contribute_none}</Text>
  {:else}
    <Text>{text.contribute_help}</Text>

    <label class="flex flex-col gap-1">
      <Text size="small" fontWeight="semi-bold">{text.contribute_folder}</Text>
      <select
        class="rounded-lg border border-gray-300 bg-white p-2 dark:border-gray-700 dark:bg-gray-900"
        bind:value={ownerId}
        disabled={busy}
        onchange={() => (album = '')}
      >
        {#each data.folders as folder (folder.ownerId)}
          <option value={folder.ownerId}>{folder.path}</option>
        {/each}
      </select>
    </label>

    {#if selected}
      <label class="flex flex-col gap-1">
        <Text size="small" fontWeight="semi-bold">{text.contribute_where}</Text>
        <select
          class="rounded-lg border border-gray-300 bg-white p-2 dark:border-gray-700 dark:bg-gray-900"
          bind:value={album}
          disabled={busy}
        >
          <option value="">{text.contribute_unsorted}</option>
          {#each selected.albums as name (name)}
            <option value={name}>{name}</option>
          {/each}
        </select>
      </label>
      <Text size="small" color="muted">
        {text.contribute_saved_in}: {album || `${selected.path}/Aportaciones/${data.folderName}`}
      </Text>
    {/if}

    <input
      bind:this={input}
      class="hidden"
      type="file"
      multiple
      accept="image/*,video/*"
      data-testid="contribute-input"
      onchange={(event) => handleFiles(event.currentTarget.files)}
    />

    <div class="flex flex-wrap gap-2">
      <Button leadingIcon={mdiImagePlusOutline} variant="outline" disabled={busy} onclick={() => input?.click()}>
        {text.contribute_choose}
      </Button>
      <Button
        leadingIcon={mdiUpload}
        disabled={busy || pending.length === 0 || !ownerId}
        loading={busy}
        onclick={handleUpload}
      >
        {text.contribute_send} ({pending.length})
      </Button>
      {#if items.length > 0 && !busy}
        <Button variant="ghost" onclick={() => (items = [])}>{text.contribute_clear}</Button>
      {/if}
    </div>

    {#if items.length > 0}
      <Text size="small">{uploaded} / {items.length}</Text>
      <ul class="flex flex-col gap-1 text-sm">
        {#each items as item, index (index)}
          <li class="flex justify-between gap-2 border-b border-gray-200 py-1 dark:border-gray-700">
            <span class="truncate">{item.savedAs ?? item.file.name}</span>
            <span class={item.status === 'failed' ? 'text-red-600' : 'text-gray-500'}>{statusText(item)}</span>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>
