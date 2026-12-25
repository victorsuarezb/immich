<script lang="ts">
  import AdminPageLayout from '#lib/components/layouts/AdminPageLayout.svelte';
  import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Container } from '@immich/ui';
  import { locale } from 'svelte-i18n';
  import ChangesList from './ChangesList.svelte';
  import DuplicatePeople from './DuplicatePeople.svelte';
  import MetadataWriter from './MetadataWriter.svelte';
  import PermissionsEditor from './PermissionsEditor.svelte';
  import RepeatedPhotos from './RepeatedPhotos.svelte';
  import ReplacePhotos from './ReplacePhotos.svelte';

  const text = $derived(getFolderPermissionsText($locale));
  let tab = $state<'permissions' | 'changes' | 'duplicates' | 'repeats' | 'replace' | 'metadata'>('permissions');
</script>

<AdminPageLayout breadcrumbs={[{ title: text.title }]}>
  <Container size="full">
    <div class="mb-6 flex flex-wrap gap-2" role="tablist">
      {#each [['permissions', text.tab_permissions], ['changes', text.tab_changes], ['duplicates', text.tab_duplicates], ['repeats', text.tab_repeats], ['replace', text.tab_replace], ['metadata', text.tab_metadata]] as const as [id, label] (id)}
        <button
          type="button"
          role="tab"
          aria-selected={tab === id}
          class="rounded-full px-4 py-2 text-sm font-medium {tab === id
            ? 'bg-primary text-light'
            : 'bg-subtle hover:bg-primary/20'}"
          onclick={() => (tab = id)}
        >
          {label}
        </button>
      {/each}
    </div>

    {#if tab === 'permissions'}
      <PermissionsEditor {text} />
    {:else}
      <div class="max-w-(--breakpoint-xl)">
        {#if tab === 'changes'}
          <ChangesList {text} />
        {:else if tab === 'duplicates'}
          <DuplicatePeople {text} />
        {:else if tab === 'repeats'}
          <RepeatedPhotos {text} />
        {:else if tab === 'replace'}
          <ReplacePhotos {text} />
        {:else}
          <MetadataWriter {text} />
        {/if}
      </div>
    {/if}
  </Container>
</AdminPageLayout>
