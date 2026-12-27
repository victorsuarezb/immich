<script lang="ts">
  import {
    getLostNames,
    isUnlike,
    type ReplacementPhoto,
    type ReplacementPreview,
    type UnusedValue,
  } from '#lib/folder-permissions/replacement.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { AssetMediaSize } from '@immich/sdk';
  import { Text } from '@immich/ui';
  import { DateTime } from 'luxon';
  import { locale } from 'svelte-i18n';

  type Props = {
    preview: ReplacementPreview;
    text: FolderPermissionsText;
    checked: boolean;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
  };

  let { preview, text, checked, disabled = false, onChange }: Props = $props();

  const lost = $derived(getLostNames(preview));
  const formatDate = (date: string | null, timeZone: string | null) =>
    date
      ? DateTime.fromISO(date, { zone: timeZone ?? 'UTC', locale: $locale ?? undefined }).toLocaleString(
          DateTime.DATETIME_MED,
        )
      : '—';
  const date = $derived(formatDate(preview.date, preview.timeZone));
  const formatUnused = (value: UnusedValue) => {
    switch (value.field) {
      case 'dateTimeOriginal': {
        return formatDate(value.dateTimeOriginal, value.timeZone);
      }
      case 'location': {
        return `${value.latitude}, ${value.longitude}`;
      }
      case 'description': {
        return `«${value.description}»`;
      }
      case 'rating': {
        return '★'.repeat(value.rating ?? 0);
      }
    }
  };
  const details = $derived(
    [
      [text.repeats_date, preview.hasDate ? date : text.replace_no_date.replace('{date}', () => date)],
      [text.description, preview.description],
      [text.location, preview.latitude === null ? '' : `${preview.latitude}, ${preview.longitude}`],
      [text.rating, preview.rating ? '★'.repeat(preview.rating) : ''],
      [text.tags, preview.tags.join(', ')],
      [text.replace_unused, preview.unused.map((value) => formatUnused(value)).join(' · ')],
      [text.replace_name, preview.name && `${preview.folder}/${preview.name}`],
      [text.replace_added_people, preview.addedPeople.join(', ')],
      [text.replace_others, preview.others.map(({ folder, name }) => `${folder}/${name}`).join(', ')],
      [text.replace_missing, preview.missing.join(', ')],
    ].filter(([, value]) => value),
  );
</script>

{#snippet picture(label: string, photo: ReplacementPhoto, faces: { name: string; box: number[] }[])}
  {const ratio = $derived((photo.width || 3) / (photo.height || 2))}
  <figure class="flex min-w-0 flex-col gap-2">
    <figcaption class="text-sm wrap-anywhere">
      <span class="font-semibold">{label}</span>
      ({photo.width} × {photo.height})
      <br />
      {photo.folder}/{photo.name}
    </figcaption>
    <a
      href={Route.viewAsset({ id: photo.id })}
      target="_blank"
      rel="noreferrer"
      class="relative block w-full overflow-hidden rounded-md bg-subtle"
      style:aspect-ratio={ratio}
      style:max-width="{24 * ratio}rem"
    >
      <img
        src={getAssetMediaUrl({ id: photo.id, size: AssetMediaSize.Preview })}
        alt={photo.name}
        loading="lazy"
        class="size-full"
      />
      {#each faces as { name, box: [left, top, right, bottom] }, index (index)}
        <span
          class="absolute rounded-sm border-2 border-white shadow-[0_0_2px_black]"
          style:left="{left * 100}%"
          style:top="{top * 100}%"
          style:width="{(right - left) * 100}%"
          style:height="{(bottom - top) * 100}%"
          data-testid="replace-face"
        >
          <span class="absolute top-full left-0 bg-black/70 px-1 text-xs whitespace-nowrap text-white">{name}</span>
        </span>
      {/each}
    </a>
  </figure>
{/snippet}

<li class="rounded-xl border border-gray-200 p-4 dark:border-gray-700" data-testid="replace-card">
  <label class="mb-3 flex cursor-pointer items-center gap-2 text-sm font-medium">
    <input type="checkbox" {checked} {disabled} onchange={({ currentTarget }) => onChange(currentTarget.checked)} />
    {text.replace_check}
  </label>
  <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
    {#if preview.old && preview.fresh}
      {@render picture(
        text.replace_old,
        preview.old,
        preview.faces.flatMap(({ name, before }) => (before ? { name, box: before } : [])),
      )}
      {@render picture(
        text.replace_new,
        preview.fresh,
        preview.faces.flatMap(({ name, after }) => (after ? { name, box: after } : [])),
      )}
    {/if}
  </div>
  <dl class="mt-3 flex flex-col gap-1 text-sm wrap-anywhere">
    {#each details as [label, value] (label)}
      <div>
        <dt class="inline-block text-gray-500 first-letter:uppercase">{label}:</dt>
        <dd class="inline">{value}</dd>
      </div>
    {/each}
  </dl>
  {#if isUnlike(preview)}
    <Text size="small" color="danger">{text.replace_unlike}</Text>
  {/if}
  {#if lost.length > 0}
    <Text size="small" color="danger">{text.replace_lost_people}: {lost.join(', ')}</Text>
  {/if}
</li>
