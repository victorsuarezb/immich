<script lang="ts">
  import { getDuplicatePeople, type DuplicatePeople } from '#lib/folder-permissions/api.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Route } from '#lib/route.ts';
  import { getBaseUrl } from '@immich/sdk';
  import { Button, LoadingSpinner, Text } from '@immich/ui';

  let { text }: { text: FolderPermissionsText } = $props();

  let groups = $state<DuplicatePeople[] | null>(null);
  let error = $state<string | null>(null);

  getDuplicatePeople()
    .then((result) => (groups = result))
    .catch((loadError: Error) => (error = loadError.message));
</script>

<Text class="mb-4" color="muted">{text.duplicates_help}</Text>

{#if error}
  <Text color="danger">{error}</Text>
{:else if !groups}
  <LoadingSpinner />
{:else if groups.length === 0}
  <Text>{text.no_duplicates}</Text>
{:else}
  <ul class="flex flex-col gap-3" data-testid="folder-permissions-duplicates">
    {#each groups as group (group.name)}
      {const first = $derived(group.people.find(({ canMerge }) => canMerge))}
      <li class="flex flex-wrap items-center gap-4 rounded-xl border border-gray-200 p-3 dark:border-gray-700">
        {#each group.people as person (person.id)}
          <div class="flex items-center gap-2">
            {#if person.canMerge}
              <img
                src="{getBaseUrl()}/people/{person.id}/thumbnail"
                alt={person.name}
                class="size-12 rounded-full object-cover"
              />
            {/if}
            <div>
              <Text>{person.name}</Text>
              {#if !person.canMerge}
                <Text size="tiny" color="muted">{text.not_in_your_people}</Text>
              {/if}
            </div>
          </div>
        {/each}
        {#if first}
          <Button class="ms-auto" size="small" href={Route.viewPerson(first, { action: 'merge' })}>{text.merge}</Button>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
