<script lang="ts">
  import Combobox, { type ComboBoxOption } from '#lib/components/shared-components/Combobox.svelte';
  import TagPill from '#lib/components/shared-components/TagPill.svelte';
  import { tagChangeConfirmationThreshold } from '#lib/constants.ts';
  import { getSearchableTagsQuery, getTagNamesForAssets, updateTagsByName } from '#lib/folder-permissions/tags.ts';
  import { eventManager } from '#lib/managers/event-manager.svelte.ts';
  import { createQuery, queryClient } from '#lib/queries/client.ts';
  import { FormModal, modalManager, toastManager } from '@immich/ui';
  import { mdiTag } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { SvelteSet } from 'svelte/reactivity';

  interface Props {
    onClose: (updated?: boolean) => void;
    assetIds: string[];
  }

  let { onClose, assetIds }: Props = $props();

  const tagsQuery = createQuery(getSearchableTagsQuery);
  const added = new SvelteSet<string>();
  const removed = new SvelteSet<string>();
  let assigned = $state<Map<string, number> | null>(null);
  let loadError = $state(false);
  let busy = $state(false);

  const loadAssigned = () =>
    getTagNamesForAssets(assetIds)
      .then((rows) => (assigned = new Map(rows.map(({ value, assetIds: ids }) => [value, ids.length]))))
      .catch(() => (loadError = true));

  void loadAssigned();

  const knownNames = $derived([...new Set((tagsQuery.data ?? []).map(({ value }) => value))]);
  const selected = $derived([
    ...[...(assigned ?? [])]
      .filter(([value]) => !added.has(value) && !removed.has(value))
      .map(([value, count]) => ({ value, count })),
    ...[...added].map((value) => ({ value, count: assetIds.length })),
  ]);
  const fullNames = $derived(
    new Set(selected.filter(({ count }) => count === assetIds.length).map(({ value }) => value)),
  );
  const isReady = $derived(assigned !== null && !tagsQuery.isPending);

  const select = (value: string) => {
    removed.delete(value);
    if (assigned?.get(value) !== assetIds.length) {
      added.add(value);
    }
  };

  const handleSelect = (option?: ComboBoxOption) => {
    const value = option?.label.trim();
    if (!value || busy) {
      return;
    }
    select(value);
  };

  const handleRemove = (value: string) => {
    if (busy) {
      return;
    }
    added.delete(value);
    if (assigned?.has(value)) {
      removed.add(value);
    }
  };

  const getTooltipText = (count: number) => {
    if (count < assetIds.length) {
      return $t('tag_on_some_selected_assets', { values: { count, total: assetIds.length } });
    }
    return assetIds.length > 1 ? $t('tag_on_all_selected_assets', { values: { total: assetIds.length } }) : undefined;
  };

  const onSubmit = async () => {
    if (!isReady || busy) {
      return;
    }
    if (added.size === 0 && removed.size === 0) {
      onClose(false);
      return;
    }
    if (
      assetIds.length > tagChangeConfirmationThreshold &&
      !(await modalManager.showDialog({
        prompt: $t('modify_tags_confirmation', { values: { count: assetIds.length } }),
      }))
    ) {
      return;
    }

    busy = true;
    try {
      const { tagged, untagged } = await updateTagsByName(assetIds, { add: [...added], remove: [...removed] });
      if (tagged) {
        toastManager.primary($t('tagged_assets', { values: { count: tagged } }));
      }
      if (untagged) {
        toastManager.primary($t('removed_tagged_assets', { values: { count: untagged } }));
      }
      eventManager.emit('AssetsTag', assetIds);
      void queryClient.invalidateQueries({ queryKey: getSearchableTagsQuery().queryKey });
      onClose(true);
    } catch (error) {
      toastManager.danger((error as Error).message || $t('errors.failed_to_tag_assets'));
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  size="small"
  title={$t('tag_add_edit')}
  icon={mdiTag}
  {onClose}
  {onSubmit}
  submitText={$t('save_tags')}
  onOpenAutoFocus={(event) => event.preventDefault()}
  disabled={!isReady || busy || (selected.length === 0 && (assigned?.size ?? 0) === 0)}
>
  {#if loadError || tagsQuery.isError}
    <p role="alert">{$t('errors.failed_to_tag_assets')}</p>
  {/if}
  <div class="my-4 flex flex-col gap-2">
    <Combobox
      onSelect={handleSelect}
      label={$t('tag')}
      allowCreate
      disabled={busy}
      defaultFirstOption
      options={knownNames.filter((value) => !fullNames.has(value)).map((value) => ({ id: value, label: value, value }))}
      placeholder={$t('search_tags')}
      forceFocus={isReady && (assigned?.size ?? 0) === 0}
    />
  </div>
  <section class="flex flex-wrap gap-1 pt-2">
    {#each selected as { value, count } (value)}
      <TagPill
        label={value}
        partial={count < assetIds.length}
        tooltipText={getTooltipText(count)}
        onRemove={() => handleRemove(value)}
      />
    {/each}
  </section>
</FormModal>
