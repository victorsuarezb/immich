<script lang="ts">
  import {
    findUnit,
    getAncestors,
    getEffectiveLevel,
    getGroupLevel,
    getInheritedAccess,
    getPanel,
    getSaveStatus,
    parentOf,
    saveTable,
    sortFolders,
    type AccessLevel,
    type ApplyResult,
    type LevelSetting,
    type Panel,
    type PanelUser,
    type PermissionTable,
    type SaveStatus,
  } from '#lib/folder-permissions/api.ts';
  import { getFolderViewPaths, getFolderViewTarget } from '#lib/folder-permissions/folder-view.ts';
  import { createUnit, getSubgroups, isSubgroup } from '#lib/folder-permissions/groups.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Route } from '#lib/route.ts';
  import { TreeNode } from '#lib/utils/tree-utils.ts';
  import { Button, Heading, Icon, LoadingSpinner, Text, toastManager } from '@immich/ui';
  import { mdiChevronDown, mdiChevronRight, mdiOpenInNew } from '@mdi/js';
  import { onDestroy } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import AppearanceAccess from './AppearanceAccess.svelte';
  import CopyPermissions from './CopyPermissions.svelte';
  import GroupCard from './GroupCard.svelte';

  let { text }: { text: FolderPermissionsText } = $props();

  let panel = $state<Panel | null>(null);
  let table = $state<PermissionTable | null>(null);
  let loadError = $state<string | null>(null);
  let saving = $state(false);
  let stillApplying = $state(false);
  let closed = false;
  let problems = $state<string[]>([]);
  let result = $state<ApplyResult | null>(null);
  let groupsOpen = $state(false);
  let newGroup = $state('');
  let query = $state('');
  let onlyShared = $state(false);
  let checkEmail = $state('');
  let photoTree = $state.raw<TreeNode | null>(null);
  const expanded = new SvelteSet<string>();
  const openGroups = new SvelteSet<string>();

  const load = async () => {
    try {
      const data = await getPanel();
      table = structuredClone(data.table);
      panel = data;
      for (const { path } of data.table.units) {
        for (const ancestor of getAncestors(path)) {
          expanded.add(ancestor);
        }
      }
      loadError = null;
    } catch (error) {
      loadError = (error as Error).message;
    }
  };

  const loadPhotoTree = async () => {
    try {
      photoTree = TreeNode.fromPaths(await getFolderViewPaths());
    } catch {
      photoTree = null;
    }
  };

  const STATUS_INTERVAL_MS = 3000;
  const waitUntilApplied = async (status: SaveStatus) => {
    while (status.running && !closed) {
      stillApplying = true;
      await new Promise((resolve) => setTimeout(resolve, STATUS_INTERVAL_MS));
      status = await getSaveStatus().catch(() => status);
    }
    stillApplying = false;
    return status;
  };

  const showResult = async (status: SaveStatus) => {
    const { applied = true, actions = [], warnings = [], errors = [] } = await waitUntilApplied(status);
    if (closed) {
      return;
    }
    result = { applied, actions, warnings, errors };
    if (errors.length > 0) {
      problems = errors;
    } else {
      toastManager.success(text.saved);
    }
    await Promise.all([load(), loadPhotoTree()]);
  };

  const resume = async () => {
    const status = await getSaveStatus().catch(() => ({ running: false }));
    if (!status.running) {
      return;
    }
    saving = true;
    await showResult(status);
    saving = false;
  };

  onDestroy(() => (closed = true));
  void load();
  void loadPhotoTree();
  void resume();

  const plain = $derived($state.snapshot(table) as PermissionTable | null);
  const people = $derived(panel?.users.filter((user) => !user.isAdmin) ?? []);
  const groupNames = $derived(table ? Object.keys(table.groups).sort((a, b) => a.localeCompare(b)) : []);
  const folders = $derived.by(() => {
    if (!panel || !table) {
      return [];
    }
    const extra = table.units.map(({ path }) => path).filter((path) => !panel?.folders.includes(path));
    return sortFolders([...panel.folders, ...extra]);
  });

  const parents = $derived(new Set(folders.map((path) => parentOf(path))));
  const NO_GROUP = '';
  const membersOf = (group: string) =>
    group === NO_GROUP
      ? people.filter((user) => groupNames.every((name) => !table?.groups[name].includes(user.email.toLowerCase())))
      : people.filter((user) => table?.groups[group]?.includes(user.email.toLowerCase()));
  const subgroupsOf = (group: string) => (plain ? getSubgroups(plain, group) : []);
  const topGroups = $derived(groupNames.filter((group) => plain && !isSubgroup(plain, group)));
  const groupTree = $derived(topGroups.flatMap((group) => [group, ...subgroupsOf(group)]));
  type TableColumn = { group: string; user?: PanelUser };
  const getColumns = (group: string): TableColumn[] => [
    { group },
    ...(openGroups.has(group)
      ? [
          ...subgroupsOf(group).flatMap((name) => getColumns(name)),
          ...membersOf(group).map((user) => ({ group, user })),
        ]
      : []),
  ];
  const columns = $derived(
    [...topGroups, ...(membersOf(NO_GROUP).length > 0 ? [NO_GROUP] : [])].flatMap((group) => getColumns(group)),
  );
  const getExceptions = (path: string, group: string): string[] => {
    const own = getOwnUnit(path);
    const current = plain;
    if (!current || !own) {
      return [];
    }
    const groupLevel = getGroupLevel(current, path, group);
    const subgroups = subgroupsOf(group).filter((name) => getGroupLevel(current, path, name) !== groupLevel);
    const members = membersOf(group).filter((user) => {
      const email = user.email.toLowerCase();
      const setting = own.people[email];
      if (setting === 'inherit') {
        return getEffectiveLevel(current, path, email) !== groupLevel;
      }
      return !!setting || getGroupLevel(current, path, group, email) !== groupLevel;
    });
    const nested = subgroupsOf(group).flatMap((name): string[] => getExceptions(path, name));
    return [...subgroups, ...nested, ...members.map((user) => user.name || user.email)];
  };
  const toggleGroup = (group: string) => {
    if (openGroups.has(group)) {
      openGroups.delete(group);
    } else {
      openGroups.add(group);
    }
  };

  const countPeople = (group: string): number =>
    new Set([group, ...subgroupsOf(group)].flatMap((name) => membersOf(name).map(({ id }) => id))).size;

  const flat = $derived(query.trim().length > 0 || onlyShared);
  const rows = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    return folders.filter((path) => {
      if (onlyShared && !getOwnUnit(path)) {
        return false;
      }
      if (needle) {
        return path.toLowerCase().includes(needle);
      }
      return onlyShared || getAncestors(path).every((ancestor) => expanded.has(ancestor));
    });
  });

  const toggleExpanded = (path: string) => {
    if (expanded.has(path)) {
      expanded.delete(path);
    } else {
      expanded.add(path);
    }
  };

  const expandAll = () => {
    for (const path of parents) {
      expanded.add(path);
    }
  };

  const levelText = (level: AccessLevel) => (level === 'edit' ? text.edit : level === 'view' ? text.view : text.none);
  const levelColors: Record<AccessLevel, string> = {
    none: 'border-red-300 bg-red-100 text-red-800 dark:border-red-700 dark:bg-red-950 dark:text-red-200',
    view: 'border-yellow-400 bg-yellow-100 text-yellow-900 dark:border-yellow-600 dark:bg-yellow-950 dark:text-yellow-200',
    edit: 'border-green-400 bg-green-100 text-green-900 dark:border-green-700 dark:bg-green-950 dark:text-green-200',
  };

  const getOwnUnit = (path: string) => table?.units.find((unit) => unit.path.toLowerCase() === path.toLowerCase());
  const depth = (path: string) => path.split('/').length - 1;
  const leaf = (path: string) => path.split('/').at(-1) ?? path;
  const shortName = (path: string) => {
    const name = leaf(path);
    return name.length > 22 ? `${name.slice(0, 21).trimEnd()}…` : name;
  };

  const addGroup = () => {
    const name = newGroup.trim();
    if (!table || !name || Object.hasOwn(table.groups, name)) {
      return;
    }
    table.groups[name] = [];
    newGroup = '';
  };

  const toggleOwn = (path: string) => {
    if (!table) {
      return;
    }
    if (getOwnUnit(path)) {
      table.units = table.units.filter((unit) => unit.path.toLowerCase() !== path.toLowerCase());
      return;
    }
    const emails = people.map((user) => user.email.toLowerCase());
    table.units.push(createUnit(table, path, emails));
  };

  const BY_GROUP = 'by_group';
  const setLevel = (path: string, kind: 'groups' | 'people', key: string, level: LevelSetting | typeof BY_GROUP) => {
    const unit = getOwnUnit(path);
    if (!unit) {
      return;
    }
    if (level === BY_GROUP || (kind === 'groups' && level === 'none')) {
      delete unit[kind][key];
    } else {
      unit[kind][key] = level;
    }
  };

  const handleSave = async () => {
    if (!table) {
      return;
    }
    saving = true;
    problems = [];
    result = null;
    try {
      await showResult(await saveTable(table));
    } catch (error) {
      problems = (error as Error).message.split('\n');
    } finally {
      saving = false;
    }
  };
</script>

{#snippet levelSelect(
  table: PermissionTable,
  path: string,
  kind: 'groups' | 'people',
  key: string,
  value: LevelSetting | undefined,
)}
  {const setting = $derived(value ?? (kind === 'people' ? BY_GROUP : 'none'))}
  {const above = $derived(findUnit(table, parentOf(path)))}
  {const inherited = $derived(
    kind === 'people'
      ? { level: getEffectiveLevel(table, parentOf(path), key), group: key }
      : getInheritedAccess(table, path, key),
  )}
  {const level = $derived(kind === 'people' ? getEffectiveLevel(table, path, key) : getGroupLevel(table, path, key))}
  {const source = $derived(
    inherited.group === key
      ? { short: `${text.same_as} ${above ? shortName(above.path) : text.folder_above}`, full: above?.path }
      : { short: `${text.follows} ${inherited.group}`, full: undefined },
  )}
  <select
    class="w-full max-w-72 min-w-24 rounded-lg border px-2 py-1 text-sm text-ellipsis {levelColors[level]}"
    class:border-dashed={setting === 'inherit' || setting === BY_GROUP}
    title={setting === 'inherit' ? (source.full ? `${text.same_as} ${source.full}` : source.short) : undefined}
    value={setting}
    onchange={(event) => setLevel(path, kind, key, event.currentTarget.value as LevelSetting | typeof BY_GROUP)}
  >
    {#if above || setting === 'inherit' || (kind === 'groups' && isSubgroup(table, key))}
      <option class="bg-light text-dark" value="inherit">
        {levelText(inherited.level)}, {source.short.charAt(0).toLowerCase() + source.short.slice(1)}
      </option>
    {/if}
    {#if kind === 'people'}
      <option class="bg-light text-dark" value={BY_GROUP}>
        {setting === BY_GROUP ? `${levelText(level)}, ${text.by_group.toLowerCase()}` : text.by_group}
      </option>
    {/if}
    <option class="bg-light text-dark" value="none">{text.none}</option>
    <option class="bg-light text-dark" value="view">{text.view}</option>
    <option class="bg-light text-dark" value="edit">{text.edit}</option>
  </select>
{/snippet}

{#snippet folderName(path: string, name: string)}
  {const target = $derived(photoTree ? getFolderViewTarget(photoTree, path) : path)}
  {#if target === null}
    <span title="{path} · {text.folder_without_photos}">{name}</span>
  {:else}
    <a
      class="group/folder underline-offset-2 hover:underline focus-visible:underline"
      href={Route.folders({ path: target })}
      target="_blank"
      rel="noreferrer"
      title="{path} · {text.open_folder}"
    >
      {name}
      <Icon
        icon={mdiOpenInNew}
        size="14"
        class="inline opacity-0 group-hover/folder:opacity-60 group-focus-visible/folder:opacity-60"
        aria-hidden
      />
    </a>
  {/if}
{/snippet}

{#if loadError}
  <Text color="danger">{text.load_error}: {loadError}</Text>
{:else if !panel || !table || !plain}
  <LoadingSpinner />
{:else}
  <section class="mb-10" inert={saving}>
    <Heading size="small" class="mb-1">
      <button
        type="button"
        class="inline-flex items-center gap-1"
        aria-expanded={groupsOpen}
        onclick={() => (groupsOpen = !groupsOpen)}
      >
        <Icon icon={groupsOpen ? mdiChevronDown : mdiChevronRight} size="22" />
        {text.groups}
        <span class="font-normal opacity-60">({groupNames.length})</span>
      </button>
    </Heading>
    <Text size="small" color="muted" class="max-w-5xl">{groupsOpen ? text.groups_help : text.groups_closed}</Text>

    {#if groupsOpen}
      <div class="mt-4 flex flex-col gap-4">
        {#each groupTree as group (group)}
          <GroupCard {text} table={plain} {people} {group} onChange={(changed) => (table = changed)} />
        {/each}

        <div class="flex items-center gap-2">
          <input
            class="rounded-lg border border-gray-300 bg-transparent px-3 py-2 text-sm dark:border-gray-600"
            placeholder={text.new_group}
            bind:value={newGroup}
            onkeydown={(event) => event.key === 'Enter' && addGroup()}
          />
          <Button size="small" variant="outline" onclick={addGroup} disabled={!newGroup.trim()}>
            {text.add_group}
          </Button>
        </div>

        <CopyPermissions {text} table={plain} {people} {levelText} onCopy={(copied) => (table = copied)} />

        <AppearanceAccess {text} table={plain} {people} onGive={(given) => (table = given)} />
      </div>
    {/if}
  </section>

  <section class="mb-4" inert={saving}>
    <Heading size="small" class="mb-1">{text.folders}</Heading>
    <Text size="small" color="muted" class="mb-4 max-w-5xl">{text.folders_help}</Text>

    <div class="flex max-h-[max(calc(100dvh-17.5rem),22rem)] flex-col" data-testid="folder-permissions-panel">
      <div class="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <input
          class="rounded-lg border border-gray-300 bg-transparent px-3 py-2 dark:border-gray-600"
          placeholder={text.search}
          type="search"
          bind:value={query}
        />
        <label class="flex items-center gap-2">
          <input type="checkbox" bind:checked={onlyShared} />
          {text.only_shared}
        </label>
        <label class="flex items-center gap-2">
          {text.check_access}
          <select
            class="rounded-lg border border-gray-300 bg-transparent px-2 py-1 dark:border-gray-600"
            bind:value={checkEmail}
          >
            <option value="">—</option>
            {#each people as user (user.id)}
              <option value={user.email.toLowerCase()}>{user.name || user.email}</option>
            {/each}
          </select>
        </label>
        {#if !flat}
          <Button size="small" variant="ghost" onclick={expandAll}>{text.expand_all}</Button>
          <Button size="small" variant="ghost" onclick={() => expanded.clear()}>{text.collapse_all}</Button>
        {/if}
      </div>

      <div class="min-h-0 overflow-auto rounded-xl border border-gray-200 dark:border-gray-700">
        <table class="w-full text-sm" data-testid="folder-permissions-table">
          <thead class="sticky top-0 z-20 bg-light">
            <tr class="border-b border-gray-300 dark:border-gray-600">
              <th class="sticky inset-s-0 z-30 border-e border-gray-200 bg-light p-2 text-start dark:border-gray-700">
                {text.folder}
              </th>
              <th class="p-2">{text.own}</th>
              {#if checkEmail}
                <th class="p-2 whitespace-nowrap">
                  {text.access_of}
                  {people.find((user) => user.email.toLowerCase() === checkEmail)?.name || checkEmail}
                </th>
              {/if}
              {#each columns as column (`${column.group}:${column.user?.id ?? ''}`)}
                {#if column.user}
                  <th class="bg-subtle p-2 font-normal">{column.user.name || column.user.email}</th>
                {:else}
                  {const open = $derived(openGroups.has(column.group))}
                  <th class="p-2 {isSubgroup(plain, column.group) ? 'bg-subtle' : ''}">
                    <button
                      type="button"
                      class="inline-flex items-center gap-1"
                      aria-label="{open ? text.hide_people : text.show_people} {column.group || text.no_group}"
                      aria-expanded={open}
                      onclick={() => toggleGroup(column.group)}
                    >
                      <Icon icon={open ? mdiChevronDown : mdiChevronRight} size="18" />
                      {column.group || text.no_group}
                      <span class="font-normal opacity-60">({countPeople(column.group)})</span>
                    </button>
                  </th>
                {/if}
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each rows as path (path)}
              {const own = $derived(getOwnUnit(path))}
              {const inherited = $derived(own ? undefined : findUnit(plain, path))}
              <tr class="border-b border-gray-200 dark:border-gray-700">
                <td
                  class="sticky inset-s-0 z-10 min-w-52 border-e border-gray-200 bg-light p-2 dark:border-gray-700"
                  style:padding-inline-start={flat ? undefined : `${0.5 + depth(path) * 1.25}rem`}
                  title={path}
                >
                  {#if flat}
                    {@render folderName(path, path)}
                  {:else}
                    <span class="inline-flex items-center gap-1">
                      {#if parents.has(path)}
                        <button
                          type="button"
                          aria-label="{expanded.has(path) ? text.collapse : text.expand} {path}"
                          onclick={() => toggleExpanded(path)}
                        >
                          <Icon icon={expanded.has(path) ? mdiChevronDown : mdiChevronRight} size="18" />
                        </button>
                      {:else}
                        <span class="inline-block w-[18px] shrink-0"></span>
                      {/if}
                      {@render folderName(path, leaf(path))}
                    </span>
                  {/if}
                </td>
                <td class="p-2 text-center">
                  <input type="checkbox" checked={!!own} onchange={() => toggleOwn(path)} />
                </td>
                {#if checkEmail}
                  {const level = $derived(getEffectiveLevel(plain, path, checkEmail))}
                  <td class="p-2 text-center">
                    <span class="rounded-lg border px-2 py-1 font-semibold {levelColors[level]}">
                      {levelText(level)}
                    </span>
                  </td>
                {/if}
                {#if own}
                  {#each columns as column (`${column.group}:${column.user?.id ?? ''}`)}
                    {#if column.user}
                      <td class="bg-subtle p-2 text-center">
                        {@render levelSelect(
                          plain,
                          path,
                          'people',
                          column.user.email.toLowerCase(),
                          own.people[column.user.email.toLowerCase()],
                        )}
                      </td>
                    {:else}
                      {const exceptions = $derived(
                        openGroups.has(column.group) ? [] : getExceptions(path, column.group),
                      )}
                      <td class="p-2 text-center {isSubgroup(plain, column.group) ? 'bg-subtle' : ''}">
                        <div class="flex flex-wrap items-center justify-center gap-1 2xl:flex-nowrap">
                          {#if column.group !== NO_GROUP}
                            {@render levelSelect(plain, path, 'groups', column.group, own.groups[column.group])}
                          {/if}
                          {#if exceptions.length > 0}
                            <button
                              type="button"
                              class="shrink-0 text-xs text-primary underline"
                              title={exceptions.join(', ')}
                              onclick={() => toggleGroup(column.group)}
                            >
                              {exceptions.length}
                              {exceptions.length === 1 ? text.exception : text.exceptions}
                            </button>
                          {/if}
                        </div>
                      </td>
                    {/if}
                  {/each}
                {:else}
                  <td class="p-2 opacity-60" colspan={columns.length}>
                    {inherited ? `${text.same_as} ${inherited.path}` : text.not_shared}
                  </td>
                {/if}
              </tr>
            {:else}
              <tr>
                <td class="p-4 opacity-60" colspan={2 + columns.length}>{text.no_folders}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  </section>

  {#if problems.length > 0}
    <div class="mb-4 rounded-xl border border-red-400 p-4" data-testid="folder-permissions-problems">
      <Text color="danger" fontWeight="bold">{text.save_errors}</Text>
      <ul class="ms-5 list-disc text-sm">
        {#each problems as problem, index (index)}
          <li>{problem}</li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if result && result.warnings.length > 0}
    <div class="mb-4 rounded-xl border border-yellow-400 p-4">
      <Text fontWeight="bold">{text.warnings}</Text>
      <ul class="ms-5 list-disc text-sm">
        {#each result.warnings as warning, index (index)}
          <li>{warning}</li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if stillApplying}
    <div class="mb-4 rounded-xl border border-yellow-400 p-4" role="status">
      <Text>{text.still_applying}</Text>
    </div>
  {/if}

  <Button onclick={handleSave} loading={saving} disabled={saving}>{saving ? text.saving : text.save}</Button>
{/if}
