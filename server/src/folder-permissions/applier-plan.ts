import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import {
  AccessLevel,
  PermissionTable,
  PermissionUnit,
  findUnit,
  getLibraryLayout,
  getMembers,
} from 'src/folder-permissions/permission-table.js';
import { RAW_EXCLUSION_PATTERN } from 'src/folder-permissions/raw-files.js';

export const UNIT_EMAIL_DOMAIN = 'folder-permissions.invalid';

export const DEFAULT_EXCLUSION_PATTERNS = [
  '**/@eaDir/**',
  '**/._*',
  '**/#recycle/**',
  '**/#snapshot/**',
  '**/.stversions/**',
  '**/.stfolder/**',
  RAW_EXCLUSION_PATTERN,
];

export const getUnitEmail = (unit: Pick<PermissionUnit, 'path'>) =>
  `unit-${createHash('sha256').update(unit.path.toLowerCase()).digest('hex').slice(0, 16)}@${UNIT_EMAIL_DOMAIN}`;

export const getUnitName = (unit: Pick<PermissionUnit, 'path'>) => `Carpeta: ${unit.path}`;

export const isUnitEmail = (email: string) => email.toLowerCase().endsWith(`@${UNIT_EMAIL_DOMAIN}`);

export type ExistingUser = { id: string; email: string; isAdmin: boolean; clusterGroupId: string };
export type ExistingLibrary = { id: string; ownerId: string; importPaths: string[]; exclusionPatterns: string[] };
export type ExistingPartner = { sharedById: string; sharedWithId: string; inTimeline: boolean };

export type ApplierState = {
  users: ExistingUser[];
  libraries: ExistingLibrary[];
  partners: ExistingPartner[];
};

export type ApplierAction =
  | { type: 'create-unit-account'; unitPath: string; email: string; name: string }
  | { type: 'join-cluster-group'; userId: string; clusterGroupId: string }
  | { type: 'create-library'; unitPath: string; ownerEmail: string; importPaths: string[]; exclusionPatterns: string[] }
  | { type: 'update-library'; libraryId: string; importPaths: string[]; exclusionPatterns: string[] }
  | { type: 'create-partner'; unitEmail: string; sharedWithId: string }
  | { type: 'show-in-timeline'; sharedById: string; sharedWithId: string }
  | { type: 'remove-partner'; sharedById: string; sharedWithId: string };

export type ApplierPlan = {
  actions: ApplierAction[];
  warnings: string[];
  access: Map<string, Map<string, AccessLevel>>;
  unitAccounts: Map<string, string>;
};

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index]);

const partnerKey = (sharedById: string, sharedWithId: string) => `${sharedById}/${sharedWithId}`;

export const planApply = (table: PermissionTable, state: ApplierState): ApplierPlan => {
  const actions: ApplierAction[] = [];
  const warnings: string[] = [];
  const access = new Map<string, Map<string, AccessLevel>>();
  const unitAccounts = new Map<string, string>();

  const users = state.users.map((user) => ({ ...user }));
  const usersByEmail = new Map(users.map((user) => [user.email.toLowerCase(), user]));
  const admins = users.filter((user) => user.isAdmin && !isUnitEmail(user.email));
  const clusterGroupId = admins[0]?.clusterGroupId;
  if (!clusterGroupId) {
    warnings.push('No administrator account found: nothing was applied');
    return { actions: [], warnings, access, unitAccounts };
  }

  const wantedPartners = new Set<string>();
  const existingPartners = new Map(
    state.partners.map((partner) => [partnerKey(partner.sharedById, partner.sharedWithId), partner]),
  );
  const missingMembers = new Set<string>();

  for (const unit of table.units) {
    const email = getUnitEmail(unit);
    const account = usersByEmail.get(email);
    if (account) {
      unitAccounts.set(unit.path, account.id);
      if (account.clusterGroupId !== clusterGroupId) {
        actions.push({ type: 'join-cluster-group', userId: account.id, clusterGroupId });
      }
    } else {
      actions.push({ type: 'create-unit-account', unitPath: unit.path, email, name: getUnitName(unit) });
    }

    const layout = getLibraryLayout(table, unit);
    const importPaths = [layout.importPath];
    const exclusionPatterns = [...DEFAULT_EXCLUSION_PATTERNS, ...layout.exclusionPatterns];
    const library = account && state.libraries.find((item) => item.ownerId === account.id);
    if (!library) {
      actions.push({ type: 'create-library', unitPath: unit.path, ownerEmail: email, importPaths, exclusionPatterns });
    } else if (!sameList(library.importPaths, importPaths) || !sameList(library.exclusionPatterns, exclusionPatterns)) {
      actions.push({ type: 'update-library', libraryId: library.id, importPaths, exclusionPatterns });
    }

    const members = getMembers(table, unit);
    for (const admin of admins) {
      members.set(admin.email.toLowerCase(), AccessLevel.Edit);
    }

    const unitAccess = new Map<string, AccessLevel>();
    for (const [memberEmail, level] of members) {
      const member = usersByEmail.get(memberEmail);
      if (!member || isUnitEmail(member.email)) {
        missingMembers.add(memberEmail);
        continue;
      }

      unitAccess.set(member.id, level);

      if (member.clusterGroupId !== clusterGroupId) {
        actions.push({ type: 'join-cluster-group', userId: member.id, clusterGroupId });
        member.clusterGroupId = clusterGroupId;
      }

      if (!account) {
        actions.push({ type: 'create-partner', unitEmail: email, sharedWithId: member.id });
        continue;
      }

      wantedPartners.add(partnerKey(account.id, member.id));
      const partner = existingPartners.get(partnerKey(account.id, member.id));
      if (!partner) {
        actions.push({ type: 'create-partner', unitEmail: email, sharedWithId: member.id });
      } else if (!partner.inTimeline) {
        actions.push({ type: 'show-in-timeline', sharedById: account.id, sharedWithId: member.id });
      }
    }
    access.set(unit.path, unitAccess);
  }

  const wantedUnitEmails = new Set(table.units.map((unit) => getUnitEmail(unit)));
  const existingUnitAccounts = users.filter((user) => isUnitEmail(user.email));
  for (const account of existingUnitAccounts) {
    if (wantedUnitEmails.has(account.email.toLowerCase())) {
      continue;
    }

    warnings.push(`${account.email} belongs to a folder that is no longer in the table: it is no longer shared`);
    const library = state.libraries.find(({ ownerId }) => ownerId === account.id);
    if (!library?.importPaths.some((path) => findUnit(table, posix.relative(table.root, path)))) {
      continue;
    }
    const { id: libraryId, exclusionPatterns } = library;
    actions.push({ type: 'update-library', libraryId, importPaths: [], exclusionPatterns });
  }
  const unitAccountIds = new Set(existingUnitAccounts.map((user) => user.id));
  for (const partner of state.partners) {
    if (
      unitAccountIds.has(partner.sharedById) &&
      !wantedPartners.has(partnerKey(partner.sharedById, partner.sharedWithId))
    ) {
      actions.push({ type: 'remove-partner', sharedById: partner.sharedById, sharedWithId: partner.sharedWithId });
    }
  }

  for (const email of [...missingMembers].sort()) {
    warnings.push(`${email} has no Immich account yet: create it first`);
  }

  return { actions, warnings, access, unitAccounts };
};
