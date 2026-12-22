<script lang="ts">
  import { getAncestors, parentOf, sortFolders } from '#lib/folder-permissions/api.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Icon, Input, Text } from '@immich/ui';
  import { mdiChevronDown, mdiChevronRight, mdiFolderOpenOutline, mdiFolderOutline } from '@mdi/js';
  import { SvelteSet } from 'svelte/reactivity';

  type Props = { folders: string[]; value: string; label: string; text: FolderPermissionsText };

  let { folders, value = $bindable(), label, text }: Props = $props();

  const MAX_RESULTS = 200;
  const expanded = new SvelteSet<string>();
  let filter = $state('');

  const normalize = (name: string) =>
    name
      .normalize('NFD')
      .replaceAll(/\p{Diacritic}/gu, '')
      .toLowerCase();
  const needle = $derived(normalize(filter.trim()));
  const sorted = $derived(sortFolders(folders));
  const parents = $derived(new Set(folders.map((path) => parentOf(path))));
  const rows = $derived(
    needle
      ? sorted.filter((path) => normalize(path).includes(needle)).slice(0, MAX_RESULTS)
      : sorted.filter((path) => getAncestors(path).every((ancestor) => expanded.has(ancestor))),
  );

  const toggle = (path: string) => {
    if (expanded.has(path)) {
      expanded.delete(path);
    } else {
      expanded.add(path);
    }
  };

  const select = (path: string) => {
    value = path;
    for (const folder of [path, ...getAncestors(path)]) {
      expanded.add(folder);
    }
  };
</script>

<Input bind:value={filter} placeholder={text.move_filter} />
<div class="flex flex-col gap-1">
  <Text size="small" fontWeight="semi-bold">{label}</Text>
  <ul
    class="h-80 max-h-[45vh] overflow-y-auto rounded-lg border border-gray-300 p-1 dark:border-gray-700"
    aria-label={label}
  >
    {#each rows as path (path)}
      {const open = $derived(!needle && parents.has(path) && expanded.has(path))}
      <li
        class="flex items-center rounded-lg text-sm {value === path
          ? 'bg-primary/20 font-semibold'
          : 'hover:bg-gray-100 dark:hover:bg-gray-800'}"
        style:padding-inline-start={needle ? undefined : `${getAncestors(path).length * 1.25}rem`}
      >
        {#if !needle && parents.has(path)}
          <button
            type="button"
            class="p-1"
            aria-label="{open ? text.collapse : text.expand} {path}"
            aria-expanded={open}
            onclick={() => toggle(path)}
          >
            <Icon icon={open ? mdiChevronDown : mdiChevronRight} size="20" />
          </button>
        {:else if !needle}
          <span class="w-7 shrink-0"></span>
        {/if}
        <button
          type="button"
          class="flex min-w-0 grow items-center gap-2 py-1.5 ps-1 pe-2 text-start"
          title={path}
          aria-pressed={value === path}
          onclick={() => select(path)}
        >
          <Icon icon={open ? mdiFolderOpenOutline : mdiFolderOutline} size="20" class="shrink-0 text-primary" />
          <span class="wrap-anywhere">{needle ? path : path.slice(path.lastIndexOf('/') + 1)}</span>
        </button>
      </li>
    {:else}
      <li class="p-2 text-sm opacity-60">{text.no_folders}</li>
    {/each}
  </ul>
</div>
