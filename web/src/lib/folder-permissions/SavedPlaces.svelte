<script lang="ts">
  import { sortFolders } from '#lib/folder-permissions/api.ts';
  import {
    isTurnedOff,
    savedPlacesManager,
    type PlaceSharing,
    type SavedPlace,
  } from '#lib/folder-permissions/saved-places.svelte.ts';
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

  type Form = {
    id?: string;
    name: string;
    sharing: PlaceSharing;
    folders: string[];
    groups: string[];
    people: string[];
    hasOthers: boolean;
  };

  let form = $state<Form>();
  let busy = $state(false);
  let keepsFolders = $state(false);

  const audience = $derived(savedPlacesManager.audience);
  const groups = $derived(
    (audience?.groups ?? [])
      .filter(({ parent }) => !parent)
      .flatMap((group) => [group, ...(audience?.groups ?? []).filter(({ parent }) => parent === group.name)]),
  );
  const shownFolders = $derived(audience && !keepsFolders ? [] : folders);
  const canChoose = $derived(groups.length > 0 || (audience?.people.length ?? 0) > 0 || shownFolders.length > 0);
  const isIncomplete = $derived(
    form?.sharing === 'some' && !form.hasOthers && form.folders.length + form.groups.length + form.people.length === 0,
  );

  onMount(() => {
    savedPlacesManager.load().catch((error: unknown) => {
      if (!isTurnedOff(error)) {
        toastManager.danger(text.place_load_error);
      }
    });
  });

  const add = () => {
    keepsFolders = false;
    const sharing = savedPlacesManager.canShare ? 'everyone' : 'me';
    form = { name: suggestedName, sharing, folders: [], groups: [], people: [], hasOthers: false };
  };

  const edit = (place: SavedPlace) => {
    onSelect(place);
    const { id, name, sharing = 'me', folders = [], groups = [], people = [], hasOthers = false } = place;
    keepsFolders = folders.length > 0;
    form = { id, name, sharing, folders: [...folders], groups: [...groups], people: [...people], hasOthers };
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
    if (!form || !point || !form.name.trim() || isIncomplete || busy) {
      return;
    }
    const { id, name, sharing, folders, groups, people } = form;
    await attempt(
      () =>
        savedPlacesManager.save(
          { name: name.trim(), latitude: point.lat, longitude: point.lng, sharing, folders, groups, people },
          id,
        ),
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
      {#if savedPlacesManager.canShare}
        <fieldset class="flex flex-col gap-1">
          <legend class="mb-1 text-sm font-semibold">{text.place_share}</legend>
          <label class="flex items-center gap-2 py-1 text-sm">
            <input type="radio" value="everyone" bind:group={form.sharing} />
            {text.place_share_everyone}
          </label>
          {#if canChoose || form.hasOthers}
            <label class="flex items-center gap-2 py-1 text-sm">
              <input type="radio" value="some" bind:group={form.sharing} />
              {audience ? text.place_share_some : text.place_share_folders}
            </label>
          {/if}
          {#if form.sharing === 'some'}
            <div class="ms-6 max-h-48 overflow-y-auto rounded-lg border border-gray-300 px-3 py-1 dark:border-gray-700">
              {#if groups.length > 0}
                <p class="pt-1 text-xs font-semibold">{text.groups}</p>
                {#each groups as { name, parent } (name)}
                  <label class="flex items-center gap-2 py-1 text-sm {parent ? 'ms-5' : ''}">
                    <input type="checkbox" value={name} bind:group={form.groups} />
                    <span class="wrap-anywhere">{name}</span>
                  </label>
                {/each}
              {/if}
              {#if audience && audience.people.length > 0}
                <p class="pt-1 text-xs font-semibold">{text.place_share_people}</p>
                {#each audience.people as { id, name } (id)}
                  <label class="flex items-center gap-2 py-1 text-sm">
                    <input type="checkbox" value={id} bind:group={form.people} />
                    <span class="wrap-anywhere">{name}</span>
                  </label>
                {/each}
              {/if}
              {#if shownFolders.length > 0}
                <p class="pt-1 text-xs font-semibold">{text.place_share_editors}</p>
                {#each shownFolders as { ownerId, path } (ownerId)}
                  <label class="flex items-center gap-2 py-1 text-sm">
                    <input type="checkbox" value={ownerId} bind:group={form.folders} />
                    <span class="wrap-anywhere">{path}</span>
                  </label>
                {/each}
              {/if}
            </div>
            {#if form.hasOthers}
              <Text size="tiny" color="muted">{text.place_share_others}</Text>
            {/if}
          {/if}
          <label class="flex items-center gap-2 py-1 text-sm">
            <input type="radio" value="me" bind:group={form.sharing} />
            {text.place_share_me}
          </label>
        </fieldset>
      {/if}
      {#if form.id}
        <Text size="tiny" color="muted">{text.place_move_help}</Text>
      {/if}
      <div class="flex flex-wrap gap-2">
        <Button size="small" onclick={save} disabled={busy || !point || !form.name.trim() || isIncomplete}>
          {text.place_save}
        </Button>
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
      <Button size="small" variant="ghost" leadingIcon={mdiStarPlusOutline} onclick={add}>
        {text.place_add}
      </Button>
    </div>
  {/if}
</section>
