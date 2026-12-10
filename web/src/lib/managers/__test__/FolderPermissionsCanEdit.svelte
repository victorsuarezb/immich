<script lang="ts">
  import { folderPermissionsManager } from '#lib/managers/folder-permissions-manager.svelte.ts';

  let { ownerId }: { ownerId: string } = $props();
  const canEdit = $derived(folderPermissionsManager.canEdit(ownerId));
</script>

<p data-testid="can-edit">{canEdit ? 'yes' : 'no'}</p>
