import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { dump as dumpYaml } from 'js-yaml';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  appendFile,
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rmdir,
  stat,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { StorageCore } from 'src/cores/storage.core.js';
import { OnEvent } from 'src/decorators.js';
import { AssetResponseDto, mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { PersonUserRole } from 'src/dtos/person.dto.js';
import { TagResponseDto, mapTag } from 'src/dtos/tag.dto.js';
import {
  AlbumUserRole,
  AssetStatus,
  ImageFormat,
  ImmichWorker,
  JobName,
  Permission,
  QueueJobStatus,
  QueueName,
  SharingDirection,
} from 'src/enum.js';
import {
  AlbumAction,
  ExistingAlbum,
  FolderAssets,
  getAlbumName,
  planAlbums,
} from 'src/folder-permissions/album-plan.js';
import {
  ApplierAction,
  ApplierPlan,
  UNIT_EMAIL_DOMAIN,
  getUnitEmail,
  isUnitEmail,
  planApply,
} from 'src/folder-permissions/applier-plan.js';
import { FolderPermissionsAssetRepository, MovableAsset } from 'src/folder-permissions/asset.repository.js';
import {
  AssetSnapshot,
  ChangeEntry,
  ChangeSummary,
  FaceScope,
  FaceUndo,
  MERGE_METHOD,
  PERSON_METHOD,
  PersonSnapshot,
  REDO_METHOD,
  TAGS_METHOD,
  UNDO_METHOD,
  getFaceScope,
  getFaceUndo,
  getNamePropagation,
  getPersonChanges,
  getTagDifference,
  getUndoExif,
  parseChangeLog,
  parseTagValues,
  summarizeChanges,
} from 'src/folder-permissions/change-log.js';
import {
  AlbumRename,
  CONTRIBUTE_METHOD,
  ContributionBody,
  INBOX_FOLDER,
  MOVE_METHOD,
  MoveBody,
  MoveStep,
  addInboxUnits,
  cleanFolderName,
  cleanWrittenName,
  fromFolderViewPath,
  getFreeFileName,
  getInboxPath,
  isInboxPath,
  isSafeFileName,
  toFileName,
  toFolderViewPath,
  toRelativeFolder,
} from 'src/folder-permissions/contributions.js';
import {
  DelegationRequest,
  PictureChange,
  decideDelegation,
  getCoverAlbum,
  getMergeIds,
  getNameChanges,
  getPictureChanges,
} from 'src/folder-permissions/delegation.js';
import {
  getDownloadArchiveName,
  getDownloadEntries,
  getDownloadFolder,
  planDownloadArchives,
} from 'src/folder-permissions/download.js';
import { FolderExifRepository } from 'src/folder-permissions/exif-file.repository.js';
import { FolderPermissionsFaceRepository } from 'src/folder-permissions/face.repository.js';
import {
  FileMetadataAsset,
  getFieldValues,
  getFileBaseline,
  getMetadataTarget,
  getPersonTags,
  isEmbedded,
  planFileMetadata,
} from 'src/folder-permissions/file-metadata.js';
import { FolderMetadataRepository } from 'src/folder-permissions/file-metadata.repository.js';
import { followRenames } from 'src/folder-permissions/folder-rename.js';
import {
  PICTURE_METHOD,
  PictureBody,
  PictureChoice,
  PictureTarget,
  getSharedFaceIds,
  parsePictureChoices,
  planPictures,
} from 'src/folder-permissions/people-pictures.js';
import { findDuplicateNames, groupPeopleByName } from 'src/folder-permissions/people.js';
import {
  AccessLevel,
  PermissionTable,
  PermissionTableError,
  findUnit,
  getChildUnits,
  isSameOrBelow,
  parsePermissionTable,
  serializePermissionTable,
} from 'src/folder-permissions/permission-table.js';
import {
  PHONE_COPY_METHOD,
  PhoneAsset,
  PhoneCopy,
  PhoneCopyBody,
  findPhoneOriginals,
  planPhoneFiles,
} from 'src/folder-permissions/phone-copy.js';
import { isRawFile, isRawSidecar } from 'src/folder-permissions/raw-files.js';
import type { ArgOf } from 'src/repositories/event.repository.js';
import type { ImmichReadStream } from 'src/repositories/storage.repository.js';
import { Resource } from 'src/resource-paths.js';
import { BaseService } from 'src/services/base.service.js';
import { JobItem, JobOf } from 'src/types.js';
import { updateLockedColumns } from 'src/utils/database.js';
import { asDateString } from 'src/utils/date.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import { handlePromiseError } from 'src/utils/misc.js';
import { upsertTags } from 'src/utils/tag.js';

type ContributionTarget = { album?: string; newFolder?: string; inbox?: boolean };

type SnapshotOptions = { withTags?: boolean; withFaces?: boolean };

type RestorePlan = {
  method: string;
  target: AssetSnapshot[];
  people: PersonSnapshot[];
  scope: FaceScope;
  expected: (person: PersonSnapshot) => { name?: string; birthDate?: string | null };
};

type MoveItem = { id: string; folder: string; name?: string; current?: string };

export const FOLDER_PERMISSIONS_FILE = process.env.FOLDER_PERMISSIONS_FILE ?? '/folder-permissions/permissions.yaml';
export const ALBUM_SYNC_DELAY_MS = 30_000;
/** What the web keeps in memory of the folder view */
export const FOLDER_VIEW_RESOURCE = '/folder-permissions/view';
/** What the web keeps in memory of the rights of the user */
export const FOLDER_RIGHTS_RESOURCE = '/folder-permissions/me';
export const FOLDER_PERMISSIONS_LOG = process.env.FOLDER_PERMISSIONS_LOG ?? '/data/folder-permissions/changes.jsonl';
export const FOLDER_PERMISSIONS_PICTURES =
  process.env.FOLDER_PERMISSIONS_PICTURES ?? '/data/folder-permissions/pictures.jsonl';
export const FOLDER_PERMISSIONS_BACKUPS = process.env.FOLDER_PERMISSIONS_BACKUPS ?? '/data/folder-permissions/backups';
export const FOLDER_PERMISSIONS_TRASH = process.env.FOLDER_PERMISSIONS_TRASH ?? '/data/folder-permissions/trash';
export const FOLDER_PERMISSIONS_INCOMING =
  process.env.FOLDER_PERMISSIONS_INCOMING ?? '/data/folder-permissions/incoming';
export const FOLDER_PERMISSIONS_CRON = process.env.FOLDER_PERMISSIONS_CRON ?? '30 3 * * *';

export const SAVE_WAIT_MS = 15_000;
const DOWNLOAD_KEY_LIFETIME = 24 * 60 * 60 * 1000;

const isId = (id: unknown) =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

type PreparedDownload = { userId: string; assetIds: string[]; expiresAt: number };

export type AfterSuccess = (task: () => Promise<void>) => void;

export type ApplyResult = {
  applied: boolean;
  actions: ApplierAction[];
  warnings: string[];
  errors: string[];
};

export type SaveStatus = { running: boolean } & Partial<ApplyResult>;

@Injectable()
export class FolderPermissionsService extends BaseService {
  private table: PermissionTable | null = null;
  private access = new Map<string, Map<string, string>>();
  private snapshot: {
    loadedAt: number;
    active: boolean;
    editable: Map<string, Set<string>>;
    visible: Map<string, Set<string>>;
    units: Map<string, string>;
  } | null = null;
  trashFolder = FOLDER_PERMISSIONS_TRASH;
  private downloads = new Map<string, PreparedDownload>();
  private saving?: SaveStatus;
  private albumSyncTimer?: NodeJS.Timeout;
  private peopleSyncTimer?: NodeJS.Timeout;
  albumRefreshDelayMs = 3000;
  writeWaitMs = 10_000;
  restoreRotation?: (auth: AuthDto, change: ChangeSummary, undo?: ChangeSummary) => Promise<{ restored: number }>;
  undoRepeats?: (auth: AuthDto, change: ChangeSummary) => Promise<{ restored: number }>;
  undoDeletion?: (auth: AuthDto, change: ChangeSummary) => Promise<{ restored: number }>;
  undoReplacement?: (auth: AuthDto, change: ChangeSummary) => Promise<{ restored: number }>;
  undoRename?: (auth: AuthDto, change: ChangeSummary) => Promise<{ restored: number }>;
  undoFolderRename?: (auth: AuthDto, change: ChangeSummary, undo?: ChangeSummary) => Promise<{ restored: number }>;

  @Inject(FolderPermissionsFaceRepository)
  faceRepository!: FolderPermissionsFaceRepository;

  @Inject(FolderPermissionsAssetRepository)
  movableAssetRepository!: FolderPermissionsAssetRepository;

  @Inject(FolderMetadataRepository)
  metadataFileRepository!: FolderMetadataRepository;

  @Inject(FolderExifRepository)
  exifFileRepository!: FolderExifRepository;

  @OnEvent({ name: 'JobSuccess', workers: [ImmichWorker.Microservices] })
  onJobSuccess({ job }: ArgOf<'JobSuccess'>) {
    if ((job.name === JobName.FacialRecognition || job.name === JobName.AssetExtractMetadata) && this.table) {
      clearTimeout(this.peopleSyncTimer);
      this.peopleSyncTimer = setTimeout(
        () =>
          handlePromiseError(
            this.loadTable()
              .catch(() => this.table)
              .then((table) => (table ? this.sharePeople(table) : undefined)),
            this.logger,
          ),
        ALBUM_SYNC_DELAY_MS,
      );
      return;
    }

    if (job.name !== JobName.LibrarySyncFiles || !this.table) {
      return;
    }

    handlePromiseError(this.copyPhoneFaces(this.table.root, job.data), this.logger);

    clearTimeout(this.albumSyncTimer);
    this.albumSyncTimer = setTimeout(
      () =>
        handlePromiseError(
          this.loadTable()
            .catch(() => this.table)
            .then((table) => (table ? this.syncAlbums(table) : []))
            .then((errors) => {
              for (const error of errors) {
                this.logger.warn(`Folder permissions: ${error}`);
              }
            }),
          this.logger,
        ),
      ALBUM_SYNC_DELAY_MS,
    );
  }

  @OnEvent({ name: 'ConfigInit', workers: [ImmichWorker.Microservices] })
  async onConfigInit() {
    if (!(await this.storageRepository.checkFileExists(FOLDER_PERMISSIONS_FILE))) {
      this.logger.log(`No permission table at ${FOLDER_PERMISSIONS_FILE}: folder permissions are off`);
      return;
    }

    this.cronRepository.create({
      name: 'folderPermissionsApply',
      expression: FOLDER_PERMISSIONS_CRON,
      onTick: () =>
        handlePromiseError(
          this.apply().then(() => {}),
          this.logger,
        ),
      start: true,
    });

    await this.apply();
  }

  getTable() {
    return this.table;
  }

  getAccess() {
    return this.access;
  }

  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Api] })
  onAppBootstrap() {
    this.websocketRepository.setRoomsFn(async (auth) =>
      auth.sharedLink ? [] : [...(await this.getVisibleOwnerIds(auth.user.id))],
    );
  }

  async getVisibleOwnerIds(userId: string): Promise<Set<string>> {
    await this.getEditableOwnerIds(userId);
    return this.snapshot?.visible.get(userId) ?? new Set();
  }

  /** Who can see the photos of each folder account */
  async getViewers(): Promise<Map<string, Set<string>>> {
    await this.getEditableOwnerIds('');
    if (!this.snapshot?.active) {
      throw new BadRequestException('The permission table could not be read');
    }
    const viewers = new Map<string, Set<string>>();
    for (const [userId, ownerIds] of this.snapshot.visible) {
      for (const ownerId of ownerIds) {
        viewers.set(ownerId, (viewers.get(ownerId) ?? new Set()).add(userId));
      }
    }
    return viewers;
  }

  async getEditableOwnerIds(userId: string): Promise<Set<string>> {
    if (!this.snapshot || Date.now() - this.snapshot.loadedAt > 60_000) {
      const editable = new Map<string, Set<string>>();
      const visible = new Map<string, Set<string>>();
      const units = new Map<string, string>();
      let active = false;
      try {
        const table = await this.loadTable();
        const plan = await this.plan(table);
        for (const [unitPath, members] of plan.access) {
          const ownerId = plan.unitAccounts.get(unitPath);
          if (!ownerId) {
            continue;
          }
          units.set(ownerId, unitPath);
          for (const [memberId, level] of members) {
            visible.set(memberId, (visible.get(memberId) ?? new Set()).add(ownerId));
            if (level === AccessLevel.Edit) {
              editable.set(memberId, (editable.get(memberId) ?? new Set()).add(ownerId));
            }
          }
        }
        active = true;
      } catch (error) {
        this.logger.warn(`Folder permissions: no editing rights loaded: ${(error as Error).message}`);
      }
      this.snapshot = { loadedAt: Date.now(), active, editable, visible, units };
    }
    return this.snapshot.editable.get(userId) ?? new Set();
  }

  async getMine(auth: AuthDto) {
    const editableOwnerIds = await this.getEditableOwnerIds(auth.user.id);
    return {
      editableOwnerIds: editableOwnerIds.values().toArray(),
      canMergePeople: !this.isMergeRestricted(auth),
      canContribute: this.canUseInbox(auth),
      archiveRoot: this.snapshot?.active ? await this.getArchiveRoot() : null,
    };
  }

  private canUseInbox(auth: AuthDto) {
    return !!this.snapshot?.active && (auth.user.isAdmin || (this.snapshot.visible.get(auth.user.id)?.size ?? 0) > 0);
  }

  private isMergeRestricted(auth: AuthDto) {
    return !auth.user.isAdmin && !!this.snapshot?.active && (this.snapshot.visible.get(auth.user.id)?.size ?? 0) > 0;
  }

  async delegate(request: DelegationRequest, auth: AuthDto, afterSuccess: AfterSuccess = () => {}): Promise<AuthDto> {
    const isSession = !!auth.session && !auth.sharedLink && !auth.apiKey;
    if (request.header === undefined) {
      const coverOwnerId = isSession ? await this.getCoverOwnerId(request, auth) : undefined;
      if (coverOwnerId) {
        return this.actAs(coverOwnerId, auth);
      }
      await this.watchMerge(request, auth, afterSuccess);
      await this.watchNameChanges(request, auth, afterSuccess);
      await this.watchPictures(request, auth, afterSuccess);
      return auth;
    }

    const decision = decideDelegation(request, {
      isSession,
      isAdminKey: !!auth.apiKey && !auth.sharedLink && auth.user.isAdmin,
      editableOwnerIds: await this.getEditableOwnerIds(auth.user.id),
    });

    if (decision.type === 'none') {
      return auth;
    }

    if (decision.type === 'reject') {
      this.logger.warn(`Folder permissions: ${auth.user.email} ${request.method} ${request.path}: ${decision.reason}`);
      throw new ForbiddenException(decision.reason);
    }

    const owner = await this.actAs(decision.ownerId, auth);
    const ownerId = owner.user.id;
    const faces = await this.faceRepository.getAssetIds(decision.faceIds);
    const assetIds = [...new Set([...decision.assetIds, ...faces.map(({ assetId }) => assetId)])];
    const touchesPeople = request.path.startsWith('/api/faces') || request.path.startsWith('/api/people');
    if (touchesPeople) {
      const assets = await this.assetRepository.getByIds(assetIds);
      if (assets.length !== assetIds.length || assets.some((asset) => asset.ownerId !== ownerId)) {
        throw new ForbiddenException('You cannot edit this folder');
      }
      await this.ensureUnitPeople(auth.user.id, ownerId, decision.personIds);
      afterSuccess(() => this.shareUnitPeople(ownerId));
    }

    if (assetIds.length > 0) {
      await this.recordChange(auth, decision.ownerId, request, assetIds, touchesPeople);
    }

    return owner;
  }

  /** The folder account whose album cover an editor is changing. The app does not send the header */
  private async getCoverOwnerId(request: DelegationRequest, auth: AuthDto) {
    const albumId = getCoverAlbum(request);
    if (!albumId) {
      return;
    }
    const album = await this.albumRepository.getById(albumId);
    const ownerId = album?.albumUsers.find(({ role }) => role === AlbumUserRole.Owner)?.user.id;
    const editableOwnerIds = await this.getEditableOwnerIds(auth.user.id);
    return ownerId && editableOwnerIds.has(ownerId) ? ownerId : undefined;
  }

  private async actAs(ownerId: string, auth: AuthDto): Promise<AuthDto> {
    const owner = await this.userRepository.get(ownerId, {});
    if (!owner || owner.isAdmin) {
      throw new ForbiddenException('You cannot edit this folder');
    }
    return {
      user: {
        id: owner.id,
        isAdmin: false,
        name: owner.name,
        email: owner.email,
        quotaUsageInBytes: owner.quotaUsageInBytes,
        quotaSizeInBytes: owner.quotaSizeInBytes,
      },
      session: auth.session ? { ...auth.session, hasElevatedPermission: false } : undefined,
    };
  }

  private async ensureUnitPeople(editorId: string, ownerId: string, personIds: string[]) {
    for (const personGroupId of personIds) {
      if (await this.personRepository.getByGroupId({ ownerId, personGroupId })) {
        continue;
      }
      const known = await this.personRepository.getByGroupId({ ownerId: editorId, personGroupId });
      if (!known) {
        throw new ForbiddenException('You cannot use this person');
      }
      await this.personRepository.create({ ownerId, personGroupId, name: known.name, birthDate: known.birthDate });
    }
  }

  async shareUnitPeople(ownerId: string) {
    await this.getEditableOwnerIds(ownerId);
    const members = new Map<string, AccessLevel>();
    for (const [userId, owners] of this.snapshot?.visible ?? []) {
      if (owners.has(ownerId)) {
        members.set(userId, this.snapshot?.editable.get(userId)?.has(ownerId) ? AccessLevel.Edit : AccessLevel.View);
      }
    }
    await this.shareOwnerPeople(ownerId, members);
  }

  private async shareOwnerPeople(ownerId: string, members: Map<string, AccessLevel>) {
    const editors = members
      .entries()
      .filter(([, level]) => level === AccessLevel.Edit)
      .map(([userId]) => userId)
      .toArray();
    const viewers = members
      .keys()
      .filter((userId) => !editors.includes(userId))
      .toArray();
    let shared = 0;
    for (const [sharedWithIds, role] of [
      [viewers, PersonUserRole.Read],
      [editors, PersonUserRole.Write],
    ] as const) {
      if (sharedWithIds.length === 0) {
        continue;
      }

      const shares = await this.personUserRepository.createAllForOwner({ ownerId, sharedWithIds, role });
      shared += shares.length;
    }
    if (shared > 0) {
      this.resourceRepository.send({ userIds: members.keys().toArray(), changed: [Resource.people()] });
    }
  }

  private async getPeopleSnapshot(personId: string): Promise<PersonSnapshot[]> {
    const people = await this.personRepository.getForMergePerson([personId]);
    return people.map((person) => ({
      ownerId: person.ownerId,
      personId: person.personGroupId,
      name: person.name,
      birthDate: asDateString(person.birthDate) ?? null,
    }));
  }

  private async watchMerge(request: DelegationRequest, auth: AuthDto, afterSuccess: AfterSuccess) {
    const ids = getMergeIds(request);
    if (!ids) {
      return;
    }
    await this.getEditableOwnerIds(auth.user.id);
    if (this.isMergeRestricted(auth)) {
      throw new ForbiddenException('Only the administrator can merge people');
    }
    if (!this.snapshot?.active || ids.length < 2) {
      return;
    }

    const names = new Map<string, string>();
    for (const id of ids) {
      const person = await this.personRepository.getByGroupId({ ownerId: auth.user.id, personGroupId: id });
      if (person) {
        names.set(id, person.name);
      }
    }
    const [targetId, ...sourceIds] = ids.filter((id) => names.has(id));
    if (targetId && sourceIds.length > 0) {
      afterSuccess(async () => {
        await this.completeMerge(targetId, sourceIds);
        await this.appendChange({
          at: new Date().toISOString(),
          userId: auth.user.id,
          email: auth.user.email,
          ownerId: auth.user.id,
          method: MERGE_METHOD,
          path: '/api/people/merge',
          body: { into: names.get(targetId) ?? '', merged: sourceIds.map((id) => names.get(id) ?? '') },
          before: [],
        });
      });
    }
  }

  private async completeMerge(targetId: string, sourceIds: string[]) {
    const ownerIds = new Set<string>();
    for (const sourceId of sourceIds) {
      await this.personRepository.reassignFaces({ oldPersonGroupId: sourceId, newPersonGroupId: targetId });
      const people = await this.personRepository.getForMergePerson([sourceId, targetId]);
      const targets = new Map(
        people.filter((person) => person.personGroupId === targetId).map((person) => [person.ownerId, person]),
      );
      const sources = people.filter((person) => person.personGroupId === sourceId);

      for (const source of sources) {
        ownerIds.add(source.ownerId);
        const target = targets.get(source.ownerId);
        if (!target) {
          await this.personRepository.updateGroupId({
            ownerId: source.ownerId,
            oldPersonGroupId: sourceId,
            newPersonGroupId: targetId,
          });
          continue;
        }
        const name = !target.name && source.name ? source.name : undefined;
        const birthDate = !target.birthDate && source.birthDate ? source.birthDate : undefined;
        if (name !== undefined || birthDate !== undefined) {
          await this.personRepository.update({ ownerId: source.ownerId, personGroupId: targetId, name, birthDate });
        }
        const deleted = await this.personRepository.delete([sourceId], source.ownerId);
        for (const { thumbnailPath } of deleted) {
          if (thumbnailPath) {
            await this.storageRepository.unlink(thumbnailPath).catch(() => {});
          }
        }
      }
    }

    await this.personRepository.deleteEmptyGroups();
    if (ownerIds.size > 0) {
      this.resourceRepository.send({
        userIds: [...ownerIds],
        changed: [Resource.people(), Resource.searchPerson(), Resource.faces()],
      });
    }
  }

  private async watchNameChanges(request: DelegationRequest, auth: AuthDto, afterSuccess: AfterSuccess) {
    const changes = getNameChanges(request);
    if (changes.length === 0 || auth.sharedLink) {
      return;
    }

    const editable = await this.getEditableOwnerIds(auth.user.id);
    if (!this.snapshot?.active) {
      return;
    }

    const visible = this.snapshot.visible.get(auth.user.id) ?? new Set<string>();
    const before = new Map<string, PersonSnapshot[]>();
    for (const { personId, personal } of changes) {
      const people = await this.getPeopleSnapshot(personId);
      const isMine = people.some((person) => person.ownerId === auth.user.id);
      const canName = auth.user.isAdmin || people.some((person) => editable.has(person.ownerId));
      if (!canName && people.some((person) => visible.has(person.ownerId))) {
        throw new ForbiddenException('Only editors can rename people of shared folders');
      }
      if (isMine && canName && !personal) {
        before.set(personId, people);
      }
    }

    if (before.size > 0) {
      afterSuccess(() => this.propagateNames(auth, before));
    }
  }

  private async propagateNames(auth: AuthDto, before: Map<string, PersonSnapshot[]>) {
    for (const [personId, people] of before) {
      const previous = people.find((person) => person.ownerId === auth.user.id)!;
      const current = await this.getPeopleSnapshot(personId);
      const next = current.find((person) => person.ownerId === auth.user.id);
      if (!next || (next.name === previous.name && next.birthDate === previous.birthDate)) {
        continue;
      }

      for (const { person, name, birthDate } of getNamePropagation(current, {
        editorId: auth.user.id,
        previous,
        next,
      })) {
        await this.personRepository.update({ ownerId: person.ownerId, personGroupId: personId, name, birthDate });
      }

      const after = await this.getPeopleSnapshot(personId);
      await this.appendChange({
        at: new Date().toISOString(),
        userId: auth.user.id,
        email: auth.user.email,
        ownerId: auth.user.id,
        method: PERSON_METHOD,
        path: `/api/people/${personId}`,
        body: { name: next.name, birthDate: next.birthDate },
        before: [],
        people: getPersonChanges(people, after),
      });
      this.resourceRepository.send({
        userIds: after.map(({ ownerId }) => ownerId),
        changed: [Resource.person({ id: personId }), Resource.searchPerson()],
      });
    }
  }

  private async watchPictures(request: DelegationRequest, auth: AuthDto, afterSuccess: AfterSuccess) {
    const changes = getPictureChanges(request);
    if (changes.length === 0 || auth.sharedLink) {
      return;
    }
    const admin = await this.userRepository.getAdmin();
    const before = new Map<string, string | null>();
    for (const { personId } of changes) {
      const person =
        admin && (await this.personRepository.getByGroupId({ ownerId: admin.id, personGroupId: personId }));
      before.set(personId, person?.faceAssetId ?? null);
    }
    afterSuccess(() => this.rememberPictures(auth, changes, before));
  }

  private async rememberPictures(auth: AuthDto, changes: PictureChange[], before: Map<string, string | null>) {
    const userId = auth.user.id;
    const editable = await this.getEditableOwnerIds(userId);
    for (const { personId, assetId } of changes) {
      const person = await this.personRepository.getByGroupId({ ownerId: userId, personGroupId: personId });
      const [face] = person?.faceAssetId ? await this.faceRepository.getAssetIds([person.faceAssetId]) : [];
      const asset = face?.assetId === assetId ? await this.assetRepository.getById(assetId) : undefined;
      if (!person || !asset) {
        continue;
      }
      const isShared = auth.user.isAdmin || editable.has(asset.ownerId);
      await this.appendPictureChoice({ userId, personId, faceId: face.id, isShared });
      if (!isShared) {
        continue;
      }
      await this.sharePicture(userId, personId);
      const from = before.get(personId) ?? null;
      if (from === face.id) {
        continue;
      }
      const body: PictureBody = { personId, name: person.name, from, to: face.id };
      await this.appendPictureChange(auth, { method: PICTURE_METHOD, body });
    }
  }

  private async appendPictureChoice(choice: PictureChoice) {
    await mkdir(dirname(FOLDER_PERMISSIONS_PICTURES), { recursive: true });
    await appendFile(FOLDER_PERMISSIONS_PICTURES, `${JSON.stringify(choice)}\n`);
  }

  private async appendPictureChange(
    auth: AuthDto,
    change: Pick<ChangeEntry, 'method' | 'undoOf' | 'redoOf'> & { body: PictureBody },
  ) {
    const { personId, name } = change.body;
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: auth.user.id,
      path: '',
      before: [],
      people: [{ ownerId: auth.user.id, personId, name, birthDate: null }],
      ...change,
    });
  }

  /** Everyone goes back to the picture that the administrator had, or to the chosen one again */
  private async undoPicture(auth: AuthDto, change: ChangeSummary, isRedo = false) {
    const body = change.body as PictureBody;
    const { personId, from, to } = body;
    const userId = auth.user.id;
    const faceId = isRedo ? to : from;
    const [face] = faceId ? await this.faceRepository.getAssetIds([faceId]) : [];
    const asset = face && (await this.assetRepository.getById(face.assetId));
    const faces = asset && !asset.deletedAt ? await this.faceRepository.getFaces([asset.id]) : [];
    const person = await this.personRepository.getByGroupId({ ownerId: userId, personGroupId: personId });
    if (!faceId || !person || faces.find(({ id }) => id === faceId)?.personId !== personId) {
      throw new BadRequestException('The other photo of this person is no longer available');
    }

    await this.personRepository.update({ ownerId: userId, personGroupId: personId, faceAssetId: faceId });
    await this.jobRepository.queue({
      name: JobName.PersonGenerateThumbnail,
      data: { ownerId: userId, personGroupId: personId },
    });
    await this.appendPictureChoice({ userId, personId, faceId, isShared: true });
    await this.sharePicture(userId, personId);
    await this.appendPictureChange(auth, {
      body,
      ...(isRedo ? { method: REDO_METHOD, redoOf: change.at } : { method: UNDO_METHOD, undoOf: change.at }),
    });
    this.resourceRepository.send({ userIds: [userId], changed: [Resource.people(), Resource.searchPerson()] });
    return { restored: 1 };
  }

  /** The picture of who chose it is still being made, so each account makes its own */
  private async sharePicture(chooserId: string, personId: string) {
    const targets = await this.faceRepository.getPictureTargets(chooserId, UNIT_EMAIL_DOMAIN, personId);
    const planned = planPictures(targets, await this.readPictureChoices());
    for (const { ownerId, personGroupId, faceAssetId } of planned) {
      await this.personRepository.update({ ownerId, personGroupId, faceAssetId });
      await this.jobRepository.queue({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
    }
    this.announcePictures(planned);
  }

  private async sharePictures() {
    try {
      const admin = await this.userRepository.getAdmin();
      if (!admin) {
        return;
      }
      const targets = await this.faceRepository.getPictureTargets(admin.id, UNIT_EMAIL_DOMAIN);
      const planned = planPictures(targets, await this.readPictureChoices()).filter(({ source }) => source);
      const shared: PictureTarget[] = [];
      for (const target of planned) {
        const { ownerId, personGroupId, faceAssetId, source, thumbnailPath: old } = target;
        const format = posix.extname(source).slice(1) as ImageFormat;
        const thumbnailPath = StorageCore.getPersonThumbnailPath({ ownerId, personGroupId }, format);
        try {
          await mkdir(dirname(thumbnailPath), { recursive: true });
          await copyFile(source, thumbnailPath);
        } catch (error) {
          this.logger.warn(`Folder permissions: could not copy a face picture: ${(error as Error).message}`);
          continue;
        }
        await this.personRepository.update({ ownerId, personGroupId, faceAssetId, thumbnailPath });
        if (old && old !== thumbnailPath) {
          await this.storageRepository.unlink(old).catch(() => {});
        }
        shared.push(target);
      }
      this.announcePictures(shared);
      if (shared.length > 0) {
        this.logger.log(`Folder permissions: ${shared.length} face pictures are now the shared ones`);
      }
    } catch (error) {
      this.logger.error(`Folder permissions: sharing face pictures failed: ${(error as Error).message}`);
    }
  }

  private announcePictures(targets: PictureTarget[]) {
    const userIds = [...new Set(targets.map(({ ownerId }) => ownerId))];
    if (userIds.length > 0) {
      this.resourceRepository.send({ userIds, changed: [Resource.people(), Resource.searchPerson()] });
    }
  }

  private async readPictureChoices() {
    return parsePictureChoices(await readFile(FOLDER_PERMISSIONS_PICTURES, 'utf8').catch(() => ''));
  }

  async snapshotAssets(ownerId: string, assetIds: string[], options: SnapshotOptions = {}) {
    const owned = await this.snapshotOwnedAssets(new Set([ownerId]), assetIds, options);
    return owned.map(({ snapshot }) => snapshot);
  }

  private async snapshotOwnedAssets(
    ownerIds: Set<string>,
    assetIds: string[],
    { withTags = false, withFaces = false }: SnapshotOptions,
  ) {
    const owned: { ownerId: string; snapshot: AssetSnapshot }[] = [];
    const faces = withFaces ? await this.faceRepository.getFaces(assetIds) : [];
    for (const assetId of assetIds.slice(0, 1000)) {
      const asset = await this.assetRepository.getById(assetId, { exifInfo: true });
      if (!asset || !ownerIds.has(asset.ownerId)) {
        continue;
      }
      const snapshot: AssetSnapshot = {
        id: asset.id,
        dateTimeOriginal: (asset.exifInfo?.dateTimeOriginal as unknown as string | null) ?? null,
        timeZone: asset.exifInfo?.timeZone ?? null,
        latitude: asset.exifInfo?.latitude ?? null,
        longitude: asset.exifInfo?.longitude ?? null,
        description: asset.exifInfo?.description ?? null,
        rating: asset.exifInfo?.rating ?? null,
        ...(withTags && { tags: await this.getTagValues(asset.id) }),
        ...(withFaces && {
          faces: faces.filter((face) => face.assetId === asset.id).map(({ id, personId }) => ({ id, personId })),
        }),
      };
      owned.push({ ownerId: asset.ownerId, snapshot });
    }
    return owned;
  }

  async getTagValues(assetId: string) {
    const { tags } = await this.assetRepository.getForUpdateTags(assetId);
    return tags.map(({ value }) => value).sort((a, b) => a.localeCompare(b));
  }

  async getFolderPaths(auth: AuthDto): Promise<string[]> {
    const root = await this.getArchiveRoot();
    const paths = new Set<string>();
    for (const ownerId of await this.getFolderOwnerIds(auth)) {
      for (const path of await this.viewRepository.getUniqueOriginalPaths(ownerId)) {
        paths.add(toFolderViewPath(root, path));
      }
    }
    return paths
      .values()
      .toArray()
      .sort((a, b) => a.localeCompare(b));
  }

  async getFolderAssets(auth: AuthDto, path = ''): Promise<AssetResponseDto[]> {
    const root = await this.getArchiveRoot();
    const absolute = fromFolderViewPath(root, path);
    const assets = [];
    for (const ownerId of await this.getFolderOwnerIds(auth)) {
      assets.push(...(await this.viewRepository.getAssetsByOriginalPath(ownerId, absolute)));
    }
    return assets
      .toSorted((a, b) => posix.basename(a.originalPath).localeCompare(posix.basename(b.originalPath)))
      .map((asset) => mapAsset(asset, { auth }));
  }

  async getDownloadInfo(auth: AuthDto, body: unknown) {
    const { path = '' } = (body ?? {}) as Record<string, unknown>;
    if (typeof path !== 'string') {
      throw new BadRequestException('Expected a folder path');
    }
    const root = await this.getArchiveRoot();
    const folder = root ? getDownloadFolder(root, path) : null;
    if (!root || !folder) {
      throw new BadRequestException('This folder cannot be downloaded');
    }
    const ownerIds = [...(await this.getFolderOwnerIds(auth))];
    const files = await this.movableAssetRepository.getForDownload(ownerIds, folder);
    const { totalSize, archives } = planDownloadArchives(files);
    this.forgetExpiredDownloads();
    return {
      name: getDownloadArchiveName(root, folder),
      totalSize,
      archives: archives.map(({ size, assetIds }) => ({
        size,
        count: assetIds.length,
        key: this.prepareDownload(auth.user.id, assetIds),
      })),
    };
  }

  async downloadArchive(auth: AuthDto, key: string, archiveName?: string): Promise<ImmichReadStream> {
    const prepared = this.downloads.get(key);
    if (!prepared || prepared.userId !== auth.user.id || prepared.expiresAt < Date.now()) {
      throw new BadRequestException('This download has expired. Press Download again');
    }
    const root = await this.getArchiveRoot();
    if (!root) {
      throw new BadRequestException('There is no archive to download');
    }
    const ownerIds = [...(await this.getFolderOwnerIds(auth))];
    const files = await this.movableAssetRepository.getForDownload(ownerIds, root, prepared.assetIds);
    if (files.length !== prepared.assetIds.length) {
      throw new ForbiddenException('Some photos are not in your folders');
    }

    const zip = this.storageRepository.createZipStream();
    for (const entry of getDownloadEntries(root, files)) {
      const source = await this.storageRepository.realpath(entry.source).catch(() => null);
      if (source) {
        zip.addFile(source, entry.name);
      } else {
        this.logger.warn(`Folder download: missing file ${entry.source}`);
      }
    }
    void zip.finalize();

    const name = archiveName?.trim() || 'archivo';
    return {
      stream: zip.stream,
      type: 'application/zip',
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(name)}.zip`,
    };
  }

  private prepareDownload(userId: string, assetIds: string[]) {
    const key = randomUUID();
    this.downloads.set(key, { userId, assetIds, expiresAt: Date.now() + DOWNLOAD_KEY_LIFETIME });
    return key;
  }

  private forgetExpiredDownloads() {
    const now = Date.now();
    for (const [key, { expiresAt }] of this.downloads) {
      if (expiresAt < now) {
        this.downloads.delete(key);
      }
    }
  }

  private async getFolderOwnerIds(auth: AuthDto) {
    const ownerIds = new Set([auth.user.id, ...(await this.getVisibleOwnerIds(auth.user.id))]);
    if (auth.user.isAdmin) {
      for (const ownerId of this.snapshot?.units.keys() ?? []) {
        ownerIds.add(ownerId);
      }
    }
    return ownerIds;
  }

  private async getArchiveRoot() {
    try {
      const { root } = await this.readTable();
      return root;
    } catch {
      return null;
    }
  }

  async getSearchableTags(auth: AuthDto): Promise<TagResponseDto[]> {
    const ownerIds = [auth.user.id, ...(await this.getVisibleOwnerIds(auth.user.id))];
    const byValue = new Map<string, TagResponseDto>();
    for (const ownerId of ownerIds) {
      for (const tag of await this.tagRepository.getAll(ownerId)) {
        if (!byValue.has(tag.value)) {
          byValue.set(tag.value, mapTag(tag));
        }
      }
    }
    return byValue
      .values()
      .toArray()
      .sort((a, b) => a.value.localeCompare(b.value));
  }

  async getTagsForAssets(auth: AuthDto, body: unknown): Promise<{ value: string; assetIds: string[] }[]> {
    const assetIds = this.parseAssetIds(body);
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: assetIds });
    const assignments = await this.tagRepository.getIdsForAssets(assetIds);
    const byValue = new Map<string, Set<string>>();
    for (const { tagId, assetIds: tagged } of assignments) {
      const tag = await this.tagRepository.get(tagId);
      if (!tag) {
        continue;
      }
      const ids = byValue.get(tag.value) ?? new Set<string>();
      for (const id of tagged) {
        ids.add(id);
      }
      byValue.set(tag.value, ids);
    }
    return [...byValue].map(([value, ids]) => ({ value, assetIds: [...ids] }));
  }

  async updateTagsForAssets(auth: AuthDto, body: unknown) {
    const assetIds = this.parseAssetIds(body);
    let add: string[];
    let remove: string[];
    try {
      add = parseTagValues((body as Record<string, unknown>).add);
      remove = parseTagValues((body as Record<string, unknown>).remove).filter((value) => !add.includes(value));
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }

    const assets = await this.assetRepository.getByIds(assetIds);
    if (assets.length !== assetIds.length) {
      throw new BadRequestException('Asset not found');
    }

    const editable = await this.getEditableOwnerIds(auth.user.id);
    const byOwner = new Map<string, string[]>();
    for (const asset of assets) {
      if (asset.ownerId !== auth.user.id && !editable.has(asset.ownerId)) {
        throw new ForbiddenException('You cannot edit this folder');
      }
      byOwner.set(asset.ownerId, [...(byOwner.get(asset.ownerId) ?? []), asset.id]);
    }

    let tagged = 0;
    let untagged = 0;
    for (const [ownerId, ids] of byOwner) {
      if (ownerId !== auth.user.id) {
        await this.recordTagChange(auth, ownerId, ids, { add, remove });
      }
      const result = await this.applyTagValues(ownerId, ids, add, remove);
      tagged += result.tagged;
      untagged += result.untagged;
    }
    return { tagged, untagged };
  }

  private parseAssetIds(body: unknown) {
    const value = body && typeof body === 'object' ? (body as Record<string, unknown>).assetIds : undefined;
    if (!Array.isArray(value) || value.length === 0 || value.length > 1000 || value.some((id) => !isId(id))) {
      throw new BadRequestException('assetIds must be a list of up to 1000 asset ids');
    }
    return [...new Set(value as string[])];
  }

  private async recordTagChange(
    auth: AuthDto,
    ownerId: string,
    assetIds: string[],
    body: { add: string[]; remove: string[] },
  ) {
    const before = await this.snapshotAssets(ownerId, assetIds, { withTags: true });
    try {
      await this.appendChange({
        at: new Date().toISOString(),
        userId: auth.user.id,
        email: auth.user.email,
        ownerId,
        method: TAGS_METHOD,
        path: '/api/folder-permissions/tags/assets',
        body,
        before,
      });
    } catch (error) {
      this.logger.error(`Folder permissions: could not write the change log: ${(error as Error).message}`);
      throw new ForbiddenException('Changes cannot be recorded right now, so editing is paused');
    }
  }

  async applyTagValues(ownerId: string, assetIds: string[], add: string[], remove: string[]) {
    const tagged = new Set<string>();
    const untagged = new Set<string>();

    if (add.length > 0) {
      const tags = await upsertTags(this.tagRepository, { userId: ownerId, tags: add });
      const results = await this.tagRepository.upsertAssetIds(
        tags.flatMap((tag) => assetIds.map((assetId) => ({ tagId: tag.id, assetId }))),
      );
      for (const { assetId } of results) {
        tagged.add(assetId);
      }
    }

    if (remove.length > 0) {
      const tagIds: string[] = [];
      for (const value of remove) {
        const tag = await this.tagRepository.getByValue(ownerId, value);
        if (tag) {
          tagIds.push(tag.id);
        }
      }
      for (const { assetId } of await this.tagRepository.deleteAssetIds(tagIds, assetIds)) {
        untagged.add(assetId);
      }
    }

    for (const assetId of tagged.union(untagged)) {
      const { tags } = await this.assetRepository.getForUpdateTags(assetId);
      await this.assetRepository.upsertExif({
        exif: updateLockedColumns({ assetId, tags: tags.map(({ value }) => value) }),
        lockedPropertiesBehavior: 'append',
      });
      await (tagged.has(assetId)
        ? this.eventRepository.emit('AssetTag', { assetId, userId: ownerId })
        : this.eventRepository.emit('AssetUntag', { assetId }));
    }

    if (tagged.size > 0 || untagged.size > 0) {
      this.resourceRepository.send({ userIds: [ownerId], changed: [Resource.tags()] });
    }

    return { tagged: tagged.size, untagged: untagged.size };
  }

  private async recordChange(
    auth: AuthDto,
    ownerId: string,
    request: DelegationRequest,
    assetIds: string[],
    withFaces: boolean,
  ) {
    const before = await this.snapshotAssets(ownerId, assetIds, { withFaces });

    const entry = {
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId,
      method: request.method,
      path: request.path,
      body: (request.body ?? {}) as Record<string, unknown>,
      before,
    };

    try {
      await this.appendChange(entry);
    } catch (error) {
      this.logger.error(`Folder permissions: could not write the change log: ${(error as Error).message}`);
      throw new ForbiddenException('Changes cannot be recorded right now, so editing is paused');
    }
  }

  async appendChange(entry: ChangeEntry) {
    await mkdir(dirname(FOLDER_PERMISSIONS_LOG), { recursive: true });
    await appendFile(FOLDER_PERMISSIONS_LOG, `${JSON.stringify(entry)}\n`);
  }

  /** With the paths that the folders have now */
  async readChanges(): Promise<ChangeEntry[]> {
    return followRenames(await this.readLog());
  }

  private async readLog(): Promise<ChangeEntry[]> {
    try {
      return parseChangeLog(await readFile(FOLDER_PERMISSIONS_LOG, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }
  }

  async getChanges(limit = 300) {
    const summaries = summarizeChanges(await this.readLog());
    const users = await this.userRepository.getList();
    const names = new Map(users.map((user) => [user.id, user.name]));
    return summaries
      .toReversed()
      .slice(0, limit)
      .map((summary) => ({ ...summary, ownerName: names.get(summary.ownerId) ?? null }));
  }

  async undoChange(auth: AuthDto, at: string) {
    const change = await this.getActionTarget(at);
    if (change.undone) {
      throw new BadRequestException('This change was already undone');
    }
    if (change.fields.includes('merge')) {
      throw new BadRequestException('Merging people cannot be undone');
    }
    if (change.fields.includes('contribution')) {
      return this.undoContribution(auth, change);
    }
    if (change.fields.includes('move')) {
      return this.undoMove(auth, change);
    }
    if (change.fields.includes('picture')) {
      return this.undoPicture(auth, change);
    }
    if (change.fields.includes('copy')) {
      return this.undoPhoneCopy(auth, change);
    }
    if (change.fields.includes('rotation') && this.restoreRotation) {
      return this.restoreRotation(auth, change);
    }
    if (change.fields.includes('repeat') && this.undoRepeats) {
      return this.undoRepeats(auth, change);
    }
    if (change.fields.includes('deletion') && this.undoDeletion) {
      return this.undoDeletion(auth, change);
    }
    if (change.fields.includes('replacement') && this.undoReplacement) {
      return this.undoReplacement(auth, change);
    }
    if (change.fields.includes('rename') && this.undoRename) {
      return this.undoRename(auth, change);
    }
    if (change.fields.includes('folder-rename') && this.undoFolderRename) {
      return this.undoFolderRename(auth, change);
    }
    const wanted = change.body as { name?: string; birthDate?: string | null };
    return this.restoreChange(auth, change, {
      method: UNDO_METHOD,
      target: change.before,
      people: change.people ?? [],
      scope: getFaceScope(change),
      expected: () => wanted,
    });
  }

  async redoChange(auth: AuthDto, at: string) {
    const summaries = summarizeChanges(await this.readChanges());
    const change = await this.getActionTarget(at, summaries);
    const undo = summaries.find((summary) => summary.at === change.undoneBy);
    if (!undo) {
      throw new BadRequestException('This change is not undone');
    }
    if (change.fields.includes('contribution')) {
      return this.redoContribution(auth, change, undo);
    }
    if (change.fields.includes('move')) {
      return this.undoMove(auth, change, undo);
    }
    if (change.fields.includes('picture')) {
      return this.undoPicture(auth, change, true);
    }
    if (change.fields.includes('copy')) {
      return this.redoPhoneCopy(auth, change, undo);
    }
    if (change.fields.includes('rotation') && this.restoreRotation) {
      return this.restoreRotation(auth, change, undo);
    }
    if (change.fields.includes('folder-rename') && this.undoFolderRename) {
      return this.undoFolderRename(auth, change, undo);
    }
    if (change.fields.includes('repeat')) {
      throw new BadRequestException('Look for repeated photos again to remove them');
    }
    if (change.fields.includes('deletion')) {
      throw new BadRequestException('Select the photos again to delete them');
    }
    if (change.fields.includes('replacement')) {
      throw new BadRequestException('Open the list of photos again to replace them');
    }
    if (change.fields.includes('rename')) {
      throw new BadRequestException('Give the photos their name again from the list of replaced photos');
    }
    const faceIds = (undo.body as { faceIds?: string[] }).faceIds;
    return this.restoreChange(auth, change, {
      method: REDO_METHOD,
      target: undo.before,
      people: undo.people ?? [],
      scope: faceIds ? { faceIds } : getFaceScope(change),
      expected: ({ ownerId, personId }) =>
        (change.people ?? []).find((person) => person.ownerId === ownerId && person.personId === personId) ?? {},
    });
  }

  private async getActionTarget(at: string, known?: ChangeSummary[]) {
    const summaries = known ?? summarizeChanges(await this.readChanges());
    const change = summaries.find((summary) => summary.at === at);
    if (!change || change.undoOf || change.redoOf) {
      throw new BadRequestException('Change not found');
    }
    return change;
  }

  private async restoreChange(
    auth: AuthDto,
    change: ChangeSummary,
    { method, target, people: wantedPeople, scope, expected }: RestorePlan,
  ) {
    const assetIds = target.map(({ id }) => id);
    const withTags = change.fields.includes('tags');
    const withFaces = change.fields.includes('faces');
    await this.getEditableOwnerIds('');
    const ownerIds = new Set([change.ownerId, ...(this.snapshot?.units.keys() ?? [])]);
    const owned = await this.snapshotOwnedAssets(ownerIds, assetIds, { withTags, withFaces });
    const current = owned.map(({ snapshot }) => snapshot);
    const snapshots = await Promise.all(change.personIds.map((id) => this.getPeopleSnapshot(id)));
    const people = snapshots.flat();
    const faceSteps = new Map<string, FaceUndo[]>();
    const faceIds: string[] = [];
    for (const snapshot of target) {
      const now = current.find(({ id }) => id === snapshot.id);
      if (!withFaces || !snapshot.faces || !now) {
        continue;
      }
      const steps = getFaceUndo(snapshot.faces, now.faces ?? [], scope);
      faceSteps.set(snapshot.id, steps);
      faceIds.push(...steps.map(({ faceId }) => faceId));
    }
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: change.ownerId,
      method,
      path: '',
      body: withFaces ? { faceIds } : {},
      before: current,
      ...(change.people && { people }),
      ...(method === UNDO_METHOD ? { undoOf: change.at } : { redoOf: change.at }),
    });

    if (change.fields.includes('name')) {
      await this.restoreNames(wantedPeople, people, expected);
    }

    let failed = 0;
    for (const snapshot of target) {
      const match = owned.find((item) => item.snapshot.id === snapshot.id);
      if (!match) {
        continue;
      }
      const { ownerId, snapshot: now } = match;
      if (withTags && snapshot.tags) {
        const { add, remove } = getTagDifference(now.tags ?? [], snapshot.tags);
        await this.applyTagValues(ownerId, [snapshot.id], add, remove);
      }
      failed += await this.undoFaces(ownerId, faceSteps.get(snapshot.id) ?? []);
      if (change.fields.every((field) => field === 'tags' || field === 'faces')) {
        continue;
      }
      await this.assetRepository.upsertExif({
        exif: updateLockedColumns({ assetId: snapshot.id, ...getUndoExif(snapshot, change.fields) }),
        lockedPropertiesBehavior: 'append',
      });
      await this.jobRepository.queue({ name: JobName.SidecarWrite, data: { id: snapshot.id } });
    }

    if (withFaces) {
      const userIds = [...new Set([change.ownerId, ...owned.map(({ ownerId }) => ownerId)])];
      this.resourceRepository.send({ userIds, changed: [Resource.faces(), Resource.people()] });
    }
    if (failed > 0) {
      throw new BadRequestException(`${failed} faces could not be restored, see the server log`);
    }

    return { restored: current.length + people.length };
  }

  private async restoreNames(target: PersonSnapshot[], current: PersonSnapshot[], expected: RestorePlan['expected']) {
    for (const wanted of target) {
      const now = current.find((person) => person.ownerId === wanted.ownerId && person.personId === wanted.personId);
      if (!now) {
        continue;
      }
      const { name: expectedName, birthDate: expectedBirthDate } = expected(wanted);
      const name = now.name === expectedName && now.name !== wanted.name ? wanted.name : undefined;
      const birthDate =
        now.birthDate === expectedBirthDate && now.birthDate !== wanted.birthDate ? wanted.birthDate : undefined;
      if (name === undefined && birthDate === undefined) {
        continue;
      }
      await this.personRepository.update({ ownerId: now.ownerId, personGroupId: now.personId, name, birthDate });
    }
    const userIds = [...new Set(current.map(({ ownerId }) => ownerId))];
    for (const personId of new Set(current.map((person) => person.personId))) {
      this.resourceRepository.send({ userIds, changed: [Resource.person({ id: personId }), Resource.searchPerson()] });
    }
  }

  private async undoFaces(ownerId: string, steps: FaceUndo[]) {
    let failed = 0;
    for (const step of steps) {
      try {
        if (step.personId && step.action !== 'remove') {
          const exists = await this.personRepository.getByGroupId({ ownerId, personGroupId: step.personId });
          if (!exists) {
            step.personId = null;
          }
        }
        switch (step.action) {
          case 'assign': {
            await this.faceRepository.assign(step.faceId, step.personId);
            break;
          }
          case 'restore': {
            await this.faceRepository.restore(step.faceId, step.personId);
            break;
          }
          case 'remove': {
            await this.faceRepository.remove(step.faceId);
            break;
          }
        }
      } catch (error) {
        this.logger.warn(`Folder permissions: could not undo face ${step.faceId}: ${(error as Error).message}`);
        failed++;
      }
    }
    return failed;
  }

  async getDuplicatePeople(auth: AuthDto) {
    const people = [];
    for await (const person of this.personRepository.getAll()) {
      people.push({ ownerId: person.ownerId, personId: person.personGroupId, name: person.name });
    }
    return findDuplicateNames(people, auth.user.id);
  }

  /** The people who can be looked for in the shared folders. Names given in the accounts of relatives stay out */
  async getPeopleNames(auth: AuthDto) {
    const ownerIds = [auth.user.id, ...(await this.getUnitOwnerIds())];
    return groupPeopleByName(await this.faceRepository.getNamedPeople(ownerIds), auth.user.id);
  }

  async getPeopleFolders(body: unknown) {
    const personIds = (body as { personIds?: unknown } | undefined)?.personIds;
    if (!Array.isArray(personIds) || personIds.length === 0 || personIds.some((id) => !isId(id))) {
      throw new BadRequestException('personIds must be a list of ids');
    }
    const { root } = await this.readTable();
    const folders = await this.faceRepository.getFoldersOfPeople(await this.getUnitOwnerIds(), personIds);
    return folders
      .map(({ folder, ...counts }) => ({ path: posix.relative(root, folder), ...counts }))
      .filter(({ path }) => path && !path.startsWith('..') && !isInboxPath(path));
  }

  private async getUnitOwnerIds() {
    await this.getEditableOwnerIds('');
    if (!this.snapshot?.active) {
      throw new BadRequestException('The permission table could not be read');
    }
    return this.snapshot.units.keys().toArray();
  }

  async getEditableFolders(auth: AuthDto) {
    const folders: { ownerId: string; path: string }[] = [];
    for (const ownerId of await this.getEditableOwnerIds(auth.user.id)) {
      const path = this.snapshot?.units.get(ownerId);
      if (path && !isInboxPath(path)) {
        folders.push({ ownerId, path });
      }
    }
    return folders.toSorted((a, b) => a.path.localeCompare(b.path));
  }

  async getUserIdsWithAccess(): Promise<Set<string>> {
    await this.getEditableOwnerIds('');
    const { visible, units } = this.snapshot!;
    const isSharedFolder = (ownerId: string) => {
      const path = units.get(ownerId);
      return !!path && !isInboxPath(path);
    };
    return new Set(
      [...visible].filter(([, ownerIds]) => [...ownerIds].some((ownerId) => isSharedFolder(ownerId))).map(([id]) => id),
    );
  }

  async getContributionFolders(auth: AuthDto) {
    const folders: { ownerId: string; path: string; albums: string[] }[] = [];
    for (const { ownerId, path } of await this.getEditableFolders(auth)) {
      folders.push({ ownerId, path, albums: await this.getContributionAlbums(ownerId, path) });
    }
    return { inbox: this.canUseInbox(auth) ? getInboxPath(auth.user) : null, folders };
  }

  async contribute(
    auth: AuthDto,
    ownerId: string,
    file: { path: string; originalname: string },
    destination: ContributionTarget = {},
  ) {
    try {
      const { library, folder, relative } = await this.getContributionTarget(auth, ownerId, destination);
      const wanted = toFileName(Buffer.from(file.originalname, 'latin1').toString('utf8'));
      if (!mimeTypes.isAsset(wanted)) {
        throw new BadRequestException(`${wanted} is not a photo or video`);
      }
      if (isRawFile(wanted)) {
        throw new BadRequestException(`${wanted} is a RAW file. Add the finished photo instead, for example in JPG`);
      }
      await mkdir(folder, { recursive: true });
      const fileName = getFreeFileName(wanted, new Set(await readdir(folder)));
      const target = posix.join(folder, fileName);
      await this.moveFile(file.path, target);
      await chmod(target, 0o664).catch(() => {});
      if (library) {
        await this.jobRepository.queue({
          name: JobName.LibrarySyncFiles,
          data: { libraryId: library.id, paths: [target] },
        });
      } else {
        const created = await this.createInbox(relative);
        if (created) {
          await this.jobRepository.queue({
            name: JobName.LibrarySyncFiles,
            data: { libraryId: created.id, paths: [target] },
          });
        }
      }
      return { file: fileName };
    } finally {
      await unlink(file.path).catch(() => {});
    }
  }

  async finishContribution(auth: AuthDto, body: unknown) {
    const { ownerId = '', files, album, newFolder, inbox } = (body ?? {}) as Record<string, unknown>;
    if (
      typeof ownerId !== 'string' ||
      !Array.isArray(files) ||
      files.length === 0 ||
      files.length > 1000 ||
      (album !== undefined && typeof album !== 'string') ||
      (newFolder !== undefined && typeof newFolder !== 'string')
    ) {
      throw new BadRequestException('Expected an owner and a list of files');
    }
    const target = await this.getContributionTarget(auth, ownerId, { album, newFolder, inbox: inbox === true });
    const { folder, relative } = target;
    if (!target.ownerId) {
      throw new BadRequestException('The contributions folder is not ready yet');
    }
    const present = new Set(await readdir(folder).catch(() => []));
    const names = files.filter((name): name is string => typeof name === 'string' && isSafeFileName(name));
    const missing = names.filter((name) => !present.has(name));
    if (missing.length > 0 || names.length !== files.length) {
      throw new BadRequestException('Some files were not found in the contribution folder');
    }
    const contribution: ContributionBody = { folder: relative, files: names };
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: target.ownerId,
      method: CONTRIBUTE_METHOD,
      path: '',
      body: contribution,
      before: [],
    });
    return { files: names.length };
  }

  private async getContributionAlbums(ownerId: string, unitPath: string) {
    const albums = await this.albumRepository.getAll(ownerId, { isOwned: true });
    return albums
      .map(({ albumName }) => albumName)
      .filter((name) => isSameOrBelow(name, unitPath))
      .toSorted((a, b) => a.localeCompare(b));
  }

  private async createInbox(relative: string) {
    this.logger.log(`Folder permissions: preparing the contributions folder ${relative}`);
    this.snapshot = null;
    await this.apply();
    this.snapshot = null;
    const account = await this.userRepository.getByEmail(getUnitEmail({ path: relative }));
    return account ? this.getLibrary(account.id) : undefined;
  }

  private findUnitOwner(path: string) {
    for (const [ownerId, unitPath] of this.snapshot?.units ?? []) {
      if (unitPath === path) {
        return ownerId;
      }
    }
  }

  private async getContributionTarget(
    auth: AuthDto,
    ownerId: string,
    { album, newFolder, inbox }: ContributionTarget,
  ): Promise<{ ownerId?: string; library?: { id: string }; relative: string; folder: string }> {
    if (inbox) {
      await this.getEditableOwnerIds(auth.user.id);
      if (!this.canUseInbox(auth)) {
        throw new ForbiddenException('You cannot add photos');
      }
      const table = await this.loadTable();
      const relative = getInboxPath(auth.user);
      const inboxOwnerId = this.findUnitOwner(relative);
      const library = inboxOwnerId ? await this.getLibrary(inboxOwnerId) : undefined;
      return { ownerId: inboxOwnerId, library, relative, folder: posix.join(table.root, relative) };
    }
    const editable = await this.getEditableOwnerIds(auth.user.id);
    const unitPath = this.snapshot?.units.get(ownerId);
    if (!editable.has(ownerId) || !unitPath) {
      throw new ForbiddenException('You cannot add photos to this folder');
    }
    const library = await this.getLibrary(ownerId);
    const table = await this.loadTable();
    if (!library) {
      throw new BadRequestException('This folder has no library yet');
    }
    const albums = album && album !== unitPath ? await this.getContributionAlbums(ownerId, unitPath) : [];
    if (album && album !== unitPath && !albums.includes(album)) {
      throw new BadRequestException('This album does not belong to the folder');
    }
    let relative = album || unitPath;
    if (newFolder !== undefined) {
      const name = cleanFolderName(newFolder);
      if (!name) {
        throw new BadRequestException('The new folder needs a name');
      }
      relative = posix.join(album || unitPath, name);
      if (findUnit(table, relative)?.path !== unitPath) {
        throw new BadRequestException('That folder has its own permissions');
      }
    }
    return { ownerId, library, relative, folder: posix.join(table.root, relative) };
  }

  private async getLibrary(ownerId: string) {
    const libraries = await this.libraryRepository.getAll();
    return libraries.find((item) => item.ownerId === ownerId);
  }

  async moveFile(source: string, target: string) {
    await mkdir(dirname(target), { recursive: true });
    try {
      await rename(source, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
        throw error;
      }
      await copyFile(source, target);
      await unlink(source);
    }
  }

  private async moveContribution(from: string, to: string, names: string[]) {
    const moved: string[] = [];
    for (const name of names) {
      for (const file of [name, `${name}.xmp`]) {
        const source = posix.join(from, file);
        try {
          await this.moveFile(source, posix.join(to, file));
          if (file === name) {
            moved.push(name);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            this.logger.warn(`Folder permissions: could not move ${source}: ${(error as Error).message}`);
          }
        }
      }
    }
    if (moved.length === 0) {
      throw new BadRequestException('The contributed files are no longer where they were left');
    }
    return moved;
  }

  private async undoContribution(auth: AuthDto, change: ChangeSummary) {
    const { folder: relative, files } = change.body as ContributionBody;
    const table = await this.loadTable();
    const library = await this.getLibrary(change.ownerId);
    const folder = posix.join(table.root, relative);
    const trash = posix.join(this.trashFolder, change.at.replaceAll(/[^\dA-Za-z]/g, ''));
    const moved = await this.moveContribution(folder, trash, files);
    await rmdir(folder).catch(() => {});
    if (library) {
      for (const name of moved) {
        const asset = await this.assetRepository.getByLibraryIdAndOriginalPath(library.id, posix.join(folder, name));
        if (asset) {
          await this.jobRepository.queue({ name: JobName.AssetDelete, data: { id: asset.id, deleteOnDisk: false } });
        }
      }
    }
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: change.ownerId,
      method: UNDO_METHOD,
      path: '',
      body: { trash, files: moved },
      before: [],
      undoOf: change.at,
    });
    return { restored: moved.length };
  }

  private async redoContribution(auth: AuthDto, change: ChangeSummary, undo: ChangeSummary) {
    const { folder: relative } = change.body as ContributionBody;
    const { trash, files } = undo.body as { trash: string; files: string[] };
    const table = await this.loadTable();
    const library = await this.getLibrary(change.ownerId);
    const folder = posix.join(table.root, relative);
    const moved = await this.moveContribution(trash, folder, files);
    if (library) {
      await this.jobRepository.queue({
        name: JobName.LibrarySyncFiles,
        data: { libraryId: library.id, paths: moved.map((name) => posix.join(folder, name)) },
      });
    }
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: change.ownerId,
      method: REDO_METHOD,
      path: '',
      body: { files: moved },
      before: [],
      redoOf: change.at,
    });
    return { restored: moved.length };
  }

  async getMoveFolders() {
    const table = await this.readTable();
    return { folders: await this.listFolders(table, 8) };
  }

  async moveAssets(auth: AuthDto, body: unknown, batch?: string) {
    const { assetIds, folder, newFolder } = (body ?? {}) as Record<string, unknown>;
    if (
      !Array.isArray(assetIds) ||
      assetIds.length === 0 ||
      assetIds.length > 1000 ||
      assetIds.some((id) => typeof id !== 'string') ||
      typeof folder !== 'string' ||
      (newFolder !== undefined && typeof newFolder !== 'string')
    ) {
      throw new BadRequestException('Expected photos and a folder');
    }
    let relative = posix.normalize(folder).replaceAll(/^\/+|\/+$/g, '');
    if (newFolder !== undefined) {
      const name = cleanFolderName(newFolder);
      if (!name) {
        throw new BadRequestException('The new folder needs a name');
      }
      relative = posix.join(relative, name);
    }
    if (!relative || relative === '.' || relative.startsWith('..')) {
      throw new BadRequestException('Choose a folder inside the archive');
    }
    const table = await this.loadTable();
    const ownAssets = await this.movableAssetRepository.getPhoneAssets(auth.user.id, assetIds as string[]);
    const phoneAssets = ownAssets.filter(({ originalPath }) => !isRawFile(originalPath));
    const phoneIds = new Set(ownAssets.map(({ id }) => id));
    const { moves, alreadyThere } = await this.performMoves(
      table,
      (assetIds as string[]).filter((id) => !phoneIds.has(id)).map((id) => ({ id, folder: relative })),
    );
    const copies = await this.copyPhoneAssets(auth, table, relative, phoneAssets);
    const movedIds = moves.filter(({ id }) => assetIds.includes(id)).map(({ id }) => id);
    const moved = movedIds.length + copies.length;
    if (moves.length > 0) {
      const move: MoveBody = { folder: relative, moves, ...(batch && { batch }) };
      await this.appendChange({
        at: new Date().toISOString(),
        userId: auth.user.id,
        email: auth.user.email,
        ownerId: moves[0].ownerId,
        method: MOVE_METHOD,
        path: '',
        body: move,
        before: [],
      });
    }
    return {
      moved,
      movedIds,
      alreadyThere: alreadyThere.filter((id) => assetIds.includes(id)).length,
      skipped: assetIds.length - moved,
    };
  }

  private async copyPhoneAssets(auth: AuthDto, table: PermissionTable, relative: string, assets: PhoneAsset[]) {
    if (assets.length === 0) {
      return [];
    }
    const library = this.resolveLibrary(table, relative, await this.libraryRepository.getAll());
    const folder = posix.join(table.root, relative);
    await mkdir(folder, { recursive: true });
    const taken = new Set(await readdir(folder));
    const motions = await this.movableAssetRepository.getMotionParts(
      auth.user.id,
      assets.map(({ livePhotoVideoId }) => livePhotoVideoId).filter((id): id is string => id !== null),
    );
    const metadata = await this.getPhoneMetadata(assets.map(({ id }) => id));
    const copies: PhoneCopy[] = [];
    for (const asset of assets) {
      const files = planPhoneFiles(
        asset,
        motions.find(({ id }) => id === asset.livePhotoVideoId),
        taken,
      );
      const written = await this.copyPhoneFiles(
        files.map(({ source, name }) => ({ source, target: posix.join(folder, name) })),
      );
      if (written.length === 0) {
        continue;
      }
      await this.writePhoneMetadata(written[0], metadata.get(asset.id));
      copies.push({
        id: asset.id,
        files: written.map((path) => posix.relative(table.root, path)),
      });
    }
    if (copies.length === 0) {
      return copies;
    }
    const copy: PhoneCopyBody = { folder: relative, copies };
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: library.ownerId,
      method: PHONE_COPY_METHOD,
      path: '',
      body: copy,
      before: [],
    });
    await this.replacePhoneOriginals(auth, table.root, library, copies);
    return copies;
  }

  private async copyPhoneFiles(files: { source: string; target: string }[]) {
    const written: string[] = [];
    try {
      for (const { source, target } of files) {
        const { atime, mtime } = await stat(source);
        await copyFile(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
        written.push(target);
        await utimes(target, atime, mtime);
      }
      return written;
    } catch (error) {
      this.logger.error(`Folder permissions: could not copy ${files[0].source}: ${(error as Error).message}`);
      for (const path of written) {
        await unlink(path).catch(() => {});
      }
      return [];
    }
  }

  private async getPhoneMetadata(ids: string[]) {
    const [rows, tags, faces] = await Promise.all([
      this.metadataFileRepository.getAssetsByIds(ids),
      this.metadataFileRepository.getTags(ids),
      this.metadataFileRepository.getFaces(ids),
    ]);
    const assets = new Map<string, FileMetadataAsset>();
    for (const row of rows) {
      const own = faces.filter(({ assetId }) => assetId === row.id);
      const values = tags.filter(({ assetId }) => assetId === row.id).map(({ value }) => value);
      const personTags = getPersonTags(
        values,
        own.map(({ name }) => name),
      );
      assets.set(row.id, { ...row, tags: values.filter((value) => !personTags.includes(value)), faces: own });
    }
    return assets;
  }

  private async writePhoneMetadata(path: string, asset?: FileMetadataAsset) {
    const target = getMetadataTarget(path);
    if (!asset || !target || !isEmbedded(target)) {
      return;
    }
    try {
      const values = getFieldValues(asset, { manageDate: asset.sidecarPath !== null });
      const { hashes, foreign } = getFileBaseline(
        (await this.metadataRepository.readTags(path)) as Record<string, unknown>,
        values,
      );
      const plan = planFileMetadata(values, target, hashes, foreign);
      if (plan.fields.length > 0) {
        await this.exifFileRepository.write(path, plan.tags);
      }
    } catch (error) {
      this.logger.warn(`Folder permissions: could not write the data of ${path}: ${(error as Error).message}`);
    }
  }

  private async replacePhoneOriginals(
    auth: AuthDto,
    root: string,
    library: { id: string; ownerId: string },
    copies: PhoneCopy[],
  ) {
    await this.jobRepository.queue({
      name: JobName.LibrarySyncFiles,
      data: {
        libraryId: library.id,
        paths: copies.flatMap(({ files }) => files.map((file) => posix.join(root, file))),
      },
    });
    const ids = copies.map(({ id }) => id);
    await this.assetRepository.updateAll(ids, { deletedAt: new Date(), status: AssetStatus.Trashed });
    await this.eventRepository.emit('AssetTrashAll', { assetIds: ids, userId: auth.user.id });
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.assets(), Resource.albums()] });
  }

  private async copyPhoneFaces(root: string, { libraryId, paths }: JobOf<JobName.LibrarySyncFiles>) {
    const originals = findPhoneOriginals(await this.readChanges(), root, paths);
    if (originals.size === 0) {
      return;
    }
    const sources = await this.assetRepository.getByIds(originals.values().toArray());
    for (const [path, id] of originals) {
      const source = sources.find((asset) => asset.id === id);
      const copy = await this.assetRepository.getByLibraryIdAndOriginalPath(libraryId, path);
      if (!source || !copy) {
        continue;
      }
      const faces = await this.movableAssetRepository.copyFaces(source.id, copy.id);
      await this.ensureFacePeople(source.ownerId, copy.ownerId, faces);
    }
  }

  private async undoPhoneCopy(auth: AuthDto, change: ChangeSummary) {
    const { copies } = change.body as PhoneCopyBody;
    const kept = new Set(await this.movableAssetRepository.getKept(copies.map(({ id }) => id)));
    if (kept.size === 0) {
      throw new BadRequestException(
        'The photos from the phone are no longer in the trash, so the copies in the folder are the only ones left',
      );
    }
    const { root } = await this.readTable();
    const library = await this.getLibrary(change.ownerId);
    const trash = posix.join(this.trashFolder, change.at.replaceAll(/[^\dA-Za-z]/g, ''));
    const removed: PhoneCopy[] = [];
    for (const copy of copies) {
      if (!kept.has(copy.id)) {
        continue;
      }
      const files: string[] = [];
      for (const file of copy.files) {
        const path = posix.join(root, file);
        const asset = library ? await this.assetRepository.getByLibraryIdAndOriginalPath(library.id, path) : undefined;
        try {
          await this.moveFile(path, posix.join(trash, file));
          files.push(file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            this.logger.warn(`Folder permissions: could not remove ${path}: ${(error as Error).message}`);
          }
          continue;
        }
        if (asset) {
          await this.jobRepository.queue({ name: JobName.AssetDelete, data: { id: asset.id, deleteOnDisk: false } });
        }
      }
      if (files.length > 0) {
        removed.push({ ...copy, files });
      }
    }
    await this.trashRepository.restoreAll([...kept]);
    this.resourceRepository.send({ userIds: [auth.user.id], changed: [Resource.assets(), Resource.albums()] });
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: change.ownerId,
      method: UNDO_METHOD,
      path: '',
      body: { trash, copies: removed },
      before: [],
      undoOf: change.at,
    });
    return { restored: kept.size };
  }

  private async redoPhoneCopy(auth: AuthDto, change: ChangeSummary, undo: ChangeSummary) {
    const { trash, copies } = undo.body as { trash: string; copies: PhoneCopy[] };
    const { root } = await this.readTable();
    const library = await this.getLibrary(change.ownerId);
    if (!library) {
      throw new BadRequestException('This folder has no library yet');
    }
    const restored: PhoneCopy[] = [];
    for (const copy of copies) {
      const files: string[] = [];
      for (const file of copy.files) {
        const path = posix.join(root, file);
        if (await this.storageRepository.checkFileExists(path)) {
          this.logger.warn(`Folder permissions: ${path} already exists, the copy stays in the trash`);
          continue;
        }
        try {
          await this.moveFile(posix.join(trash, file), path);
          files.push(file);
        } catch (error) {
          this.logger.warn(`Folder permissions: could not restore ${path}: ${(error as Error).message}`);
        }
      }
      if (files.length > 0) {
        restored.push({ ...copy, files });
      }
    }
    if (restored.length === 0) {
      throw new BadRequestException('The copies could not be put back in the folder');
    }
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: change.ownerId,
      method: REDO_METHOD,
      path: '',
      body: { copies: restored },
      before: [],
      redoOf: change.at,
    });
    await this.replacePhoneOriginals(auth, root, library, restored);
    return { restored: restored.length };
  }

  async moveFolder(auth: AuthDto, body: unknown) {
    const { source, folder, name } = (body ?? {}) as Record<string, unknown>;
    if (typeof source !== 'string' || typeof folder !== 'string' || (name !== undefined && typeof name !== 'string')) {
      throw new BadRequestException('Expected a folder and where to move it');
    }
    const from = toRelativeFolder(source);
    const parent = toRelativeFolder(folder);
    const folderName = name?.trim() ? cleanWrittenName(name) : posix.basename(from);
    if (!from || !parent || !folderName) {
      throw new BadRequestException('Choose a folder inside the archive');
    }
    const to = posix.join(parent, folderName);
    if (isSameOrBelow(to, from)) {
      throw new BadRequestException('A folder cannot be moved inside itself');
    }
    const configured = await this.readTable();
    const ownUnit = configured.units.find((unit) => isSameOrBelow(unit.path, from));
    if (ownUnit) {
      throw new BadRequestException(
        `${ownUnit.path} has its own permissions. Move it on the NAS and update the folder permissions table`,
      );
    }
    const table = await this.loadTable();
    const absoluteFrom = posix.join(table.root, from);
    const absoluteTo = posix.join(table.root, to);
    const found = await stat(absoluteFrom).catch(() => null);
    if (!found?.isDirectory()) {
      throw new BadRequestException(`${from} is not a folder of the archive`);
    }
    if (await this.storageRepository.checkFileExists(absoluteTo)) {
      throw new BadRequestException(`${to} already exists`);
    }
    this.resolveLibrary(table, to, await this.libraryRepository.getAll());

    const albums = await this.renameFolderAlbums(table, from, to);
    const assetIds = await this.movableAssetRepository.getIdsUnder(absoluteFrom);
    const assets = await this.movableAssetRepository.getForMove(assetIds);
    const { moves } = await this.performMoves(
      table,
      assets.map(({ id, originalPath }) => ({
        id,
        folder: posix.join(to, posix.relative(absoluteFrom, posix.dirname(originalPath))),
        name: posix.basename(originalPath),
      })),
    );
    const files = await this.moveFolderFiles(absoluteFrom, absoluteTo);
    await this.removeEmptyFolders(absoluteFrom);
    await this.removeEmptyAlbums();

    const move: MoveBody = { folder: to, source: from, moves, files, albums };
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: moves[0]?.ownerId ?? this.resolveLibrary(table, to, await this.libraryRepository.getAll()).ownerId,
      method: MOVE_METHOD,
      path: '',
      body: move,
      before: [],
    });
    return {
      folder: to,
      moved: moves.length,
      files: files.length,
      albumId: albums.find((album) => album.from === from)?.id,
    };
  }

  private async renameFolderAlbums(table: PermissionTable, from: string, to: string) {
    const libraries = await this.libraryRepository.getAll();
    const targetAlbums = await this.movableAssetRepository.getFolderAlbums(to);
    const existing = new Set(targetAlbums.map(({ albumName, ownerId }) => `${ownerId}:${albumName}`));
    const renamed: AlbumRename[] = [];
    for (const album of await this.movableAssetRepository.getFolderAlbums(from)) {
      const name = to + album.albumName.slice(from.length);
      let ownerId: string;
      try {
        ownerId = this.resolveLibrary(table, name, libraries).ownerId;
      } catch {
        continue;
      }
      if (ownerId !== album.ownerId || existing.has(`${ownerId}:${name}`)) {
        continue;
      }
      renamed.push({ id: album.id, from: album.albumName, to: name });
      await this.movableAssetRepository.renameAlbum(album.id, name);
    }
    return renamed;
  }

  private async moveFolderFiles(from: string, to: string) {
    const files: string[] = [];
    const walk = async (relative: string) => {
      const entries = await readdir(posix.join(from, relative), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const path = relative ? posix.join(relative, entry.name) : entry.name;
        if (entry.isDirectory()) {
          await walk(path);
          continue;
        }
        try {
          await this.moveFile(posix.join(from, path), posix.join(to, path));
          files.push(path);
        } catch (error) {
          this.logger.warn(`Folder permissions: could not move ${path}: ${(error as Error).message}`);
        }
      }
    };
    await walk('');
    return files;
  }

  private async removeEmptyFolders(folder: string) {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await this.removeEmptyFolders(posix.join(folder, entry.name));
      }
    }
    await rmdir(folder).catch(() => {});
  }

  private async undoMove(auth: AuthDto, change: ChangeSummary, redo?: ChangeSummary) {
    const { moves, source, folder, files = [], albums = [] } = change.body as MoveBody;
    const { root } = await this.readTable();
    const [back, away] = redo ? [folder, source] : [source, folder];
    if (back) {
      await mkdir(posix.join(root, back), { recursive: true });
    }
    for (const album of albums) {
      await this.movableAssetRepository.renameAlbum(album.id, redo ? album.to : album.from);
    }
    const table = await this.loadTable();
    const { moves: done } = await this.performMoves(
      table,
      moves.map(({ id, from, to }) => {
        const [path, current] = redo ? [to, from] : [from, to];
        return { id, folder: posix.dirname(path), name: posix.basename(path), current: posix.basename(current) };
      }),
    );
    if (back && away) {
      for (const file of files) {
        await this.moveFile(posix.join(root, away, file), posix.join(root, back, file)).catch((error: Error) =>
          this.logger.warn(`Folder permissions: could not move ${file} back: ${error.message}`),
        );
      }
      await this.removeEmptyFolders(posix.join(root, away));
      await this.removeEmptyAlbums();
    }
    if (done.length === 0 && moves.length > 0) {
      throw new BadRequestException('The photos could not be moved back');
    }
    await this.appendChange({
      at: new Date().toISOString(),
      userId: auth.user.id,
      email: auth.user.email,
      ownerId: change.ownerId,
      method: redo ? REDO_METHOD : UNDO_METHOD,
      path: '',
      body: { moves: done },
      before: [],
      ...(redo ? { redoOf: change.at } : { undoOf: change.at }),
    });
    return { restored: done.length };
  }

  private resolveLibrary(
    table: PermissionTable,
    relative: string,
    libraries: { id: string; ownerId: string; importPaths: string[] }[],
  ) {
    const unit = findUnit(table, relative);
    const unitOwnerId = unit ? this.findUnitOwner(unit.path) : undefined;
    const unitLibrary = unitOwnerId ? libraries.find((library) => library.ownerId === unitOwnerId) : undefined;
    if (unitLibrary) {
      return unitLibrary;
    }
    const absolute = posix.join(table.root, relative);
    const unitOwners = new Set(this.snapshot?.units.keys());
    const candidates = libraries
      .filter((library) => !unitOwners.has(library.ownerId))
      .flatMap((library) =>
        library.importPaths
          .filter((importPath) => isSameOrBelow(absolute, posix.normalize(importPath)))
          .map((importPath) => ({ library, length: importPath.length })),
      )
      .toSorted((a, b) => b.length - a.length);
    if (!candidates[0]) {
      throw new BadRequestException(`No library imports ${relative}`);
    }
    return candidates[0].library;
  }

  private async performMoves(table: PermissionTable, items: MoveItem[]) {
    await this.getEditableOwnerIds('');
    const ids = new Set(items.map(({ id }) => id));
    await this.waitForWrites(ids);
    const assets = await this.movableAssetRepository.getForMove([...ids]);
    const videos = assets.flatMap((asset): MoveItem[] =>
      asset.livePhotoVideoId && !ids.has(asset.livePhotoVideoId)
        ? [{ id: asset.livePhotoVideoId, folder: items.find(({ id }) => id === asset.id)!.folder }]
        : [],
    );
    if (videos.length > 0) {
      assets.push(...(await this.movableAssetRepository.getForMove(videos.map(({ id }) => id))));
    }
    const libraries = await this.libraryRepository.getAll();
    const covers = await this.movableAssetRepository.getCoverIds([...(this.snapshot?.units.keys() ?? [])]);
    const owners = new Set<string>();
    const moves: MoveStep[] = [];
    const alreadyThere: string[] = [];
    for (const item of [...items, ...videos]) {
      const asset = assets.find(({ id }) => id === item.id);
      if (!asset?.libraryId || !isSameOrBelow(asset.originalPath, table.root)) {
        this.logger.warn(`Folder permissions: ${item.id} is not a photo of the archive, not moved`);
        continue;
      }
      const library = this.resolveLibrary(table, item.folder, libraries);
      const folder = posix.join(table.root, item.folder);
      if (posix.dirname(asset.originalPath) === folder) {
        alreadyThere.push(asset.id);
        continue;
      }
      await mkdir(folder, { recursive: true });
      const present = posix.basename(asset.originalPath);
      // A photo that got another name after it was moved keeps it
      const name = item.current === undefined || item.current === present ? (item.name ?? present) : present;
      const fileName = getFreeFileName(name, new Set(await readdir(folder)));
      const target = posix.join(folder, fileName);
      try {
        await this.moveOne(asset, target, library, table.root);
      } catch (error) {
        this.logger.error(`Folder permissions: could not move ${asset.originalPath}: ${(error as Error).message}`);
        continue;
      }
      owners.add(asset.ownerId).add(library.ownerId);
      moves.push({
        id: asset.id,
        from: posix.relative(table.root, asset.originalPath),
        to: posix.relative(table.root, target),
        ownerId: library.ownerId,
      });
    }

    if (moves.length === 0) {
      return { moves, alreadyThere };
    }
    for (const ownerId of owners) {
      if (this.snapshot?.units.has(ownerId)) {
        await this.shareUnitPeople(ownerId);
      }
    }
    for (const error of await this.syncAlbums(table, covers)) {
      this.logger.warn(`Folder permissions: ${error}`);
    }
    const userIds = new Set(owners);
    for (const [userId, visible] of this.snapshot?.visible ?? []) {
      if (owners.values().some((ownerId) => visible.has(ownerId))) {
        userIds.add(userId);
      }
    }
    this.resourceRepository.send({
      userIds: [...userIds],
      changed: [Resource.assets(), Resource.albums(), Resource.people(), FOLDER_VIEW_RESOURCE],
    });
    return { moves, alreadyThere };
  }

  /** What Immich is writing about these photos would stay in the folder that they leave */
  private async waitForWrites(ids: Set<string>) {
    const until = Date.now() + this.writeWaitMs;
    while (await this.hasPendingWrites(ids)) {
      if (Date.now() >= until) {
        this.logger.warn('Folder permissions: Immich is still writing about some photos that move now');
        return;
      }
      await wait(100);
    }
  }

  private async hasPendingWrites(ids: Set<string>) {
    // In this order, because writing ends by asking for a new reading
    for (const queue of [QueueName.Sidecar, QueueName.MetadataExtraction]) {
      const jobs = await this.jobRepository.searchJobs(queue, {
        status: [QueueJobStatus.Active, QueueJobStatus.Waiting],
      });
      if (jobs.some(({ data }) => ids.has((data as { id?: string }).id ?? ''))) {
        return true;
      }
    }
    return false;
  }

  private async moveOne(asset: MovableAsset, target: string, library: { id: string; ownerId: string }, root: string) {
    const linked = asset.sidecarPath;
    const isLinked = linked !== null && (await this.storageRepository.checkFileExists(linked));
    const sidecar = isLinked ? linked : `${asset.originalPath}.xmp`;
    const hasSidecar = isLinked || (await this.storageRepository.checkFileExists(sidecar));
    const isShared = hasSidecar && isRawSidecar(sidecar, asset.originalPath);
    const sidecarTarget = `${target}.xmp`;

    await this.moveFile(asset.originalPath, target);
    let isCopied = false;
    try {
      if (isShared) {
        await copyFile(sidecar, sidecarTarget, constants.COPYFILE_EXCL);
        isCopied = true;
      } else if (hasSidecar) {
        await this.moveFile(sidecar, sidecarTarget);
      }
      await this.transferAsset(asset, library, root, {
        originalPath: target,
        sidecarPath: hasSidecar ? sidecarTarget : null,
      });
    } catch (error) {
      await this.moveFile(target, asset.originalPath).catch(() => {});
      if (isCopied) {
        await unlink(sidecarTarget).catch(() => {});
      } else if (hasSidecar && !isShared) {
        await this.moveFile(sidecarTarget, sidecar).catch(() => {});
      }
      throw error;
    }
  }

  private async transferAsset(
    asset: MovableAsset,
    library: { id: string; ownerId: string },
    root: string,
    { originalPath, sidecarPath }: Pick<MovableAsset, 'originalPath' | 'sidecarPath'>,
  ) {
    const ownerChanged = asset.ownerId !== library.ownerId;
    const tags = ownerChanged ? await this.getTagValues(asset.id) : [];
    const faces = ownerChanged ? await this.movableAssetRepository.getFaces(asset.id) : [];
    await this.movableAssetRepository.move(asset, {
      id: asset.id,
      originalPath,
      checksum: this.cryptoRepository.hashSha1(`path:${originalPath}`),
      libraryId: library.id,
      ownerId: library.ownerId,
      sidecarPath,
      leaveAlbum: getAlbumName(root, posix.dirname(asset.originalPath)),
    });
    try {
      await this.ensureFacePeople(asset.ownerId, library.ownerId, faces);
      if (tags.length > 0) {
        await this.applyTagValues(library.ownerId, [asset.id], tags, []);
      }
    } catch (error) {
      this.logger.error(
        `Folder permissions: could not keep people and tags of ${originalPath}: ${(error as Error).message}`,
      );
    }
  }

  async ensureFacePeople(fromOwnerId: string, ownerId: string, faces: { id: string; personGroupId: string }[]) {
    for (const { id: faceAssetId, personGroupId } of faces) {
      const person = await this.personRepository.getByGroupId({ ownerId, personGroupId });
      if (person?.faceAssetId) {
        continue;
      }
      if (person) {
        await this.personRepository.update({ ownerId, personGroupId, faceAssetId });
      } else {
        const known = await this.personRepository.getByGroupId({ ownerId: fromOwnerId, personGroupId });
        await this.personRepository.create({
          ownerId,
          personGroupId,
          faceAssetId,
          name: known?.name ?? '',
          birthDate: known?.birthDate ?? null,
        });
      }
      await this.jobRepository.queue({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
    }
  }

  async getPanel() {
    const table = await this.readTable();
    const allUsers = await this.userRepository.getList();
    const users = allUsers
      .filter((user) => !isUnitEmail(user.email))
      .map((user) => ({ id: user.id, email: user.email, name: user.name, isAdmin: user.isAdmin }));
    return { table, users, folders: await this.listFolders(table) };
  }

  private async listFolders(table: PermissionTable, maxDepth = 3) {
    const folders: string[] = [];
    const walk = async (relative: string, depth: number) => {
      let entries;
      try {
        entries = await readdir(posix.join(table.root, relative), { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('@')) {
          continue;
        }
        const path = relative ? `${relative}/${entry.name}` : entry.name;
        folders.push(path);
        if (depth < maxDepth) {
          await walk(path, depth + 1);
        }
      }
    };
    await walk('', 1);
    return folders.sort((a, b) => a.localeCompare(b));
  }

  getSaveStatus(): SaveStatus {
    return this.saving ?? { running: false };
  }

  async saveTable(input: unknown): Promise<SaveStatus> {
    if (this.saving?.running) {
      throw new ConflictException('The last changes are still being applied. Wait for them to finish');
    }
    let table: PermissionTable;
    try {
      table = parsePermissionTable(dumpYaml(input ?? {}));
    } catch (error) {
      if (error instanceof PermissionTableError) {
        throw new BadRequestException(error.problems.join('\n'));
      }
      throw error;
    }

    const saving: SaveStatus = { running: true };
    this.saving = saving;
    const work = this.writeAndApply(table)
      .catch((error: Error) => ({ applied: false, actions: [], warnings: [], errors: [error.message] }))
      .then((result) => {
        this.saving = { running: false, ...result };
        return this.saving;
      });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<SaveStatus>((resolve) => {
      timer = setTimeout(() => resolve(saving), SAVE_WAIT_MS);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }

  private async writeAndApply(table: PermissionTable) {
    await this.writeTable(table);
    return this.apply();
  }

  async writeTable(table: PermissionTable) {
    await mkdir(FOLDER_PERMISSIONS_BACKUPS, { recursive: true });
    const stamp = new Date().toISOString().replaceAll(':', '-');
    await copyFile(FOLDER_PERMISSIONS_FILE, posix.join(FOLDER_PERMISSIONS_BACKUPS, `permissions-${stamp}.yaml`)).catch(
      () => {},
    );
    await writeFile(FOLDER_PERMISSIONS_FILE, serializePermissionTable(table));
    this.snapshot = null;
  }

  forgetRights() {
    this.snapshot = null;
  }

  async readTable(): Promise<PermissionTable> {
    const buffer = await this.storageRepository.readFile(FOLDER_PERMISSIONS_FILE);
    const text = buffer.toString('utf8');
    return parsePermissionTable(text);
  }

  async loadTable(): Promise<PermissionTable> {
    const table = await this.readTable();
    const entries = await readdir(posix.join(table.root, INBOX_FOLDER), { withFileTypes: true }).catch(() => []);
    const folders = entries.filter((entry) => entry.isDirectory()).map(({ name }) => name);
    if (folders.length === 0) {
      return table;
    }
    return addInboxUnits(table, folders, await this.userRepository.getList());
  }

  async apply(): Promise<ApplyResult> {
    let table: PermissionTable;
    try {
      table = await this.loadTable();
    } catch (error) {
      const errors = error instanceof PermissionTableError ? error.problems : [(error as Error).message];
      for (const problem of errors) {
        this.logger.error(`Permission table: ${problem}`);
      }
      return { applied: false, actions: [], warnings: [], errors };
    }

    const plan = await this.plan(table);
    for (const warning of plan.warnings) {
      this.logger.warn(`Permission table: ${warning}`);
    }

    const errors: string[] = [];
    const createdAccounts = new Map<string, string>();
    const libraryIds: string[] = [];
    for (const action of plan.actions) {
      try {
        const libraryId = await this.execute(action, createdAccounts);
        if (libraryId) {
          libraryIds.push(libraryId);
        }
        this.logger.log(`Folder permissions: ${describeAction(action)}`);
      } catch (error) {
        const message = `${describeAction(action)} failed: ${(error as Error).message}`;
        this.logger.error(`Folder permissions: ${message}`);
        errors.push(message);
      }
    }

    this.snapshot = null;
    const users = await this.userRepository.getList();
    const userIds = users.filter(({ email }) => !isUnitEmail(email)).map(({ id }) => id);
    this.resourceRepository.send({ userIds, changed: [FOLDER_RIGHTS_RESOURCE] });

    const covers = await this.getCovers();
    const adoption = await this.adoptAssets(table);
    errors.push(...adoption.errors);
    for (const id of libraryIds) {
      await this.jobRepository.queue({ name: JobName.LibrarySyncFilesQueueAll, data: { id } });
    }

    await this.returnBorrowedPictures();
    await this.sharePeople(table);
    const revokeErrors = await this.revokeAccess(table);
    await this.dropUnseenPictures();
    await this.sharePictures();
    const albumErrors = await this.syncAlbums(table, covers);
    errors.push(...revokeErrors, ...albumErrors);
    if (adoption.adopted > 0) {
      this.resourceRepository.send({ userIds, changed: [Resource.assets(), Resource.albums(), FOLDER_VIEW_RESOURCE] });
    }

    this.table = table;
    const finalPlan = await this.plan(table);
    this.access = finalPlan.access;
    return { applied: errors.length === 0, actions: plan.actions, warnings: plan.warnings, errors };
  }

  private async plan(table: PermissionTable): Promise<ApplierPlan> {
    const users = await this.userRepository.getList();
    const libraries = await this.libraryRepository.getAll();
    const partners = new Map<string, { sharedById: string; sharedWithId: string; inTimeline: boolean }>();
    for (const user of users) {
      for (const partner of await this.partnerRepository.getAll(user.id)) {
        partners.set(`${partner.sharedById}/${partner.sharedWithId}`, {
          sharedById: partner.sharedById,
          sharedWithId: partner.sharedWithId,
          inTimeline: partner.inTimeline,
        });
      }
    }

    return planApply(table, {
      users: users.map((user) => ({
        id: user.id,
        email: user.email,
        isAdmin: user.isAdmin,
        clusterGroupId: user.clusterGroupId,
      })),
      libraries: libraries.map((library) => ({
        id: library.id,
        ownerId: library.ownerId,
        importPaths: library.importPaths,
        exclusionPatterns: library.exclusionPatterns,
      })),
      partners: partners.values().toArray(),
    });
  }

  private async resolveUnitAccount(email: string, created: Map<string, string>) {
    const known = created.get(email);
    if (known) {
      return known;
    }
    const user = await this.userRepository.getByEmail(email);
    if (!user) {
      throw new Error(`unit account ${email} does not exist`);
    }
    return user.id;
  }

  private async joinClusterGroup(userId: string, clusterGroupId: string) {
    await this.personRepository.reassignCluster({ userId, newClusterId: clusterGroupId });
    await this.userRepository.update(userId, { clusterGroupId });
  }

  private async execute(action: ApplierAction, created: Map<string, string>): Promise<string | undefined> {
    switch (action.type) {
      case 'create-unit-account': {
        const admin = await this.userRepository.getAdmin();
        if (!admin) {
          throw new Error('no administrator');
        }
        const user = await this.createUser({ email: action.email, name: action.name, isAdmin: false });
        await this.joinClusterGroup(user.id, admin.clusterGroupId);
        created.set(action.email, user.id);
        return;
      }

      case 'join-cluster-group': {
        await this.joinClusterGroup(action.userId, action.clusterGroupId);
        return;
      }

      case 'create-library': {
        const ownerId = await this.resolveUnitAccount(action.ownerEmail, created);
        const library = await this.libraryRepository.create({
          ownerId,
          name: action.unitPath,
          importPaths: action.importPaths,
          exclusionPatterns: action.exclusionPatterns,
        });
        await this.eventRepository.emit('LibraryCreate');
        this.resourceRepository.send({
          userIds: await this.userRepository.getAdminIds(),
          changed: [Resource.libraries()],
        });
        return library.id;
      }

      case 'update-library': {
        await this.libraryRepository.update(action.libraryId, {
          importPaths: action.importPaths,
          exclusionPatterns: action.exclusionPatterns,
        });
        await this.eventRepository.emit('LibraryUpdate');
        this.resourceRepository.send({
          userIds: await this.userRepository.getAdminIds(),
          changed: [Resource.libraries()],
        });
        return action.libraryId;
      }

      case 'create-partner': {
        const sharedById = await this.resolveUnitAccount(action.unitEmail, created);
        await this.partnerRepository.create({ sharedById, sharedWithId: action.sharedWithId, inTimeline: true });
        this.resourceRepository.send({
          userIds: [sharedById, action.sharedWithId],
          changed: [Resource.partners(), Resource.mapMarkers()],
        });
        return;
      }

      case 'show-in-timeline': {
        await this.partnerRepository.update(
          { sharedById: action.sharedById, sharedWithId: action.sharedWithId },
          { inTimeline: true },
        );
        this.resourceRepository.send({ userIds: [action.sharedWithId], changed: [Resource.partners()] });
        return;
      }

      case 'remove-partner': {
        await this.partnerRepository.remove({ sharedById: action.sharedById, sharedWithId: action.sharedWithId });
        this.resourceRepository.send({
          userIds: [action.sharedById, action.sharedWithId],
          changed: [Resource.partners(), Resource.mapMarkers()],
        });
        return;
      }
    }
  }

  private async getCovers() {
    const users = await this.userRepository.getList();
    return this.movableAssetRepository.getCoverIds(users.filter(({ email }) => isUnitEmail(email)).map(({ id }) => id));
  }

  /**
  After photos went to the trash or came back, so that no album is shown without photos. Going through all the folders
  takes a while, so it is done once for many photos and nobody waits for it
  */
  scheduleAlbumRefresh() {
    clearTimeout(this.albumSyncTimer);
    this.albumSyncTimer = setTimeout(() => void this.refreshAlbums(), this.albumRefreshDelayMs);
    this.albumSyncTimer.unref();
  }

  private async refreshAlbums() {
    try {
      const errors = await this.syncAlbums(await this.loadTable());
      for (const error of errors) {
        this.logger.warn(`Folder permissions: ${error}`);
      }
    } catch (error) {
      this.logger.warn(`Folder permissions: albums not updated: ${(error as Error).message}`);
    }
  }

  /** Photos change album when the permissions of a folder do, so the covers from before are used again */
  private async syncAlbums(table: PermissionTable, covers = new Set<string>()): Promise<string[]> {
    const errors: string[] = [];
    const plan = await this.plan(table);
    for (const unit of table.units) {
      const ownerId = plan.unitAccounts.get(unit.path);
      if (!ownerId) {
        continue;
      }

      try {
        const viewerIds = plan.access.get(unit.path)?.keys().toArray() ?? [];
        const folders: FolderAssets[] = [];
        for (const directory of await this.viewRepository.getUniqueOriginalPaths(ownerId)) {
          const assets = await this.viewRepository.getAssetsByOriginalPath(ownerId, directory);
          folders.push({ directory, assetIds: assets.map((asset) => asset.id) });
        }

        const assetIdsByName = new Map(
          folders.map((folder) => [getAlbumName(table.root, folder.directory), folder.assetIds]),
        );
        const albums: ExistingAlbum[] = [];
        const owned = await this.albumRepository.getAll(ownerId, { isOwned: true });
        const counts = await this.albumRepository.getMetadataForIds(owned.map(({ id }) => id));
        const shown = new Set(counts.map(({ albumId }) => albumId));
        for (const album of owned) {
          albums.push({
            id: album.id,
            name: album.albumName,
            assetIds: await this.albumRepository.getAssetIds(album.id, assetIdsByName.get(album.albumName) ?? []),
            viewerIds: new Set(
              (album.albumUsers ?? []).filter(({ role }) => role !== AlbumUserRole.Owner).map(({ user }) => user.id),
            ),
            hasPhotos: shown.has(album.id),
          });
        }

        for (const action of planAlbums(table.root, folders, albums, viewerIds, covers)) {
          await this.executeAlbumAction(ownerId, action);
        }
      } catch (error) {
        const message = `albums of ${unit.path} failed: ${(error as Error).message}`;
        this.logger.error(`Folder permissions: ${message}`);
        errors.push(message);
      }
    }

    errors.push(...(await this.removeEmptyAlbums()));
    return errors;
  }

  /** A folder that changes account gets a new album there, and the one it had is left without photos */
  private async removeEmptyAlbums(): Promise<string[]> {
    try {
      const users = await this.userRepository.getList();
      const accountIds = users.filter(({ email }) => isUnitEmail(email)).map(({ id }) => id);
      const albums = await this.movableAssetRepository.deleteEmptyAlbums(accountIds);
      for (const { id, albumName } of albums) {
        this.logger.log(`Folder permissions: delete empty album ${albumName} (${id})`);
      }
      if (albums.length > 0) {
        const userIds = [...new Set(albums.flatMap((album) => album.userIds))];
        this.resourceRepository.send({ userIds, changed: [Resource.albums()] });
      }
      return [];
    } catch (error) {
      const message = `removing empty albums failed: ${(error as Error).message}`;
      this.logger.error(`Folder permissions: ${message}`);
      return [message];
    }
  }

  private async executeAlbumAction(ownerId: string, action: AlbumAction) {
    switch (action.type) {
      case 'create-album': {
        const album = await this.albumRepository.create(
          { albumName: action.name, albumThumbnailAssetId: action.coverId },
          action.assetIds,
          [
            { userId: ownerId, role: AlbumUserRole.Owner },
            ...action.viewerIds.map((userId) => ({ userId, role: AlbumUserRole.Viewer })),
          ],
          ownerId,
        );
        this.resourceRepository.send({ userIds: [ownerId, ...action.viewerIds], changed: [Resource.albums()] });
        this.logger.log(`Folder permissions: create album ${action.name} (${album.id})`);
        return;
      }

      case 'add-album-assets': {
        await this.albumRepository.addAssetIds(action.albumId, action.assetIds);
        if (action.coverId) {
          await this.albumRepository.update(action.albumId, { albumThumbnailAssetId: action.coverId }, ownerId);
        }
        const userIds = await this.albumRepository.getUserIds(action.albumId);
        this.resourceRepository.send({ userIds, changed: [Resource.album({ id: action.albumId })] });
        return;
      }

      case 'add-album-viewer': {
        await this.albumUserRepository.create({
          albumId: action.albumId,
          userId: action.userId,
          role: AlbumUserRole.Viewer,
        });
        this.resourceRepository.send({ userIds: [action.userId, ownerId], changed: [Resource.albums()] });
        return;
      }

      case 'remove-album-viewer': {
        await this.albumUserRepository.delete({ albumId: action.albumId, userId: action.userId });
        this.resourceRepository.send({ userIds: [action.userId, ownerId], changed: [Resource.albums()] });
        return;
      }
    }
  }

  private async sharePeople(table: PermissionTable) {
    const plan = await this.plan(table);
    for (const unit of table.units) {
      const ownerId = plan.unitAccounts.get(unit.path);
      const members = plan.access.get(unit.path);
      if (!ownerId || !members || members.size === 0) {
        continue;
      }
      try {
        await this.shareOwnerPeople(ownerId, members);
        await this.queueMissingPersonThumbnails(ownerId);
      } catch (error) {
        this.logger.error(`Folder permissions: sharing people of ${unit.path} failed: ${(error as Error).message}`);
      }
    }
  }

  private async adoptAssets(table: PermissionTable): Promise<{ adopted: number; errors: string[] }> {
    const errors: string[] = [];
    let total = 0;
    const plan = await this.plan(table);
    const users = await this.userRepository.getList();
    const accountIds = users.filter(({ email }) => isUnitEmail(email)).map(({ id }) => id);
    const libraries = await this.libraryRepository.getAll();
    for (const unit of table.units) {
      const ownerId = plan.unitAccounts.get(unit.path);
      const library = libraries.find((item) => item.ownerId === ownerId);
      if (!ownerId || !library) {
        continue;
      }
      const assets = await this.movableAssetRepository.getForAdoption(
        ownerId,
        accountIds.filter((id) => id !== ownerId),
        posix.join(table.root, unit.path),
        getChildUnits(table, unit).map(({ path }) => posix.join(table.root, path)),
      );
      let adopted = 0;
      for (const asset of assets) {
        try {
          await this.transferAsset(asset, library, table.root, {
            originalPath: asset.originalPath,
            sidecarPath: asset.sidecarPath,
          });
          adopted++;
        } catch (error) {
          const message = `${asset.originalPath} could not change to ${unit.path}: ${(error as Error).message}`;
          this.logger.error(`Folder permissions: ${message}`);
          errors.push(message);
        }
      }
      total += adopted;
      if (adopted > 0) {
        this.logger.log(`Folder permissions: ${adopted} photos now belong to ${unit.path}`);
      }
    }
    return { adopted: total, errors };
  }

  private async revokeAccess(table: PermissionTable): Promise<string[]> {
    const errors: string[] = [];
    const users = await this.userRepository.getList();
    if (users.every(({ email, isAdmin }) => !isAdmin || isUnitEmail(email))) {
      return errors;
    }

    const plan = await this.plan(table);
    const members = new Map<string, Set<string>>();
    for (const [unitPath, ownerId] of plan.unitAccounts) {
      members.set(ownerId, new Set(plan.access.get(unitPath)?.keys()));
    }

    const accounts = users.filter(({ email }) => isUnitEmail(email));
    for (const { id: ownerId, name } of accounts) {
      try {
        await this.revokePeople(ownerId, members.get(ownerId) ?? new Set());
        if (!members.has(ownerId)) {
          await this.revokeAlbums(ownerId);
        }
      } catch (error) {
        const message = `removing access to ${name} failed: ${(error as Error).message}`;
        this.logger.error(`Folder permissions: ${message}`);
        errors.push(message);
      }
    }
    return errors;
  }

  private async returnBorrowedPictures() {
    try {
      const borrowed = await this.faceRepository.getBorrowedPictures(UNIT_EMAIL_DOMAIN);
      for (const { ownerId, personGroupId, thumbnailPath, ownFaceId } of borrowed) {
        if (ownFaceId) {
          await this.personRepository.update({ ownerId, personGroupId, faceAssetId: ownFaceId });
          await this.jobRepository.queue({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
          continue;
        }
        await this.personRepository.update({ ownerId, personGroupId, faceAssetId: null, thumbnailPath: '' });
        if (thumbnailPath) {
          await this.storageRepository.unlink(thumbnailPath).catch(() => {});
        }
      }
      if (borrowed.length > 0) {
        this.logger.log(`Folder permissions: ${borrowed.length} face pictures of folders came from other folders`);
      }
    } catch (error) {
      this.logger.error(`Folder permissions: checking pictures of folders failed: ${(error as Error).message}`);
    }
  }

  private async dropUnseenPictures() {
    try {
      const shared = getSharedFaceIds(await this.readPictureChoices());
      const paths = await this.faceRepository.dropUnseenPictures(UNIT_EMAIL_DOMAIN, shared);
      for (const path of paths) {
        await this.storageRepository.unlink(path).catch(() => {});
      }
      if (paths.length > 0) {
        this.logger.log(`Folder permissions: ${paths.length} face pictures came from folders their viewer cannot see`);
      }
    } catch (error) {
      this.logger.error(`Folder permissions: checking face pictures failed: ${(error as Error).message}`);
    }
  }

  private async revokePeople(ownerId: string, members: Set<string>) {
    const shares = await this.personUserRepository.searchPeopleUsers(ownerId, { direction: SharingDirection.SharedBy });
    const revoked = shares.filter(({ sharedWithId }) => !members.has(sharedWithId));
    if (revoked.length === 0) {
      return;
    }
    await this.personUserRepository.deleteAll(ownerId, revoked);
    this.resourceRepository.send({
      userIds: [...new Set(revoked.map(({ sharedWithId }) => sharedWithId))],
      changed: [Resource.people()],
    });
  }

  private async revokeAlbums(ownerId: string) {
    for (const album of await this.albumRepository.getAll(ownerId, { isOwned: true })) {
      for (const { role, user } of album.albumUsers ?? []) {
        if (role !== AlbumUserRole.Owner) {
          await this.executeAlbumAction(ownerId, { type: 'remove-album-viewer', albumId: album.id, userId: user.id });
        }
      }
    }
  }

  private async queueMissingPersonThumbnails(ownerId: string) {
    const jobs: JobItem[] = [];
    for await (const person of this.personRepository.getAll({ ownerId, thumbnailPath: '' })) {
      const { personGroupId } = person;
      if (!person.faceAssetId) {
        const face = await this.personRepository.getRandomFace(personGroupId, ownerId);
        if (!face) {
          continue;
        }
        await this.personRepository.update({ ownerId, personGroupId, faceAssetId: face.id });
      }
      jobs.push({ name: JobName.PersonGenerateThumbnail, data: { ownerId, personGroupId } });
    }
    if (jobs.length > 0) {
      await this.jobRepository.queueAll(jobs);
    }
  }
}

export const describeAction = (action: ApplierAction): string => {
  switch (action.type) {
    case 'create-unit-account': {
      return `create account for ${action.unitPath}`;
    }
    case 'join-cluster-group': {
      return `move user ${action.userId} to cluster group ${action.clusterGroupId}`;
    }
    case 'create-library': {
      return `create library for ${action.unitPath}`;
    }
    case 'update-library': {
      return `update library ${action.libraryId}`;
    }
    case 'create-partner': {
      return `share ${action.unitEmail} with user ${action.sharedWithId}`;
    }
    case 'show-in-timeline': {
      return `show ${action.sharedById} in the timeline of ${action.sharedWithId}`;
    }
    case 'remove-partner': {
      return `stop sharing ${action.sharedById} with ${action.sharedWithId}`;
    }
  }
};
