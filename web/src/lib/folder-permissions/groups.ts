import {
  findUnit,
  getEffectiveLevel,
  isSameOrBelow,
  parentOf,
  type LevelSetting,
  type PermissionTable,
  type PermissionUnit,
} from '#lib/folder-permissions/api.ts';

export const isSubgroup = (table: PermissionTable, group: string) => Object.hasOwn(table.parents ?? {}, group);

export const getSubgroups = (table: PermissionTable, group: string) =>
  Object.keys(table.groups)
    .filter((name) => table.parents?.[name] === group)
    .sort((a, b) => a.localeCompare(b));

export const getPossibleParents = (table: PermissionTable, group: string) =>
  getSubgroups(table, group).length > 0
    ? []
    : Object.keys(table.groups)
        .filter((name) => name !== group && !isSubgroup(table, name))
        .sort((a, b) => a.localeCompare(b));

export const setParent = (table: PermissionTable, group: string, parent: string): PermissionTable => {
  const { [group]: _, ...others } = table.parents ?? {};
  const parents = parent ? { ...others, [group]: parent } : others;
  const isNew = table.units.every((unit) => !Object.hasOwn(unit.groups, group));
  return {
    ...table,
    parents,
    units:
      parent && isNew
        ? table.units.map((unit) => ({ ...unit, groups: { ...unit.groups, [group]: 'inherit' as const } }))
        : table.units,
  };
};

const dropDefaults = (table: PermissionTable, email: string) =>
  table.units.map((unit) => {
    const { [email]: setting, ...people } = unit.people;
    const hasExceptionAbove = table.units.some(
      (above) =>
        isSameOrBelow(unit.path, above.path) && Object.hasOwn(above.people, email) && above.people[email] !== 'inherit',
    );
    return setting === 'inherit' && !hasExceptionAbove ? { ...unit, people } : unit;
  });

export const toggleMember = (table: PermissionTable, group: string, email: string): PermissionTable => {
  const isMember = table.groups[group].includes(email);
  const without = (name: string) => table.groups[name].filter((member) => member !== email);
  const groups = { ...table.groups, [group]: isMember ? without(group) : [...table.groups[group], email] };
  const parent = table.parents?.[group];
  if (parent && !isMember) {
    groups[parent] = without(parent);
  }
  const isFirstGroup = Object.values(table.groups).every((members) => !members.includes(email));
  return { ...table, groups, units: isFirstGroup ? dropDefaults(table, email) : table.units };
};

export const deleteGroup = (table: PermissionTable, group: string): PermissionTable => {
  const { [group]: _, ...groups } = table.groups;
  return {
    ...table,
    groups,
    parents: Object.fromEntries(
      Object.entries(table.parents ?? {}).filter(([name, parent]) => name !== group && parent !== group),
    ),
    units: table.units.map((unit) => ({
      ...unit,
      groups: Object.fromEntries(Object.entries(unit.groups).filter(([name]) => name !== group)),
    })),
  };
};

/** Gives a folder its own permissions without changing what anybody sees */
export const createUnit = (table: PermissionTable, path: string, emails: string[]): PermissionUnit => {
  const names = Object.keys(table.groups).sort((a, b) => a.localeCompare(b));
  const above = findUnit(table, parentOf(path));
  if (!above) {
    const subgroups = names.filter((group) => isSubgroup(table, group));
    return { path, groups: Object.fromEntries(subgroups.map((group) => [group, 'inherit'])), people: {} };
  }
  const ungrouped = emails.filter((email) => names.every((group) => !table.groups[group].includes(email)));
  return {
    path,
    groups: Object.fromEntries(names.map((group) => [group, 'inherit'])),
    people: Object.fromEntries([...Object.keys(above.people), ...ungrouped].map((email) => [email, 'inherit'])),
  };
};

const moveToGroup = (unit: PermissionUnit, group: string, members: string[], setting: LevelSetting) => ({
  ...unit,
  groups: { ...unit.groups, [group]: setting },
  people: Object.fromEntries(Object.entries(unit.people).filter(([email]) => !members.includes(email))),
});

export const gatherIntoGroup = (table: PermissionTable, group: string) => {
  const members = table.groups[group];
  const paths: string[] = [];
  let current = table;
  for (const unit of table.units) {
    const setting = members.length > 0 ? unit.people[members[0]] : undefined;
    if (!setting || members.some((email) => unit.people[email] !== setting)) {
      continue;
    }
    const next = {
      ...current,
      units: current.units.map((item) => (item.path === unit.path ? moveToGroup(item, group, members, setting) : item)),
    };
    const isSame = table.units
      .filter(({ path }) => isSameOrBelow(path, unit.path))
      .every(({ path }) =>
        members.every((email) => getEffectiveLevel(next, path, email) === getEffectiveLevel(current, path, email)),
      );
    if (!isSame) {
      continue;
    }
    current = next;
    paths.push(unit.path);
  }
  return { table: current, paths };
};
