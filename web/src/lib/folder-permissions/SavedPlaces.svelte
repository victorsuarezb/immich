<script lang="ts">
  import { sortFolders } from '#lib/folder-permissions/api.ts';
  import { isTurnedOff, savedPlacesManager, type SavedPlace } from '#lib/folder-permissions/saved-places.svelte.ts';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import type { LatLng } from '#lib/types.ts';
  import { Button, Icon, Input, Text, toastManager } from '@immich/ui';
  import { mdiPencilOutline, mdiStar, mdiStarPlusOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import { locale } from 'svelte-i18n';

  type Props = {
    point?: LatLng;
    suggestedName?: string;
    onSelect: (place: SavedPlace) => void;
  };

  let { point, suggestedName = '', onSelect }: Props = $props();

  const text = $derived(getFolderPermissionsText($locale));
  const folders = $derived.by(() => {
    const byPath = new Map(savedPlacesManager.folders.map((folder) => [folder.path, folder]));
    return sortFolders([...byPath.keys()]).map((path) => byPath.get(path)!);
  });

  let form = $state<{ id?: string; name: string; folders: string[] }>();
  let busy = $state(false);

  onMount(() => {
    savedPlacesManager.load().catch((error: unknown) => {
      if (!isTurnedOff(error)) {
        toastManager.danger(text.place_load_error);
      }
    });
  });

  const edit = (place: SavedPlace) => {
    onSelect(place);
    form = { id: place.id, name: place.name, folders: [...place.folders] };
  };

  const attempt = async (work: () => Promise<void>, done: string) => {
    busy = true;
    try {
      await work();
      toastManager.success(done);
      form = undefined;
    } catch (error) {
      toastManager.danger((error as Error).message);
    } finally {
      busy = false;
    }
  };

  const save = async () => {
    if (!form || !point || !form.name.trim() || busy) {
      return;
    }
    const { id, name, folders } = form;
    await attempt(
      () => savedPlacesManager.save({ name: name.trim(), latitude: point.lat, longitude: point.lng, folders }, id),
      text.place_saved,
    );
  };

  const remove = (id: string) => attempt(() => savedPlacesManager.remove(id), text.place_removed);
</script>

<section class="flex flex-col gap-2 text-start" aria-label={text.places}>
  {#if savedPlacesManager.places.length > 0}
    <ul class="flex max-h-24 flex-wrap gap-2 overflow-y-auto">
      {#each savedPlacesManager.places as place (place.id)}
        <li class="flex max-w-full items-center rounded-full bg-gray-200 text-sm dark:bg-gray-700">
          <button
            type="button"
            class="flex min-w-0 items-center gap-1.5 rounded-full py-1.5 ps-3 pe-3 hover:text-primary"
            onclick={() => onSelect(place)}
          >
            <Icon icon={mdiStar} size="16" class="shrink-0 text-primary" />
            <span class="truncate">{place.name}</span>
          </button>
          {#if place.canManage}
            <button
              type="button"
              class="-ms-1 rounded-full py-2 ps-1 pe-3 hover:text-primary"
              aria-label="{text.place_edit}: {place.name}"
              onclick={() => edit(place)}
            >
              <Icon icon={mdiPencilOutline} size="16" />
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  {#if form}
    <div class="flex flex-col gap-3 rounded-2xl border border-gray-300 p-3 dark:border-gray-700">
      <label class="flex flex-col gap-1">
        <Text size="small" fontWeight="semi-bold">{text.place_name}</Text>
        <Input bind:value={form.name} placeholder={text.place_name_example} maxlength={100} />
      </label>
      {#if folders.length > 0}
        <fieldset class="flex flex-col gap-1">
          <legend class="mb-1 text-sm font-semibold">{text.place_share}</legend>
          <Text size="tiny" color="muted">{text.place_share_help}</Text>
          <div class="max-h-36 overflow-y-auto">
            {#each folders as { ownerId, path } (ownerId)}
              <label class="flex items-center gap-2 py-1 text-sm">
                <input type="checkbox" value={ownerId} bind:group={form.folders} />
                <span class="wrap-anywhere">{path}</span>
              </label>
            {/each}
          </div>
        </fieldset>
      {/if}
      {#if form.id}
        <Text size="tiny" color="muted">{text.place_move_help}</Text>
      {/if}
      <div class="flex flex-wrap gap-2">
        <Button size="small" onclick={save} disabled={busy || !point || !form.name.trim()}>{text.place_save}</Button>
        <Button size="small" color="secondary" variant="ghost" onclick={() => (form = undefined)}>
          {text.place_cancel}
        </Button>
        {#if form.id}
          {const id = form.id}
          <Button size="small" color="danger" variant="ghost" disabled={busy} onclick={() => remove(id)}>
            {text.place_remove}
          </Button>
        {/if}
      </div>
    </div>
  {:else if point}
    <div>
      <Button
        size="small"
        variant="ghost"
        leadingIcon={mdiStarPlusOutline}
        onclick={() => (form = { name: suggestedName, folders: [] })}
      >
        {text.place_add}
      </Button>
    </div>
  {/if}
</section>
