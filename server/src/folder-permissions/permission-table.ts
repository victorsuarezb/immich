import { dump as dumpYaml, load as loadYaml } from 'js-yaml';
import { posix } from 'node:path';
import { z } from 'zod';

export enum AccessLevel {
  None = 'none',
  View = 'view',
  Edit = 'edit',
}

const levelRank: Record<AccessLevel, number> = {
  [AccessLevel.None]: 0,
  [AccessLevel.View]: 1,
  [AccessLevel.Edit]: 2,
};

const levelAliases: Record<string, AccessLevel> = {
  none: AccessLevel.None,
  nada: AccessLevel.None,
  view: AccessLevel.View,
  ver: AccessLevel.View,
  edit: AccessLevel.Edit,
  editar: AccessLevel.Edit,
};

const LevelSchema = z.string().transform((value, context) => {
  const level = levelAliases[value.trim().toLowerCase()];
  if (!level) {
    context.addIssue({ code: 'custom', message: `Unknown access level "${value}" (use none, view or edit)` });
    return z.NEVER;
  }
  return level;
});

const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Invalid email address' }));

const UnitSchema = z
  .object({
    groups: z.record(z.string(), LevelSchema).default({}),
    people: z.record(EmailSchema, LevelSchema).default({}),
  })
  .strict();

const TableSchema = z
  .object({
    version: z.literal(1).default(1),
    root: z.string().default('/'),
    private: z.array(z.string()).default([]),
    units: z.record(
      z.string(),
      UnitSchema.nullable().transform((unit) => unit ?? { groups: {}, people: {} }),
    ),
    groups: z.record(z.string(), z.array(EmailSchema)).default({}),
  })
  .strict();

export type PermissionUnit = {
  path: string;
  groups: Record<string, AccessLevel>;
  people: Record<string, AccessLevel>;
  isPrivate?: boolean;
};

export type PermissionTable = {
  root: string;
  privatePaths: string[];
  units: PermissionUnit[];
  groups: Record<string, string[]>;
};

export class PermissionTableError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid permission table:\n- ${problems.join('\n- ')}`);
  }
}

export const normalizeUnitPath = (value: string): string | null => {
  const trimmed = value
    .trim()
    .replaceAll('\\', '/')
    .replaceAll(/^\/+|\/+$/g, '');
  if (trimmed === '') {
    return null;
  }
  const segments = trimmed.split('/');
  if (segments.some((segment) => ['', '.', '..'].includes(segment))) {
    return null;
  }
  return segments.join('/');
};

export const isSameOrBelow = (child: string, parent: string) =>
  child.toLowerCase() === parent.toLowerCase() || child.toLowerCase().startsWith(`${parent.toLowerCase()}/`);

export const parsePermissionTable = (text: string): PermissionTable => {
  let raw: unknown;
  try {
    raw = loadYaml(text);
  } catch (error) {
    throw new PermissionTableError([`The file is not valid YAML: ${(error as Error).message}`]);
  }

  const result = TableSchema.safeParse(raw ?? {});
  if (!result.success) {
    throw new PermissionTableError(
      result.error.issues.map((issue) =>
        issue.code === 'invalid_key'
          ? `${issue.path.slice(0, -1).join(' > ')}: "${String(issue.path.at(-1))}" is not a valid email address`
          : `${issue.path.join(' > ') || 'file'}: ${issue.message}`,
      ),
    );
  }

  const problems: string[] = [];
  const { root, groups } = result.data;

  if (!posix.isAbsolute(root)) {
    problems.push(`root: "${root}" must be an absolute path`);
  }

  const privatePaths: string[] = [];
  for (const value of result.data.private) {
    const normalized = normalizeUnitPath(value);
    if (normalized) {
      privatePaths.push(normalized);
    } else {
      problems.push(`private: "${value}" is not a valid folder path`);
    }
  }

  const units: PermissionUnit[] = [];
  const seen = new Map<string, string>();
  for (const [key, unit] of Object.entries(result.data.units)) {
    const path = normalizeUnitPath(key);
    if (!path) {
      problems.push(`units: "${key}" is not a valid folder path`);
      continue;
    }

    const duplicate = seen.get(path.toLowerCase());
    if (duplicate) {
      problems.push(`units: "${key}" is listed twice (also as "${duplicate}")`);
      continue;
    }
    seen.set(path.toLowerCase(), key);

    const privatePath = privatePaths.find((value) => isSameOrBelow(path, value));
    if (privatePath) {
      problems.push(`units: "${key}" is inside the private folder "${privatePath}"`);
    }

    for (const group of Object.keys(unit.groups)) {
      if (!groups[group]) {
        problems.push(`units > ${key}: group "${group}" is not defined under groups`);
      }
    }

    units.push({ path, groups: unit.groups, people: unit.people });
  }

  if (problems.length > 0) {
    throw new PermissionTableError(problems);
  }

  return { root: posix.normalize(root), privatePaths, units, groups };
};

export const findUnit = (table: PermissionTable, relativePath: string): PermissionUnit | null => {
  const path = normalizeUnitPath(relativePath);
  if (!path || table.privatePaths.some((privatePath) => isSameOrBelow(path, privatePath))) {
    return null;
  }

  let best: PermissionUnit | null = null;
  for (const unit of table.units) {
    if (isSameOrBelow(path, unit.path) && (!best || unit.path.length > best.path.length)) {
      best = unit;
    }
  }
  return best;
};

export const addPrivateUnits = (table: PermissionTable): PermissionTable => {
  const units = [...table.units];
  for (const path of table.privatePaths.toSorted((a, b) => a.length - b.length)) {
    if (units.every((unit) => !(unit.isPrivate && isSameOrBelow(path, unit.path)))) {
      units.push({ path, groups: {}, people: {}, isPrivate: true });
    }
  }
  return { ...table, privatePaths: [], units };
};

export const getAccessLevel = (table: PermissionTable, unit: PermissionUnit, email: string): AccessLevel => {
  const normalizedEmail = email.trim().toLowerCase();

  const exception = unit.people[normalizedEmail];
  if (exception) {
    return exception;
  }

  let level = AccessLevel.None;
  for (const [group, groupLevel] of Object.entries(unit.groups)) {
    if (table.groups[group]?.includes(normalizedEmail) && levelRank[groupLevel] > levelRank[level]) {
      level = groupLevel;
    }
  }
  return level;
};

export const getChildUnits = (table: PermissionTable, unit: PermissionUnit): PermissionUnit[] => {
  const below = table.units.filter((other) => other !== unit && isSameOrBelow(other.path, unit.path));
  return below.filter((candidate) =>
    below.every((other) => other === candidate || !isSameOrBelow(candidate.path, other.path)),
  );
};

const escapeGlob = (value: string) => value.replaceAll(/[\\*?[\]{}]/g, (character) => `\\${character}`);

export const getLibraryLayout = (table: PermissionTable, unit: PermissionUnit) => {
  const absolute = (path: string) => posix.join(table.root, path);
  const excluded = [
    ...getChildUnits(table, unit).map((child) => child.path),
    ...table.privatePaths.filter((privatePath) => isSameOrBelow(privatePath, unit.path)),
  ];
  return {
    importPath: absolute(unit.path),
    exclusionPatterns: excluded.map((path) => `${escapeGlob(absolute(path))}/**`),
  };
};

export const getMembers = (table: PermissionTable, unit: PermissionUnit) => {
  const emails = new Set<string>(Object.keys(unit.people));
  for (const group of Object.keys(unit.groups)) {
    for (const email of table.groups[group] ?? []) {
      emails.add(email);
    }
  }

  const members = new Map<string, AccessLevel>();
  for (const email of emails) {
    const level = getAccessLevel(table, unit, email);
    if (level !== AccessLevel.None) {
      members.set(email, level);
    }
  }
  return members;
};

export const serializePermissionTable = (table: PermissionTable): string => {
  const units: Record<string, { groups?: Record<string, AccessLevel>; people?: Record<string, AccessLevel> }> = {};
  for (const unit of table.units) {
    const entry: { groups?: Record<string, AccessLevel>; people?: Record<string, AccessLevel> } = {};
    if (Object.keys(unit.groups).length > 0) {
      entry.groups = unit.groups;
    }
    if (Object.keys(unit.people).length > 0) {
      entry.people = unit.people;
    }
    units[unit.path] = entry;
  }

  return dumpYaml(
    { root: table.root, private: table.privatePaths, units, groups: table.groups },
    { lineWidth: -1, noRefs: true, sortKeys: false },
  );
};
