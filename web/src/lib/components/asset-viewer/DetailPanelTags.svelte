<script lang="ts">
  import HeaderActionButton from '#lib/components/HeaderActionButton.svelte';
  import OnEvents from '#lib/components/OnEvents.svelte';
  import { updateTagsByName } from '#lib/folder-permissions/tags.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';
  import { getAssetInfoQuery } from '#lib/queries/asset.query.ts';
  import { executeMutation, queryClient } from '#lib/queries/client.ts';
  import { untagAssetsMutation } from '#lib/queries/tag.query.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetActions } from '#lib/services/asset.service.ts';
  import { type AssetResponseDto } from '@immich/sdk';
  import { Badge, Link, Text, toastManager } from '@immich/ui';
  import { t } from 'svelte-i18n';

  interface Props {
    asset: AssetResponseDto;
    isOwner: boolean;
  }

  let { asset = $bindable(), isOwner }: Props = $props();

  let tags = $derived(asset.tags || []);

  let canEdit = $derived(isOwner || folderPermissionsManager.canEdit(asset.ownerId));

  const refresh = () =>
    void queryClient.query(getAssetInfoQuery({ id: asset.id })).then((updated) => (asset = updated));

  const handleRemove = (tag: { id: string; value: string }) => {
    if (!isOwner) {
      return updateTagsByName([asset.id], { remove: [tag.value] })
        .then(refresh)
        .catch((error: Error) => toastManager.danger(error.message));
    }
    return executeMutation(untagAssetsMutation, [{ id: tag.id, bulkIdsDto: { ids: [asset.id] } }], {
      onSuccess: refresh,
    });
  };

  const onAssetsTag = async (ids: string[]) => {
    if (ids.includes(asset.id)) {
      asset = await queryClient.query(getAssetInfoQuery({ id: asset.id }));
    }
  };

  const { Tag } = $derived(getAssetActions($t, asset));
</script>

<OnEvents {onAssetsTag} />

{#if canEdit && !authManager.isSharedLink}
  <section class="mt-4 px-4">
    <div class="flex h-10 w-full items-center justify-between text-sm">
      <Text color="muted">{$t('tags')}</Text>
    </div>
    <section class="flex flex-wrap gap-1 pt-2" data-testid="detail-panel-tags">
      {#each tags as tag (tag.id)}
        <Badge onClose={() => handleRemove(tag)} size="small" shape="round" translations={{ close: $t('remove_tag') }}>
          {#if isOwner}
            <Link href={Route.tags({ path: tag.value })} underline={false} class="px-2 font-light">
              {tag.value}
            </Link>
          {:else}
            <span class="px-2 font-light">{tag.value}</span>
          {/if}
        </Badge>
      {/each}
      <HeaderActionButton action={Tag} />
    </section>
  </section>
{:else if tags.length > 0 && !authManager.isSharedLink}
  <section class="mt-4 px-4">
    <div class="flex h-10 w-full items-center justify-between text-sm">
      <Text color="muted">{$t('tags')}</Text>
    </div>
    <section class="flex flex-wrap gap-1 pt-2" data-testid="detail-panel-tags-read-only">
      {#each tags as tag (tag.id)}
        <Badge size="small" shape="round">
          <span class="px-2 font-light">{tag.value}</span>
        </Badge>
      {/each}
    </section>
  </section>
{/if}
