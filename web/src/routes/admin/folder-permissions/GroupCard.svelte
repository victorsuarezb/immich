<script lang="ts">
  import type { PanelUser, PermissionTable } from '#lib/folder-permissions/api.ts';
  import {
    deleteGroup,
    gatherIntoGroup,
    getPossibleParents,
    getSubgroups,
    setParent,
    toggleMember,
  } from '#lib/folder-permissions/groups.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, Text } from '@immich/ui';

  type Props = {
    text: FolderPermissionsText;
    table: PermissionTable;
    people: PanelUser[];
    group: string;
    onChange: (table: PermissionTable) => void;
  };
  let { text, table, people, group, onChange }: Props = $props();

  const parent = $derived(table.parents?.[group] ?? '');
  const parents = $derived(getPossibleParents(table, group));
  const gathered = $derived(gatherIntoGroup(table, group));
  const subgroupOf = (email: string) =>
    getSubgroups(table, group).find((subgroup) => table.groups[subgroup].includes(email));
</script>

<div
  class="rounded-xl border border-gray-200 p-4 dark:border-gray-700"
  class:ms-8={parent}
  data-testid="folder-permissions-group"
>
  <div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
    <Text fontWeight="bold">{group}</Text>
    {#if parents.length > 0 || parent}
      <label class="flex items-center gap-2 text-sm">
        {text.inside_of}
        <select
          class="rounded-lg border border-gray-300 bg-transparent px-2 py-1 dark:border-gray-600"
          value={parent}
          onchange={(event) => onChange(setParent(table, group, event.currentTarget.value))}
        >
          <option class="bg-light text-dark" value="">{text.no_parent}</option>
          {#each parents as name (name)}
            <option class="bg-light text-dark" value={name}>{name}</option>
          {/each}
        </select>
      </label>
    {/if}
    <Button
      class="ms-auto"
      size="small"
      variant="ghost"
      color="danger"
      onclick={() => onChange(deleteGroup(table, group))}
    >
      {text.delete_group}
    </Button>
  </div>
  <div class="flex flex-wrap gap-x-6 gap-y-2">
    {#each people as user (user.id)}
      {const email = $derived(user.email.toLowerCase())}
      {const isMember = $derived(table.groups[group].includes(email))}
      {const subgroup = $derived(isMember ? undefined : subgroupOf(email))}
      <label class="flex items-center gap-2 text-sm" title={subgroup && `${text.inside_of} ${subgroup}`}>
        <input
          type="checkbox"
          checked={isMember || !!subgroup}
          disabled={!!subgroup}
          onchange={() => onChange(toggleMember(table, group, email))}
        />
        <span class:opacity-60={!!subgroup}>{user.name || user.email}</span>
      </label>
    {/each}
  </div>
  {#if gathered.paths.length > 0}
    <div class="mt-3 flex flex-wrap items-center gap-3 text-sm">
      <span title={gathered.paths.join('\n')}>{text.gather_help} {gathered.paths.length}</span>
      <Button size="small" variant="outline" onclick={() => onChange(gathered.table)}>{text.gather}</Button>
    </div>
  {/if}
</div>
