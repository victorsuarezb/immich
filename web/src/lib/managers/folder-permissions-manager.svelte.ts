import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { getBaseUrl } from '@immich/sdk';
import { QueryObserver } from '@tanstack/svelte-query';
import { SvelteMap } from 'svelte/reactivity';

export const ACT_AS_HEADER = 'x-folder-permissions-owner';

type OwnedAsset = { id: string; ownerId: string };
type FolderRights = {
  editableOwnerIds: string[];
  canMergePeople?: boolean;
  canContribute?: boolean;
  archiveRoot?: string | null;
};

const getFolderRights = async (): Promise<FolderRights> => {
  const response = await fetch(`${getBaseUrl()}/folder-permissions/me`);
  if (!response.ok) {
    throw new Error(`The folder permissions could not be loaded: ${response.status}`);
  }
  return response.json();
};

class FolderPermissionsManager {
  #editable = $state<{
    userId: string;
    ownerIds: string[];
    canMergePeople: boolean;
    canContribute: boolean;
    archiveRoot: string | null;
  }>({
    userId: '',
    ownerIds: [],
    canMergePeople: true,
    canContribute: false,
    archiveRoot: null,
  });
  #loadedFor?: string;
  #unsubscribe?: () => void;
  #owners = new Map<string, string>();

  constructor() {
    eventManager.on({
      AuthLogout: () => {
        this.#unsubscribe?.();
        this.#loadedFor = undefined;
      },
    });
  }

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

  canContribute() {
    if (!authManager.authenticated || authManager.isSharedLink) {
      return false;
    }
    this.load();
    return (
      this.#editable.userId === authManager.user.id &&
      (this.#editable.canContribute || this.#editable.ownerIds.length > 0)
    );
  }

  canMergePeople() {
    if (!authManager.authenticated) {
      return false;
    }
    if (authManager.user.isAdmin) {
      return true;
    }
    this.load();
    return this.#editable.userId === authManager.user.id && this.#editable.canMergePeople;
  }

  canRenamePerson(person: { sharedBy?: { role?: string }[] }) {
    if (!authManager.authenticated || authManager.isSharedLink) {
      return false;
    }
    const sharedBy = person.sharedBy ?? [];
    return authManager.user.isAdmin || sharedBy.length === 0 || sharedBy.some(({ role }) => role !== 'read');
  }

  canDownloadFolder(path: string) {
    if (!authManager.authenticated || authManager.isSharedLink) {
      return false;
    }
    this.load();
    return this.#editable.userId === authManager.user.id && !!this.#editable.archiveRoot && !path.startsWith('/');
  }

  toFolderViewPath(path: string) {
    this.load();
    const root = this.#editable.archiveRoot;
    return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
  }

  load() {
    if (!authManager.authenticated || this.#loadedFor === authManager.user.id) {
      return;
    }

    const userId = authManager.user.id;
    this.#loadedFor = userId;
    this.#owners.clear();
    this.#unsubscribe?.();
    this.#unsubscribe = new QueryObserver(queryClient, {
      queryKey: QueryKeys.folderRights({ userId }),
      queryFn: getFolderRights,
      retry: 5,
    }).subscribe(({ data }) => {
      if (data) {
        const { editableOwnerIds: ownerIds, canMergePeople = true, canContribute = false, archiveRoot = null } = data;
        this.#editable = { userId, ownerIds, canMergePeople, canContribute, archiveRoot };
      }
    });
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

  getRequestOptionsForAsset(assetId: string) {
    const ownerId = this.#owners.get(assetId);
    return authManager.authenticated && ownerId !== authManager.user.id ? this.getRequestOptions(ownerId) : undefined;
  }

  getRequestOptions(ownerId?: string) {
    return ownerId ? { headers: { [ACT_AS_HEADER]: ownerId } } : undefined;
  }
}

export const folderPermissionsManager = new FolderPermissionsManager();
