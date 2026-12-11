<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import ContributePhotos from '#lib/folder-permissions/ContributePhotos.svelte';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { locale } from 'svelte-i18n';
  import { page } from '$app/state';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const text = $derived(getFolderPermissionsText($locale));
</script>

<UserPageLayout title={data.meta.title}>
  <ContributePhotos
    {text}
    initialOwnerId={page.url.searchParams.get('ownerId') ?? undefined}
    initialAlbum={page.url.searchParams.get('album') ?? undefined}
  />
</UserPageLayout>
