<script lang="ts">
  import { sortFolders, type AccessLevel, type PanelUser, type PermissionTable } from '#lib/folder-permissions/api.ts';
  import { copyPermissions, summarizeCopy } from '#lib/folder-permissions/copy.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, Text } from '@immich/ui';

  type Props = {
    text: FolderPermissionsText;
    table: PermissionTable;
    people: PanelUser[];
    levelText: (level: AccessLevel) => string;
    onCopy: (table: PermissionTable) => void;
  };
  let { text, table, people, levelText, onCopy }: Props = $props();

  let from = $state('');
  let to = $state('');
  let copied = $state('');

  const nameOf = (email: string) => people.find((user) => user.email.toLowerCase() === email)?.name || email;
  const summary = $derived(from && to && from !== to ? summarizeCopy(table, from, to) : undefined);
  const folders = $derived.by(() => {
    const changes = new Map(summary?.folders.map((folder) => [folder.path, folder]));
    return sortFolders([...changes.keys()]).map((path) => changes.get(path)!);
  });

  const copy = () => {
    copied = text.copied.replace('{from}', () => nameOf(from)).replace('{to}', () => nameOf(to));
    onCopy(copyPermissions(table, from, to));
    from = '';
    to = '';
  };
</script>

{#snippet picker(label: string, value: string, other: string, onpick: (email: string) => void)}
  <label class="flex items-center gap-2">
    {label}
    <select
      class="rounded-lg border border-gray-300 bg-transparent px-2 py-1 dark:border-gray-600"
      {value}
      onchange={(event) => {
        copied = '';
        onpick(event.currentTarget.value);
      }}
    >
      <option class="bg-light text-dark" value="">—</option>
      {#each people.filter((user) => user.email.toLowerCase() !== other) as user (user.id)}
        <option class="bg-light text-dark" value={user.email.toLowerCase()}>{user.name || user.email}</option>
      {/each}
    </select>
  </label>
{/snippet}

<div class="rounded-xl border border-gray-200 p-4 text-sm dark:border-gray-700" data-testid="folder-permissions-copy">
  <Text fontWeight="bold">{text.copy_title}</Text>
  <Text size="small" color="muted" class="mb-3">{text.copy_help}</Text>
  <div class="flex flex-wrap items-center gap-x-6 gap-y-2">
    {@render picker(text.copy_from, from, to, (email) => (from = email))}
    {@render picker(text.copy_to, to, from, (email) => (to = email))}
    <Button size="small" variant="outline" onclick={copy} disabled={!summary}>{text.copy}</Button>
  </div>

  {#if summary}
    <div class="mt-3">
      <Text fontWeight="bold">{text.copy_changes.replace('{to}', () => nameOf(to))}</Text>
      <ul class="ms-5 max-h-48 list-disc overflow-auto">
        {#if summary.added.length > 0}
          <li>{text.copy_added}: {summary.added.join(', ')}</li>
        {/if}
        {#if summary.removed.length > 0}
          <li>{text.copy_removed}: {summary.removed.join(', ')}</li>
        {/if}
        {#each folders as folder (folder.path)}
          <li>{folder.path}: {levelText(folder.before)} → {levelText(folder.after)}</li>
        {:else}
          <li>{text.copy_same}</li>
        {/each}
      </ul>
    </div>
  {:else if copied}
    <Text class="mt-3">{copied}</Text>
  {/if}
</div>
