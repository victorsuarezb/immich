<script lang="ts">
  import { newBatch } from '#lib/folder-permissions/repeats.ts';
  import {
    getRenames,
    isDoubtful,
    parsePairList,
    previewReplacements,
    renameReplaced,
    replacePhotos,
    type ReplacementPreview,
    type ReplacementRename,
    type ReplacementRequest,
    type ReplacementResult,
  } from '#lib/folder-permissions/replacement.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, Text, modalManager, toastManager } from '@immich/ui';
  import { SvelteSet } from 'svelte/reactivity';
  import ReplacePhotoCard from './ReplacePhotoCard.svelte';

  let { text }: { text: FolderPermissionsText } = $props();

  const PREVIEW_SIZE = 10;

  let input = $state<HTMLInputElement>();
  let requests = $state.raw<ReplacementRequest[]>([]);
  let previews = $state.raw<ReplacementPreview[]>([]);
  let error = $state<string | null>(null);
  let progress = $state<{ kind: 'reading' | 'running'; done: number; total: number } | null>(null);
  let renames = $state.raw<ReplacementRename[]>([]);
  let isRenaming = $state(false);
  const checked = new SvelteSet<string>();
  const done = new SvelteSet<string>();

  const pending = $derived(previews.filter(({ newPath }) => !done.has(newPath)));
  const possible = $derived(pending.filter(({ problem }) => !problem));
  const doubtful = $derived(possible.filter((preview) => isDoubtful(preview)));
  const ready = $derived(possible.filter((preview) => !isDoubtful(preview)));
  const problems = $derived(pending.filter(({ problem }) => problem));
  const chosen = $derived(possible.filter(({ newPath }) => checked.has(newPath)));

  const format = (template: string, values: Record<string, number>) => {
    let result = template;
    for (const [key, value] of Object.entries(values)) {
      result = result.replace(`{${key}}`, () => String(value));
    }
    return result;
  };

  const loadRenames = async () => {
    try {
      renames = await getRenames();
    } catch (renamesError) {
      error = (renamesError as Error).message;
    }
  };

  void loadRenames();

  const rename = async () => {
    isRenaming = true;
    try {
      const { renamed } = await renameReplaced();
      toastManager.success(format(text.rename_result, { count: renamed }));
    } catch (renameError) {
      toastManager.danger((renameError as Error).message);
    } finally {
      await loadRenames();
      isRenaming = false;
    }
  };

  const checkReady = () => {
    checked.clear();
    for (const { newPath } of ready) {
      checked.add(newPath);
    }
  };

  const open = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    error = null;
    previews = [];
    checked.clear();
    done.clear();
    try {
      requests = parsePairList(await file.text());
    } catch {
      requests = [];
      error = text.replace_bad_list;
      return;
    }
    try {
      for (let start = 0; start < requests.length; start += PREVIEW_SIZE) {
        progress = { kind: 'reading', done: start, total: requests.length };
        const next = await previewReplacements(requests.slice(start, start + PREVIEW_SIZE));
        previews = [...previews, ...next];
      }
      checkReady();
    } catch (previewError) {
      error = (previewError as Error).message;
    } finally {
      progress = null;
    }
  };

  const showResult = (count: number, skipped: ReplacementResult['skipped']) => {
    if (count > 0) {
      toastManager.success(format(text.replace_result, { count }));
    }
    for (const reason of new Set(skipped.map((skip) => skip.reason))) {
      const total = skipped.filter((skip) => skip.reason === reason).length;
      toastManager.warning(`${text.replace_skipped}: ${total} (${text[`replace_problem_${reason}`]})`);
    }
  };

  const replace = async () => {
    const paths = new Set(chosen.map(({ newPath }) => newPath));
    const confirmed = await modalManager.showDialog({
      prompt: format(text.replace_confirm, { count: paths.size }),
      confirmText: format(text.replace_submit, { count: paths.size }),
    });
    if (!confirmed) {
      return;
    }
    const batch = newBatch();
    const skipped: ReplacementResult['skipped'] = [];
    let count = 0;
    try {
      // One by one, so that the progress is real and each photo is safe before the next
      for (const [index, item] of requests.filter(({ newPath }) => paths.has(newPath)).entries()) {
        progress = { kind: 'running', done: index, total: paths.size };
        const result = await replacePhotos([item], batch);
        count += result.replaced.length;
        skipped.push(...result.skipped);
        for (const { newPath } of result.replaced) {
          done.add(newPath);
          checked.delete(newPath);
        }
      }
    } catch (replaceError) {
      toastManager.danger((replaceError as Error).message);
    } finally {
      progress = null;
      showResult(count, skipped);
    }
  };
</script>

{#snippet section(title: string, list: ReplacementPreview[])}
  {#if list.length > 0}
    <h2 class="mt-6 mb-3 font-semibold">{title} ({list.length})</h2>
    <ul class="flex flex-col gap-4">
      {#each list as preview (preview.newPath)}
        <ReplacePhotoCard
          {preview}
          {text}
          disabled={progress !== null}
          checked={checked.has(preview.newPath)}
          onChange={(isChecked) => (isChecked ? checked.add(preview.newPath) : checked.delete(preview.newPath))}
        />
      {/each}
    </ul>
  {/if}
{/snippet}

<Text class="mb-4" color="muted">{text.replace_help}</Text>

{#if renames.length > 0}
  <section
    class="mb-6 rounded-xl border border-gray-200 p-4 text-sm dark:border-gray-700"
    data-testid="replace-renames"
  >
    <h2 class="mb-2 font-semibold">{text.rename_title}</h2>
    <ul class="mb-3 flex max-h-48 flex-col gap-1 overflow-y-auto wrap-anywhere">
      {#each renames as { id, folder, from, to } (id)}
        <li>{folder}/{from} → {to}</li>
      {/each}
    </ul>
    <Button size="small" loading={isRenaming} disabled={isRenaming || progress !== null} onclick={() => void rename()}>
      {format(text.rename_submit, { count: renames.length })}
    </Button>
  </section>
{/if}

<div class="mb-4 flex flex-wrap items-center gap-4">
  <input
    bind:this={input}
    type="file"
    accept=".json,application/json"
    class="hidden"
    aria-label={text.replace_choose}
    onchange={({ currentTarget }) => {
      const [file] = currentTarget.files ?? [];
      void open(file);
      currentTarget.value = '';
    }}
  />
  <Button size="small" disabled={progress !== null || isRenaming} onclick={() => input?.click()}>
    {text.replace_choose}
  </Button>
  {#if progress}
    <Text size="small">{format(text[`replace_${progress.kind}`], { done: progress.done, total: progress.total })}</Text>
  {/if}
</div>

{#if error}
  <Text class="mb-4" color="danger">{error}</Text>
{/if}

{#if possible.length > 0}
  <div class="flex flex-wrap items-center gap-2 bg-light py-3 md:sticky md:top-0 md:z-1">
    <Button size="small" disabled={progress !== null || chosen.length === 0} onclick={() => void replace()}>
      {format(text.replace_submit, { count: chosen.length })}
    </Button>
    <Button size="small" variant="outline" disabled={progress !== null} onclick={checkReady}>
      {text.replace_check_all}
    </Button>
    <Button size="small" variant="outline" disabled={progress !== null} onclick={() => checked.clear()}>
      {text.replace_check_none}
    </Button>
  </div>
{/if}

{#if done.size > 0}
  <Text class="mt-4" size="small">{text.replace_done}: {done.size}</Text>
{/if}

{@render section(text.replace_doubtful, doubtful)}
{@render section(text.replace_ready, ready)}

{#if problems.length > 0}
  <h2 class="mt-6 mb-3 font-semibold">{text.replace_problems} ({problems.length})</h2>
  <ul class="flex flex-col gap-1 text-sm wrap-anywhere">
    {#each problems as { newPath, oldPath, problem } (newPath)}
      <li>{oldPath} ← {newPath}: {text[`replace_problem_${problem!}`]}</li>
    {/each}
  </ul>
{/if}
