import { getEffectiveLevel, type AccessLevel, type PermissionTable } from '#lib/folder-permissions/api.ts';

export type CopySummary = {
  added: string[];
  removed: string[];
  folders: { path: string; before: AccessLevel; after: AccessLevel }[];
};

export const copyPermissions = (table: PermissionTable, from: string, to: string): PermissionTable => ({
  ...table,
  groups: Object.fromEntries(
    Object.entries(table.groups).map(([group, members]) => {
      const others = members.filter((email) => email !== to);
      return [group, members.includes(from) ? [...others, to] : others];
    }),
  ),
  units: table.units.map((unit) => {
    const { [to]: _, ...people } = unit.people;
    return { ...unit, people: Object.hasOwn(people, from) ? { ...people, [to]: people[from] } : people };
  }),
});

export const summarizeCopy = (table: PermissionTable, from: string, to: string): CopySummary => {
  const copied = copyPermissions(table, from, to);
  const groups = Object.entries(table.groups);
  return {
    added: groups.filter(([, members]) => members.includes(from) && !members.includes(to)).map(([group]) => group),
    removed: groups.filter(([, members]) => !members.includes(from) && members.includes(to)).map(([group]) => group),
    folders: table.units
      .map(({ path }) => ({
        path,
        before: getEffectiveLevel(table, path, to),
        after: getEffectiveLevel(copied, path, to),
      }))
      .filter(({ before, after }) => before !== after),
  };
};
