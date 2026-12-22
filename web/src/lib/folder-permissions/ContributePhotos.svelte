<script lang="ts">
  import FolderPicker from '#lib/folder-permissions/FolderPicker.svelte';
  import { sortFolders } from '#lib/folder-permissions/api.ts';
  import {
    finishContribution,
    getContributionFolders,
    uploadContribution,
    type ContributionFolders,
    type ContributionTarget,
  } from '#lib/folder-permissions/contributions.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, Input, LoadingSpinner, Text, toastManager } from '@immich/ui';
  import { mdiImagePlusOutline, mdiUpload } from '@mdi/js';

  type Item = { file: File; status: 'pending' | 'uploading' | 'uploaded' | 'failed'; error?: string; savedAs?: string };
  type Mode = 'existing' | 'new' | 'inbox';

  let { text, initialAlbum = '' }: { text: FolderPermissionsText; initialAlbum?: string } = $props();

  let data = $state<ContributionFolders | null>(null);
  let error = $state<string | null>(null);
  let mode = $state<Mode>('existing');
  let folder = $state('');
  let newName = $state('');
  let items = $state<Item[]>([]);
  let busy = $state(false);
  let input = $state<HTMLInputElement>();

  const owners = $derived(
    new Map(
      [...(data?.folders ?? [])]
        .sort((a, b) => a.path.length - b.path.length)
        .flatMap(({ ownerId, path, albums }) => [path, ...albums].map((name) => [name, ownerId] as const)),
    ),
  );
  const folders = $derived(sortFolders([...owners.keys()]));
  const ownerId = $derived(owners.get(folder));
  const target = $derived<ContributionTarget | null>(
    mode === 'inbox'
      ? { inbox: true }
      : ownerId && (mode === 'existing' || newName.trim())
        ? { ownerId, album: folder, ...(mode === 'new' && { newFolder: newName.trim() }) }
        : null,
  );
  const savedIn = $derived(mode === 'inbox' ? data?.inbox : mode === 'new' ? `${folder}/${newName.trim()}` : folder);
  const pending = $derived(items.filter((item) => item.status === 'pending' || item.status === 'failed'));
  const uploaded = $derived(items.filter((item) => item.status === 'uploaded').length);

  const load = async () => {
    try {
      data = await getContributionFolders();
      folder = owners.has(initialAlbum) ? initialAlbum : (folders[0] ?? '');
      mode = folders.length > 0 ? 'existing' : 'inbox';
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
    if (!target) {
      return;
    }
    const destination = target;
    busy = true;
    const saved: string[] = [];
    for (const item of items) {
      if (item.status === 'uploaded') {
        continue;
      }
      item.status = 'uploading';
      try {
        const { file } = await uploadContribution(destination, item.file);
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
        await finishContribution(destination, saved);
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
  {:else if folders.length === 0 && !data.inbox}
    <Text>{text.contribute_none}</Text>
  {:else}
    <Text>{text.contribute_help}</Text>

    <fieldset class="flex flex-col gap-2" disabled={busy}>
      <legend class="mb-1"><Text fontWeight="semi-bold">{text.contribute_where}</Text></legend>
      {#if folders.length > 0}
        <label class="flex items-center gap-2">
          <input type="radio" name="mode" value="existing" bind:group={mode} />
          {text.contribute_mode_existing}
        </label>
        <label class="flex items-center gap-2">
          <input type="radio" name="mode" value="new" bind:group={mode} />
          {text.contribute_mode_new}
        </label>
      {/if}
      {#if data.inbox}
        <label class="flex items-center gap-2">
          <input type="radio" name="mode" value="inbox" bind:group={mode} />
          {text.contribute_mode_inbox}
        </label>
      {/if}
    </fieldset>

    {#if mode === 'inbox'}
      <Text size="small">{text.contribute_inbox_help}</Text>
    {:else}
      <FolderPicker
        {folders}
        bind:value={folder}
        label={mode === 'new' ? text.contribute_parent : text.contribute_folder}
        {text}
        disabled={busy}
      />
      {#if mode === 'new'}
        <label class="flex flex-col gap-1">
          <Text size="small" fontWeight="semi-bold">{text.contribute_new_name}</Text>
          <Input bind:value={newName} placeholder={text.contribute_new_placeholder} disabled={busy} />
        </label>
      {/if}
    {/if}

    {#if target && savedIn}
      <Text size="small" color="muted">{text.contribute_saved_in}: {savedIn}</Text>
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
        disabled={busy || pending.length === 0 || !target}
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
