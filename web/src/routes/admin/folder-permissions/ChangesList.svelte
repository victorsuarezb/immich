<script lang="ts">
  import { getChanges, redoChange, undoChange, type ChangeSummary } from '#lib/folder-permissions/api.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, LoadingSpinner, Text, modalManager, toastManager } from '@immich/ui';
  import { locale } from 'svelte-i18n';

  let { text }: { text: FolderPermissionsText } = $props();

  let changes = $state<ChangeSummary[] | null>(null);
  let error = $state<string | null>(null);
  let busy = $state<string | null>(null);

  const load = async () => {
    try {
      changes = await getChanges();
      error = null;
    } catch (loadError) {
      error = (loadError as Error).message;
    }
  };

  void load();

  const formatDate = (value: string) =>
    new Date(value).toLocaleString($locale ?? undefined, { dateStyle: 'medium', timeStyle: 'short' });

  const photoCount = (change: ChangeSummary) =>
    change.fields.includes('contribution')
      ? (change.body?.files?.length ?? 0)
      : change.fields.includes('move')
        ? (change.body?.moves?.length ?? 0)
        : change.fields.includes('copy')
          ? (change.body?.copies?.length ?? 0)
          : change.fields.includes('repeat')
            ? (change.body?.items ?? []).reduce((total, { removed }) => total + removed.length, 0)
            : change.assetIds.length;

  const isWholeArchive = (change: ChangeSummary) => change.fields.includes('name') || change.fields.includes('merge');

  const folderName = (change: ChangeSummary) => change.ownerName?.replace(/^Carpeta: /, '') ?? change.ownerId;

  const faceText = (change: ChangeSummary) =>
    change.method === 'PUT'
      ? text.face_assigned
      : change.method === 'DELETE'
        ? text.face_removed
        : change.method === 'POST'
          ? text.face_added
          : text.faces;

  const handleRedo = async (change: ChangeSummary) => {
    busy = change.at;
    try {
      await redoChange(change.at);
      toastManager.success(text.redo_done);
      await load();
    } catch (redoError) {
      toastManager.danger((redoError as Error).message);
    } finally {
      busy = null;
    }
  };

  const handleUndo = async (change: ChangeSummary) => {
    if (change.supersededBy.length > 0) {
      const confirmed = await modalManager.showDialog({ prompt: text.undo_confirm, confirmText: text.undo });
      if (!confirmed) {
        return;
      }
    }

    busy = change.at;
    try {
      await undoChange(change.at);
      toastManager.success(text.undo_done);
      await load();
    } catch (undoError) {
      toastManager.danger((undoError as Error).message);
    } finally {
      busy = null;
    }
  };

  const repeatText = ({ body }: ChangeSummary) => {
    const names = (body?.items ?? []).flatMap(({ removed }) =>
      removed.map(({ path }) => path.split('/').slice(-2).join('/')),
    );
    return `${text.repeat}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`;
  };
</script>

{#if error}
  <Text color="danger">{error}</Text>
{:else if !changes}
  <LoadingSpinner />
{:else if changes.length === 0}
  <Text>{text.no_changes}</Text>
{:else}
  <table class="w-full text-start text-sm" data-testid="folder-permissions-changes">
    <thead>
      <tr class="border-b text-start">
        <th class="p-2 text-start">{text.when}</th>
        <th class="p-2 text-start">{text.who}</th>
        <th class="p-2 text-start">{text.folder}</th>
        <th class="p-2 text-start">{text.what}</th>
        <th class="p-2 text-start">{text.photos}</th>
        <th class="p-2"></th>
      </tr>
    </thead>
    <tbody>
      {#each changes as change (change.at)}
        <tr class="border-b border-gray-200 dark:border-gray-700">
          <td class="p-2 whitespace-nowrap">{formatDate(change.at)}</td>
          <td class="p-2">{change.email}</td>
          <td class="p-2">{isWholeArchive(change) ? text.whole_archive : folderName(change)}</td>
          <td class="p-2">
            {change.undoOf
              ? `${text.undo_of} (${formatDate(change.undoOf)})`
              : change.redoOf
                ? `${text.redo_of} (${formatDate(change.redoOf)})`
                : change.fields
                    .map((field) =>
                      field === 'tags'
                        ? [
                            text.tags,
                            ...(change.body?.add ?? []).map((value) => `+${value}`),
                            ...(change.body?.remove ?? []).map((value) => `−${value}`),
                          ].join(' ')
                        : field === 'name'
                          ? `${text.name}: ${change.body?.name || '—'}${change.body?.birthDate ? ` (${change.body.birthDate})` : ''}`
                          : field === 'merge'
                            ? `${text.merged_people}: ${(change.body?.merged ?? []).map((value) => value || '—').join(', ')} → ${change.body?.into || '—'}`
                            : field === 'move'
                              ? change.body?.source
                                ? `${text.folder_moved}: ${change.body.source} ${text.folder_moved_to} ${change.body.folder ?? ''}`
                                : `${text.moved_to}: ${change.body?.folder ?? ''}`
                              : field === 'contribution'
                                ? `${text.contribution}: ${change.body?.folder ?? ''}`
                                : field === 'repeat'
                                  ? repeatText(change)
                                  : field === 'copy'
                                    ? `${text.copied_from_phone}: ${change.body?.folder ?? ''}`
                                    : field === 'faces'
                                      ? faceText(change)
                                      : text[field],
                    )
                    .join(', ')}
          </td>
          <td class="p-2">{isWholeArchive(change) ? '—' : photoCount(change)}</td>
          <td class="p-2 text-end">
            {#if change.undoOf || change.redoOf}
              <span></span>
            {:else if change.fields.includes('merge')}
              <Text size="small" color="muted">{text.cannot_undo}</Text>
            {:else if change.undone && change.fields.includes('repeat')}
              <Text size="small" color="muted">{text.undone}</Text>
            {:else if change.undone}
              <div class="flex items-center justify-end gap-2">
                <Text size="small" color="muted">{text.undone}</Text>
                <Button
                  size="small"
                  variant="outline"
                  loading={busy === change.at}
                  disabled={busy !== null}
                  onclick={() => handleRedo(change)}
                >
                  {text.redo}
                </Button>
              </div>
            {:else}
              <Button
                size="small"
                variant="outline"
                loading={busy === change.at}
                disabled={busy !== null}
                onclick={() => handleUndo(change)}
              >
                {text.undo}
              </Button>
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}
