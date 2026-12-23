<script lang="ts">
  import {
    getLostPeople,
    getLostViewers,
    getOnlyNameDate,
    hasOtherPeople,
    type RepeatChoice,
    type RepeatCopy,
    type RepeatField,
    type RepeatGroup,
  } from '#lib/folder-permissions/repeats.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { getByteUnitString } from '#lib/utils/byte-units.ts';
  import { AssetMediaSize } from '@immich/sdk';
  import { Button, Text } from '@immich/ui';
  import { DateTime } from 'luxon';
  import { locale } from 'svelte-i18n';

  type Props = {
    group: RepeatGroup;
    viewers: Record<string, string[]>;
    text: FolderPermissionsText;
    /** Whether to propose which one stays. Otherwise nothing is removed until one is chosen */
    suggests?: boolean;
    disabled?: boolean;
    onRemove: (choice: RepeatChoice) => void;
    onKeepAll: (ids: string[]) => void;
  };

  let { group, viewers, text, suggests = true, disabled = false, onRemove, onKeepAll }: Props = $props();

  let chosenId = $state<string>();
  let chosenFolderOf = $state<string>();
  let values = $state<Partial<Record<RepeatField, string>>>({});

  const isChosen = $derived(suggests || chosenId !== undefined);
  const keepId = $derived(chosenId ?? group.suggestion.id);
  const keep = $derived(group.copies.find(({ id }) => id === keepId)!);
  const others = $derived(group.copies.filter(({ id }) => id !== keepId));
  const places = $derived(
    group.copies.filter(({ folder }, index) => group.copies.findIndex((copy) => copy.folder === folder) === index),
  );
  const ownPlace = $derived(places.find(({ folder }) => folder === keep.folder)!);
  /** The best copy of a photo that is already sorted goes to the folder where it was sorted */
  const defaultPlace = $derived((ownPlace.isTemporary && places.find(({ isTemporary }) => !isTemporary)) || ownPlace);
  const folderOf = $derived(chosenFolderOf ?? defaultPlace.id);
  const finalPlace = $derived(group.copies.find(({ id }) => id === folderOf)!);
  const lostViewers = $derived(getLostViewers(group.copies, finalPlace.ownerId, viewers));
  const nameDate = $derived(getOnlyNameDate(group.copies, keep)?.nameDate);
  const lostPeople = $derived(getLostPeople(others, keep));

  const formatDate = ({ dateTimeOriginal, timeZone }: RepeatCopy) =>
    dateTimeOriginal
      ? DateTime.fromISO(dateTimeOriginal, { zone: timeZone ?? 'UTC', locale: $locale ?? undefined }).toLocaleString(
          DateTime.DATETIME_MED,
        )
      : '—';

  const formatDay = (date: string) =>
    DateTime.fromISO(date, { zone: 'UTC', locale: $locale ?? undefined }).toLocaleString(DateTime.DATE_MED);

  const valueOf = (copy: RepeatCopy, field: RepeatField) => {
    switch (field) {
      case 'dateTimeOriginal': {
        return copy.hasFileDate ? formatDate(copy) : '';
      }
      case 'location': {
        return copy.latitude === null ? '' : (copy.place ?? `${copy.latitude}, ${copy.longitude}`);
      }
      case 'description': {
        return copy.description ?? '';
      }
      case 'rating': {
        return copy.rating ? '★'.repeat(copy.rating) : '';
      }
    }
  };

  const defaultValue = (field: RepeatField) =>
    values[field] ?? (valueOf(keep, field) ? keepId : (group.copies.find((copy) => valueOf(copy, field)) ?? keep).id);

  const reasons = $derived(
    group.suggestion.reasons.map((reason) => text[`repeats_reason_${reason}`]).join(', ') || text.repeats_no_reason,
  );

  const remove = () =>
    onRemove({
      keepId,
      removeIds: others.map(({ id }) => id),
      values: Object.fromEntries(group.conflicts.map((field) => [field, defaultValue(field)])),
      ...(finalPlace.folder !== keep.folder && { folderOf }),
    });
</script>

<li class="rounded-xl border border-gray-200 p-4 dark:border-gray-700" data-testid="repeat-group">
  <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
    {#each group.copies as copy (copy.id)}
      <div
        class="flex flex-col gap-2 rounded-lg border-2 p-3 {isChosen && copy.id === keepId
          ? 'border-primary'
          : 'border-transparent'}"
        data-testid="repeat-copy"
      >
        <a href={Route.viewAsset({ id: copy.id })} target="_blank" rel="noreferrer">
          <img
            src={getAssetMediaUrl({ id: copy.id, size: AssetMediaSize.Preview })}
            alt={copy.name}
            loading="lazy"
            class="h-56 w-full rounded-md bg-subtle object-contain"
          />
        </a>
        <label class="flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input
            type="radio"
            checked={isChosen && copy.id === keepId}
            {disabled}
            onchange={() => {
              chosenId = copy.id;
              chosenFolderOf = undefined;
            }}
          />
          {text.repeats_keep}
        </label>
        <div class="flex flex-wrap gap-2 text-xs">
          {#if suggests && copy.id === group.suggestion.id}
            <span class="rounded-full bg-primary px-2 py-1 text-light">{text.repeats_suggested}</span>
          {/if}
          {#if copy.isForwarded}
            <span class="rounded-full bg-warning/20 px-2 py-1">{text.repeats_forwarded}</span>
          {/if}
        </div>
        {#if suggests && copy.id === group.suggestion.id}
          <Text size="tiny" color="muted">{reasons}</Text>
        {/if}
        <dl class="flex flex-col gap-1 text-sm wrap-anywhere">
          <div>
            <dt class="sr-only">{text.folder}</dt>
            <dd class="font-semibold">{copy.folder}</dd>
            <dd>{copy.name}</dd>
          </div>
          <div>
            <dt class="inline text-gray-500">{text.repeats_weight}:</dt>
            <dd class="inline font-semibold">{getByteUnitString(copy.size, $locale ?? undefined)}</dd>
          </div>
          <div>
            <dt class="inline text-gray-500">{text.repeats_dimensions}:</dt>
            <dd class="inline">{copy.width ?? '?'} × {copy.height ?? '?'}</dd>
          </div>
          <div>
            <dt class="inline text-gray-500">{text.repeats_date}:</dt>
            <dd class="inline">
              {#if copy.hasFileDate}
                {formatDate(copy)}
              {:else if copy.nameDate}
                {text.repeats_name_date.replace('{date}', () => formatDay(copy.nameDate!))}
              {:else}
                {text.repeats_no_date.replace('{date}', () => formatDate(copy))}
              {/if}
            </dd>
          </div>
          {#if copy.camera}
            <div>
              <dt class="inline text-gray-500">{text.repeats_camera}:</dt>
              <dd class="inline">{copy.camera}</dd>
            </div>
          {/if}
          {#each [[text.description, copy.description], [text.location, copy.place], [text.rating, valueOf(copy, 'rating')], [text.tags, copy.tags.join(', ')], [text.faces, copy.people.join(', ')]] as const as [label, value] (label)}
            {#if value}
              <div>
                <dt class="inline-block text-gray-500 first-letter:uppercase">{label}:</dt>
                <dd class="inline">{value}</dd>
              </div>
            {/if}
          {/each}
          <div title={(viewers[copy.ownerId] ?? []).join(', ')}>
            <dt class="inline text-gray-500">{text.repeats_seen_by}:</dt>
            <dd class="inline">{viewers[copy.ownerId]?.length ?? 0} {text.repeats_people_word}</dd>
          </div>
        </dl>
        {#if copy.hasRaw}
          <Text size="tiny" color="muted">{text.repeats_raw}</Text>
        {/if}
        {#if copy.hasMotion}
          <Text size="tiny" color="muted">{text.repeats_motion}</Text>
        {/if}
      </div>
    {/each}
  </div>

  <div class="mt-4 flex flex-col gap-3">
    {#if isChosen && group.conflicts.length > 0}
      <div class="flex flex-col gap-2 text-sm">
        <Text size="small">{text.repeats_conflict}</Text>
        {#each group.conflicts as field (field)}
          <label class="flex flex-wrap items-center gap-2">
            <span class="w-28">{text[field]}</span>
            <select
              class="max-w-full rounded-lg bg-subtle px-2 py-1"
              aria-label={text[field]}
              value={defaultValue(field)}
              {disabled}
              onchange={({ currentTarget }) => (values[field] = currentTarget.value)}
            >
              {#each group.copies.filter((copy) => valueOf(copy, field)) as copy (copy.id)}
                <option value={copy.id}>{valueOf(copy, field)} ({copy.folder})</option>
              {/each}
            </select>
          </label>
        {/each}
      </div>
    {/if}
    {#if isChosen && places.length > 1}
      <label class="flex flex-wrap items-center gap-2 text-sm">
        {text.repeats_leave_in}
        <select
          class="max-w-full rounded-lg bg-subtle px-2 py-1"
          aria-label={text.repeats_leave_in}
          value={folderOf}
          {disabled}
          onchange={({ currentTarget }) => (chosenFolderOf = currentTarget.value)}
        >
          {#each places as { id, folder } (id)}
            <option value={id}>{folder}</option>
          {/each}
        </select>
      </label>
    {/if}
    {#if isChosen && nameDate}
      <Text size="small">{text.repeats_passes_name_date} {formatDay(nameDate)}</Text>
    {/if}
    {#if isChosen && lostViewers.length > 0}
      <Text size="small" color="danger" data-testid="repeat-lost-viewers">
        {text.repeats_lost_viewers}
        {lostViewers.join(', ')}
      </Text>
    {/if}
    {#if isChosen && lostPeople.length > 0}
      <Text size="small" color="danger">{text.repeats_lost_people} {lostPeople.join(', ')}</Text>
    {/if}
    {#if isChosen && hasOtherPeople(others, keep)}
      <Text size="small" color="danger">{text.repeats_check_people}</Text>
    {/if}
    <div class="flex flex-wrap gap-2">
      <Button size="small" disabled={disabled || !isChosen} onclick={remove}>{text.repeats_remove}</Button>
      <Button size="small" variant="outline" {disabled} onclick={() => onKeepAll(group.copies.map(({ id }) => id))}>
        {text.repeats_keep_all}
      </Button>
    </div>
  </div>
</li>
