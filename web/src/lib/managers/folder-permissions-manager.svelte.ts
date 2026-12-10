import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { getBaseUrl } from '@immich/sdk';
import { SvelteMap } from 'svelte/reactivity';

export const ACT_AS_HEADER = 'x-folder-permissions-owner';

type OwnedAsset = { id: string; ownerId: string };

class FolderPermissionsManager {
  #editable = $state<{ userId: string; ownerIds: string[] }>({ userId: '', ownerIds: [] });
  #loadedFor?: string;
  #owners = new Map<string, string>();

  canEdit(ownerId: string) {
    if (!authManager.authenticated || authManager.isSharedLink) {
      return false;
    }

    if (ownerId === authManager.user.id) {
      return true;
    }

    this.load();
    return this.#editable.userId === authManager.user.id && this.#editable.ownerIds.includes(ownerId);
  }

  load() {
    if (!authManager.authenticated || this.#loadedFor === authManager.user.id) {
      return;
    }

    const userId = authManager.user.id;
    this.#loadedFor = userId;
    this.#owners.clear();
    void fetch(`${getBaseUrl()}/folder-permissions/me`)
      .then((response) => (response.ok ? response.json() : { editableOwnerIds: [] }))
      .then(({ editableOwnerIds }: { editableOwnerIds: string[] }) => {
        if (this.#loadedFor === userId) {
          this.#editable = { userId, ownerIds: editableOwnerIds };
        }
      })
      .catch(() => (this.#loadedFor = undefined));
  }

  remember(assets: OwnedAsset[]) {
    for (const { id, ownerId } of assets) {
      this.#owners.set(id, ownerId);
    }
  }

  getEditableIds(assets: OwnedAsset[]) {
    const editable = assets.filter(({ ownerId }) => this.canEdit(ownerId));
    this.remember(editable);
    return editable.map(({ id }) => id);
  }

  groupByOwner(ids: string[]) {
    const groups = new SvelteMap<string | undefined, string[]>();
    for (const id of ids) {
      const ownerId = this.#owners.get(id);
      const key = ownerId && authManager.authenticated && ownerId !== authManager.user.id ? ownerId : undefined;
      groups.set(key, [...(groups.get(key) ?? []), id]);
    }
    return groups;
  }

  getRequestOptions(ownerId?: string) {
    return ownerId ? { headers: { [ACT_AS_HEADER]: ownerId } } : undefined;
  }
}

export const folderPermissionsManager = new FolderPermissionsManager();
