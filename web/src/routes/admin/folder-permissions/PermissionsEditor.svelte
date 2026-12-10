<script lang="ts">
  import {
    findUnit,
    getAncestors,
    getEffectiveLevel,
    getPanel,
    isSameOrBelow,
    parentOf,
    saveTable,
    type AccessLevel,
    type ApplyResult,
    type Panel,
    type PermissionTable,
  } from '#lib/folder-permissions/api.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, Heading, Icon, LoadingSpinner, Text, toastManager } from '@immich/ui';
  import { mdiChevronDown, mdiChevronRight } from '@mdi/js';
  import { SvelteSet } from 'svelte/reactivity';

  let { text }: { text: FolderPermissionsText } = $props();

  let panel = $state<Panel | null>(null);
  let table = $state<PermissionTable | null>(null);
  let loadError = $state<string | null>(null);
  let saving = $state(false);
  let problems = $state<string[]>([]);
  let result = $state<ApplyResult | null>(null);
  let newGroup = $state('');
  let query = $state('');
  let onlyShared = $state(false);
  let checkEmail = $state('');
  const expanded = new SvelteSet<string>();
  const openGroups = new SvelteSet<string>();

  const load = async () => {
    try {
      const data = await getPanel();
      table = structuredClone(data.table);
      panel = data;
      for (const path of [...data.table.units.map((unit) => unit.path), ...data.table.privatePaths]) {
        for (const ancestor of getAncestors(path)) {
          expanded.add(ancestor);
        }
      }
      loadError = null;
    } catch (error) {
      loadError = (error as Error).message;
    }
  };

  void load();

  const people = $derived(panel?.users.filter((user) => !user.isAdmin) ?? []);
  const groupNames = $derived(table ? Object.keys(table.groups).sort((a, b) => a.localeCompare(b)) : []);
  const folders = $derived.by(() => {
    if (!panel || !table) {
      return [];
    }
    const extra = table.units.map(({ path }) => path).filter((path) => !panel?.folders.includes(path));
    return [...panel.folders, ...extra].sort((a, b) => a.localeCompare(b));
  });

  const parents = $derived(new Set(folders.map((path) => parentOf(path))));
  const NO_GROUP = '';
  const membersOf = (group: string) =>
    group === NO_GROUP
      ? people.filter((user) => groupNames.every((name) => !table?.groups[name].includes(user.email.toLowerCase())))
      : people.filter((user) => table?.groups[group]?.includes(user.email.toLowerCase()));
  const columnGroups = $derived([...groupNames, ...(membersOf(NO_GROUP).length > 0 ? [NO_GROUP] : [])]);
  const columns = $derived(
    columnGroups.flatMap((group) => [
      { group, user: undefined },
      ...(openGroups.has(group) ? membersOf(group).map((user) => ({ group, user })) : []),
    ]),
  );
  const getExceptions = (path: string, group: string) => {
    const own = getOwnUnit(path);
    return own ? membersOf(group).filter((user) => Object.hasOwn(own.people, user.email.toLowerCase())) : [];
  };
  const toggleGroup = (group: string) => {
    if (openGroups.has(group)) {
      openGroups.delete(group);
    } else {
      openGroups.add(group);
    }
  };

  const isShared = (path: string) =>
    !!getOwnUnit(path) || (table?.privatePaths.some((value) => value.toLowerCase() === path.toLowerCase()) ?? false);
  const flat = $derived(query.trim().length > 0 || onlyShared);
  const rows = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    return folders.filter((path) => {
      if (insidePrivate(path)) {
        return false;
      }
      if (onlyShared && !isShared(path)) {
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

  const isPrivate = (path: string) => table?.privatePaths.some((value) => isSameOrBelow(path, value)) ?? false;
  const insidePrivate = (path: string) =>
    table?.privatePaths.some((value) => path.toLowerCase() !== value.toLowerCase() && isSameOrBelow(path, value)) ??
    false;
  const getOwnUnit = (path: string) => table?.units.find((unit) => unit.path.toLowerCase() === path.toLowerCase());
  const depth = (path: string) => path.split('/').length - 1;
  const leaf = (path: string) => path.split('/').at(-1);

  const toggleMember = (group: string, email: string) => {
    if (!table) {
      return;
    }
    const members = table.groups[group];
    table.groups[group] = members.includes(email) ? members.filter((value) => value !== email) : [...members, email];
  };

  const addGroup = () => {
    const name = newGroup.trim();
    if (!table || !name || Object.hasOwn(table.groups, name)) {
      return;
    }
    table.groups[name] = [];
    newGroup = '';
  };

  const deleteGroup = (group: string) => {
    if (!table) {
      return;
    }
    delete table.groups[group];
    for (const unit of table.units) {
      delete unit.groups[group];
    }
  };

  const toggleOwn = (path: string) => {
    if (!table) {
      return;
    }
    if (getOwnUnit(path)) {
      table.units = table.units.filter((unit) => unit.path.toLowerCase() !== path.toLowerCase());
      return;
    }
    const inherited = findUnit(table, parentOf(path));
    table.units.push({
      path,
      groups: { ...inherited?.groups },
      people: { ...inherited?.people },
    });
  };

  const togglePrivate = (path: string) => {
    if (!table) {
      return;
    }
    if (table.privatePaths.some((value) => value.toLowerCase() === path.toLowerCase())) {
      table.privatePaths = table.privatePaths.filter((value) => value.toLowerCase() !== path.toLowerCase());
      return;
    }
    table.privatePaths.push(path);
    table.units = table.units.filter((unit) => !isSameOrBelow(unit.path, path));
  };

  const setLevel = (path: string, kind: 'groups' | 'people', key: string, level: AccessLevel | 'inherit') => {
    const unit = getOwnUnit(path);
    if (!unit) {
      return;
    }
    if (level === 'inherit' || (kind === 'groups' && level === 'none')) {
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
      result = await saveTable(table);
      if (result.errors.length > 0) {
        problems = result.errors;
      } else {
        toastManager.success(text.saved);
      }
      await load();
    } catch (error) {
      problems = (error as Error).message.split('\n');
    } finally {
      saving = false;
    }
  };
</script>

{#snippet levelSelect(path: string, kind: 'groups' | 'people', key: string, value: AccessLevel | undefined)}
  <select
    class="rounded-lg border border-gray-300 bg-transparent px-2 py-1 text-sm dark:border-gray-600"
    value={value ?? (kind === 'people' ? 'inherit' : 'none')}
    onchange={(event) => setLevel(path, kind, key, event.currentTarget.value as AccessLevel | 'inherit')}
  >
    {#if kind === 'people'}
      <option value="inherit">{text.by_group}</option>
    {/if}
    <option value="none">{text.none}</option>
    <option value="view">{text.view}</option>
    <option value="edit">{text.edit}</option>
  </select>
{/snippet}

{#if loadError}
  <Text color="danger">{text.load_error}: {loadError}</Text>
{:else if !panel || !table}
  <LoadingSpinner />
{:else}
  <section class="mb-10">
    <Heading size="small" class="mb-1">{text.groups}</Heading>
    <Text size="small" color="muted" class="mb-4">{text.groups_help}</Text>

    <div class="flex flex-col gap-4">
      {#each groupNames as group (group)}
        <div class="rounded-xl border border-gray-200 p-4 dark:border-gray-700">
          <div class="mb-2 flex items-center justify-between">
            <Text fontWeight="bold">{group}</Text>
            <Button size="small" variant="ghost" color="danger" onclick={() => deleteGroup(group)}>
              {text.delete_group}
            </Button>
          </div>
          <div class="flex flex-wrap gap-x-6 gap-y-2">
            {#each people as user (user.id)}
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={table.groups[group].includes(user.email.toLowerCase())}
                  onchange={() => toggleMember(group, user.email.toLowerCase())}
                />
                {user.name || user.email}
              </label>
            {/each}
          </div>
        </div>
      {/each}

      <div class="flex items-center gap-2">
        <input
          class="rounded-lg border border-gray-300 bg-transparent px-3 py-2 text-sm dark:border-gray-600"
          placeholder={text.new_group}
          bind:value={newGroup}
          onkeydown={(event) => event.key === 'Enter' && addGroup()}
        />
        <Button size="small" variant="outline" onclick={addGroup} disabled={!newGroup.trim()}>{text.add_group}</Button>
      </div>
    </div>
  </section>

  <section class="mb-10">
    <Heading size="small" class="mb-1">{text.folders}</Heading>
    <Text size="small" color="muted" class="mb-4">{text.folders_help}</Text>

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

    <div class="max-h-[70vh] overflow-auto rounded-xl border border-gray-200 dark:border-gray-700">
      <table class="w-full text-sm" data-testid="folder-permissions-table">
        <thead class="sticky top-0 z-20 bg-light">
          <tr class="border-b border-gray-300 dark:border-gray-600">
            <th class="sticky inset-s-0 z-30 border-e border-gray-200 bg-light p-2 text-start dark:border-gray-700">
              {text.folder}
            </th>
            <th class="p-2">{text.private}</th>
            <th class="p-2">{text.own}</th>
            {#if checkEmail}
              <th class="p-2 whitespace-nowrap">
                {text.access_of}
                {people.find((user) => user.email.toLowerCase() === checkEmail)?.name || checkEmail}
              </th>
            {/if}
            {#each columns as column (`${column.group}:${column.user?.id ?? ''}`)}
              {#if column.user}
                <th class="bg-subtle p-2 font-normal whitespace-nowrap">{column.user.name || column.user.email}</th>
              {:else}
                {const open = $derived(openGroups.has(column.group))}
                <th class="p-2 whitespace-nowrap">
                  <button
                    type="button"
                    class="inline-flex items-center gap-1"
                    aria-label="{open ? text.hide_people : text.show_people} {column.group || text.no_group}"
                    aria-expanded={open}
                    onclick={() => toggleGroup(column.group)}
                  >
                    <Icon icon={open ? mdiChevronDown : mdiChevronRight} size="18" />
                    {column.group || text.no_group}
                    <span class="font-normal opacity-60">({membersOf(column.group).length})</span>
                  </button>
                </th>
              {/if}
            {/each}
          </tr>
        </thead>
        <tbody>
          {#each rows as path (path)}
            {const own = $derived(getOwnUnit(path))}
            {const inherited = $derived(own ? undefined : findUnit(table, path))}
            <tr class="border-b border-gray-200 dark:border-gray-700">
              <td
                class="sticky inset-s-0 z-10 border-e border-gray-200 bg-light p-2 whitespace-nowrap dark:border-gray-700"
                style:padding-inline-start={flat ? undefined : `${0.5 + depth(path) * 1.25}rem`}
                title={path}
              >
                {#if flat}
                  {path}
                {:else}
                  <span class="inline-flex items-center gap-1">
                    {#if parents.has(path) && !isPrivate(path)}
                      <button
                        type="button"
                        aria-label="{expanded.has(path) ? text.collapse : text.expand} {path}"
                        onclick={() => toggleExpanded(path)}
                      >
                        <Icon icon={expanded.has(path) ? mdiChevronDown : mdiChevronRight} size="18" />
                      </button>
                    {:else}
                      <span class="inline-block w-[18px]"></span>
                    {/if}
                    {leaf(path)}
                  </span>
                {/if}
              </td>
              <td class="p-2 text-center">
                <input type="checkbox" checked={isPrivate(path)} onchange={() => togglePrivate(path)} />
              </td>
              <td class="p-2 text-center">
                <input type="checkbox" checked={!!own} disabled={isPrivate(path)} onchange={() => toggleOwn(path)} />
              </td>
              {#if checkEmail}
                {const level = $derived(getEffectiveLevel(table, path, checkEmail))}
                <td class="p-2 text-center font-semibold" class:opacity-60={level === 'none'}>{levelText(level)}</td>
              {/if}
              {#if isPrivate(path)}
                <td class="p-2 opacity-60" colspan={columns.length}>{text.private_note}</td>
              {:else if own}
                {#each columns as column (`${column.group}:${column.user?.id ?? ''}`)}
                  {#if column.user}
                    <td class="bg-subtle p-2 text-center">
                      {@render levelSelect(
                        path,
                        'people',
                        column.user.email.toLowerCase(),
                        own.people[column.user.email.toLowerCase()],
                      )}
                    </td>
                  {:else}
                    {const exceptions = $derived(openGroups.has(column.group) ? [] : getExceptions(path, column.group))}
                    <td class="p-2 text-center whitespace-nowrap">
                      {#if column.group !== NO_GROUP}
                        {@render levelSelect(path, 'groups', column.group, own.groups[column.group])}
                      {/if}
                      {#if exceptions.length > 0}
                        <button
                          type="button"
                          class="ms-1 text-xs text-primary underline"
                          title={exceptions.map((user) => user.name || user.email).join(', ')}
                          onclick={() => toggleGroup(column.group)}
                        >
                          {exceptions.length}
                          {exceptions.length === 1 ? text.exception : text.exceptions}
                        </button>
                      {/if}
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
              <td class="p-4 opacity-60" colspan={3 + columns.length}>{text.no_folders}</td>
            </tr>
          {/each}
        </tbody>
      </table>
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

  <Button onclick={handleSave} loading={saving} disabled={saving}>{saving ? text.saving : text.save}</Button>
{/if}
