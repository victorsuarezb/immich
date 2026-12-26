<script lang="ts">
  import {
    savedPlacesManager,
    searchPrecisePlaces,
    type FoundPlace,
  } from '#lib/folder-permissions/saved-places.svelte.ts';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Icon, LoadingSpinner } from '@immich/ui';
  import { mdiMagnify, mdiMapMarkerOutline, mdiStar } from '@mdi/js';
  import { locale } from 'svelte-i18n';

  type Props = {
    name: string;
    onSelect: (place: Omit<FoundPlace, 'detail'>) => void;
    onSearch: () => void;
  };

  let { name, onSelect, onSearch }: Props = $props();

  const MAX_SAVED = 4;
  const text = $derived(getFolderPermissionsText($locale));
  const query = $derived(name.trim());
  const canSearch = $derived(query.length > 1 && /\p{L}/u.test(query));
  const saved = $derived(savedPlacesManager.find(query).slice(0, MAX_SAVED));

  let answer = $state<{ query: string; places: FoundPlace[]; failed: boolean }>();
  let searching = $state<string>();
  const shown = $derived(answer?.query === query ? answer : undefined);

  export const search = () => {
    if (!canSearch) {
      return false;
    }
    void run(query);
    return true;
  };

  const run = async (wanted: string) => {
    if (searching === wanted) {
      return;
    }
    searching = wanted;
    onSearch();
    const result = await searchPrecisePlaces(wanted, $locale ?? 'es').catch(() => ({ places: [], failed: true }));
    if (searching === wanted) {
      answer = { query: wanted, ...result };
      searching = undefined;
    }
  };

  const rowClass =
    'flex min-h-12 w-full items-center gap-3 border-t border-gray-400 px-4 py-1.5 text-start text-sm text-gray-700 hover:bg-gray-300 focus:bg-gray-300 dark:border-immich-dark-gray dark:text-gray-100 hover:dark:bg-[#232932] focus:dark:bg-[#232932]';
</script>

{#each saved as place (place.id)}
  <button type="button" class={rowClass} onclick={() => onSelect(place)}>
    <Icon icon={mdiStar} size="20" class="shrink-0 text-primary" />
    <span class="truncate">{place.name}</span>
  </button>
{/each}

{#if shown}
  {#each shown.places as place, index (index)}
    <button type="button" class={rowClass} onclick={() => onSelect(place)}>
      <Icon icon={mdiMapMarkerOutline} size="20" class="shrink-0" />
      <span class="min-w-0">
        <span class="block truncate font-medium">{place.name}</span>
        <span class="block truncate text-xs opacity-75">{place.detail}</span>
      </span>
    </button>
  {/each}
  <p class="border-t border-gray-400 px-4 py-2 text-xs dark:border-immich-dark-gray" role="status">
    {#if shown.failed}
      <span class="block">{shown.places.length > 0 ? text.place_partial : text.place_failed}</span>
    {:else if shown.places.length === 0}
      <span class="block">{text.place_nothing}</span>
    {/if}
    <span class="opacity-75">© OpenStreetMap · CartoCiudad (CC BY 4.0 scne.es)</span>
  </p>
{:else if canSearch}
  <button type="button" class={rowClass} disabled={searching === query} onclick={search}>
    {#if searching === query}
      <LoadingSpinner size="small" />
      <span class="truncate">{text.place_searching}</span>
    {:else}
      <Icon icon={mdiMagnify} size="20" class="shrink-0 text-primary" />
      <span class="truncate font-medium">{text.place_search.replace('{query}', () => query)}</span>
    {/if}
  </button>
{/if}
