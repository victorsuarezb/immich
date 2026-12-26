<script lang="ts">
  import {
    getPeopleFolders,
    getPeopleNames,
    isSameOrBelow,
    sortFolders,
    type FolderAppearances,
    type NamedPeople,
    type PanelUser,
    type PermissionTable,
  } from '#lib/folder-permissions/api.ts';
  import { findPersonOf, getPendingFolders, giveAccess } from '#lib/folder-permissions/appearances.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, Text } from '@immich/ui';
  import { SvelteSet } from 'svelte/reactivity';

  type Props = {
    text: FolderPermissionsText;
    table: PermissionTable;
    people: PanelUser[];
    onGive: (table: PermissionTable) => void;
  };
  let { text, table, people, onGive }: Props = $props();

  let names = $state.raw<NamedPeople[]>([]);
  let email = $state('');
  let personKey = $state('');
  let folders = $state.raw<FolderAppearances[] | null>(null);
  let isLoading = $state(false);
  let error = $state('');
  let given = $state('');
  const unticked = new SvelteSet<string>();
  const ticked = new SvelteSet<string>();

  const emails = $derived(people.map((user) => user.email.toLowerCase()));
  const nameOf = (email: string) => people.find((user) => user.email.toLowerCase() === email)?.name || email;
  const keyOf = (person: NamedPeople) => person.personIds.join(' ');

  const pending = $derived.by(() => {
    if (!email || !folders) {
      return [];
    }
    const byPath = new Map(getPendingFolders(table, folders, email, emails).map((folder) => [folder.path, folder]));
    return sortFolders([...byPath.keys()]).map((path) => byPath.get(path)!);
  });
  const appears = $derived(folders?.filter(({ photos }) => photos > 0).length ?? 0);
  // Folders that only administrators see have to be ticked on purpose
  const isSelected = ({ path, isPrivate }: { path: string; isPrivate: boolean }) =>
    isPrivate ? ticked.has(path) : !unticked.has(path);
  const selected = $derived(pending.filter((folder) => isSelected(folder)));
  const next = $derived(
    folders && selected.length > 0
      ? giveAccess(table, {
          email,
          emails,
          selected: selected.map(({ path }) => path),
          folders: folders.map(({ path }) => path),
        })
      : undefined,
  );
  const fill = (template: string, values: Record<string, string | number>) =>
    template.replaceAll(/{(\w+)}/g, (_, key: string) => String(values[key]));
  const MANY_FOLDERS = 5;
  /** A folder with many inside where this person is not: each one needs its own permissions to stay closed */
  const countInside = (path: string) => {
    const open = new Set(selected.map((folder) => folder.path));
    return (folders ?? []).filter((folder) => !open.has(folder.path) && isSameOrBelow(folder.path, path)).length;
  };
  const sum = (key: 'photos' | 'total') => selected.reduce((total, folder) => total + folder[key], 0);

  const setSelected = (path: string, value: boolean) => {
    if (value) {
      ticked.add(path);
      unticked.delete(path);
    } else {
      ticked.delete(path);
      unticked.add(path);
    }
  };

  const selectAll = (value: boolean) => {
    for (const { path } of pending) {
      setSelected(path, value);
    }
  };

  const loadFolders = async (key: string) => {
    personKey = key;
    folders = null;
    error = '';
    ticked.clear();
    unticked.clear();
    if (!key) {
      isLoading = false;
      return;
    }
    isLoading = true;
    try {
      const found = await getPeopleFolders(key.split(' '));
      if (personKey === key) {
        folders = found;
      }
    } catch (error_) {
      if (personKey === key) {
        error = (error_ as Error).message;
      }
    } finally {
      if (personKey === key) {
        isLoading = false;
      }
    }
  };

  const chooseUser = async (value: string) => {
    email = value;
    given = '';
    await loadFolders('');
    if (!value) {
      return;
    }
    try {
      names = await getPeopleNames();
    } catch (error_) {
      error = (error_ as Error).message;
      return;
    }
    const person = findPersonOf(names, nameOf(value));
    if (person && email === value && !personKey) {
      await loadFolders(keyOf(person));
    }
  };

  const give = () => {
    if (!next) {
      return;
    }
    given = fill(text.appearance_given, { name: nameOf(email), count: selected.length });
    onGive(next);
    email = '';
    void loadFolders('');
  };
</script>

<div
  class="rounded-xl border border-gray-200 p-4 text-sm dark:border-gray-700"
  data-testid="folder-permissions-appearances"
>
  <Text fontWeight="bold">{text.appearance_title}</Text>
  <Text size="small" color="muted" class="mb-3 max-w-5xl">{text.appearance_help}</Text>
  <div class="flex flex-wrap items-center gap-x-6 gap-y-2">
    <label class="flex items-center gap-2">
      {text.appearance_user}
      <select
        class="rounded-lg border border-gray-300 bg-transparent px-2 py-1 dark:border-gray-600"
        value={email}
        onchange={(event) => chooseUser(event.currentTarget.value)}
      >
        <option class="bg-light text-dark" value="">—</option>
        {#each people as user (user.id)}
          <option class="bg-light text-dark" value={user.email.toLowerCase()}>{user.name || user.email}</option>
        {/each}
      </select>
    </label>
    {#if email}
      <label class="flex items-center gap-2">
        {text.appearance_person}
        <select
          class="rounded-lg border border-gray-300 bg-transparent px-2 py-1 dark:border-gray-600"
          value={personKey}
          onchange={(event) => loadFolders(event.currentTarget.value)}
        >
          <option class="bg-light text-dark" value="">—</option>
          {#each names as person (keyOf(person))}
            <option class="bg-light text-dark" value={keyOf(person)}>{person.name}</option>
          {/each}
        </select>
      </label>
    {/if}
  </div>

  {#if error}
    <Text class="mt-3" color="danger">{error}</Text>
  {:else if isLoading}
    <Text class="mt-3">{text.appearance_loading}</Text>
  {:else if folders && appears === 0}
    <Text class="mt-3">{text.appearance_nobody}</Text>
  {:else if folders && pending.length === 0}
    <Text class="mt-3">{fill(text.appearance_already, { count: appears })}</Text>
  {:else if folders}
    <div class="mt-3 flex flex-wrap gap-2">
      <Button size="small" variant="ghost" onclick={() => selectAll(true)}>
        {text.appearance_all}
      </Button>
      <Button size="small" variant="ghost" onclick={() => selectAll(false)}>
        {text.appearance_none}
      </Button>
    </div>
    <div class="my-2 flex max-h-96 flex-col gap-1 overflow-auto">
      {#each pending as folder (folder.path)}
        {const inside = $derived(isSelected(folder) ? countInside(folder.path) : 0)}
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            checked={isSelected(folder)}
            onchange={(event) => setSelected(folder.path, event.currentTarget.checked)}
          />
          <span>{folder.path}</span>
          <span class="opacity-60">
            ({fill(text.appearance_count, { photos: folder.photos, total: folder.total })}{folder.isPrivate
              ? `; ${text.appearance_private}`
              : ''}{inside > MANY_FOLDERS ? `; ${fill(text.appearance_inside, { count: inside })}` : ''})
          </span>
        </label>
      {/each}
    </div>
    {#if appears > pending.length}
      <Text>{fill(text.appearance_already_some, { count: appears - pending.length })}</Text>
    {/if}
    {#if next}
      <Text>
        {fill(text.appearance_summary, { total: sum('total'), photos: sum('photos') })}
      </Text>
      <Text>{fill(text.appearance_units, { count: next.units.length - table.units.length })}</Text>
    {/if}
    <Button class="mt-3" size="small" variant="outline" onclick={give} disabled={!next}>{text.appearance_give}</Button>
  {:else if given}
    <Text class="mt-3">{given}</Text>
  {/if}
</div>
