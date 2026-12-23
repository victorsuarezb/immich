import { getEffectiveLevel, getInheritedAccess, type PermissionTable } from '#lib/folder-permissions/api.ts';
import {
  deleteGroup,
  gatherIntoGroup,
  getPossibleParents,
  setParent,
  toggleMember,
} from '#lib/folder-permissions/groups.ts';

const family: PermissionTable = {
  root: '/mnt/nas',
  groups: {
    Ballesteros: ['pablo@x.com', 'tio@x.com'],
    Sánchez: ['ana@x.com'],
    Adán: [],
    Suárez: ['pau@x.com', 'irene@x.com'],
  },
  units: [
    { path: 'Familia', groups: { Sánchez: 'edit' }, people: {} },
    { path: 'Familia/Viajes', groups: { Ballesteros: 'view', Sánchez: 'inherit', Suárez: 'inherit' }, people: {} },
    { path: 'Familia/Privada', groups: { Ballesteros: 'view' }, people: {} },
  ],
};
const people = ['pablo@x.com', 'tio@x.com', 'ana@x.com', 'pau@x.com', 'irene@x.com'];
const access = (table: PermissionTable) =>
  table.units.map(({ path }) => people.map((email) => getEffectiveLevel(table, path, email)));

describe('groups inside groups', () => {
  it('changes no access when a group with saved permissions goes inside another', () => {
    const nested = setParent(family, 'Sánchez', 'Ballesteros');
    expect(nested.parents).toEqual({ Sánchez: 'Ballesteros' });
    expect(access(nested)).toEqual(access(family));
    expect(getInheritedAccess(nested, 'Familia/Viajes', 'Sánchez')).toEqual({ level: 'edit', group: 'Sánchez' });
  });

  it('makes a new subgroup follow its group and moves people without changing what they see', () => {
    const nested = toggleMember(setParent(family, 'Adán', 'Ballesteros'), 'Adán', 'pablo@x.com');
    expect(nested.groups.Ballesteros).toEqual(['tio@x.com']);
    expect(nested.groups.Adán).toEqual(['pablo@x.com']);
    expect(access(nested)).toEqual(access(family));
    expect(getInheritedAccess(nested, 'Familia/Viajes', 'Adán')).toEqual({ level: 'view', group: 'Ballesteros' });
  });

  it('allows only one level of groups', () => {
    const nested = setParent(family, 'Adán', 'Ballesteros');
    expect(getPossibleParents(nested, 'Ballesteros')).toEqual([]);
    expect(getPossibleParents(nested, 'Sánchez')).toEqual(['Ballesteros', 'Suárez']);
  });

  it('forgets a deleted group everywhere', () => {
    const nested = setParent(family, 'Sánchez', 'Ballesteros');
    expect(deleteGroup(nested, 'Ballesteros')).toMatchObject({ parents: {} });
    const deleted = deleteGroup(nested, 'Sánchez');
    expect(deleted.parents).toEqual({});
    expect(deleted.units.every((unit) => !Object.hasOwn(unit.groups, 'Sánchez'))).toBe(true);
  });

  it('lets someone without a group follow their first group on every folder', () => {
    const table = structuredClone(family);
    table.units[1].people = { 'nuevo@x.com': 'inherit' };
    const joined = toggleMember(table, 'Ballesteros', 'nuevo@x.com');
    expect(getEffectiveLevel(joined, 'Familia/Viajes', 'nuevo@x.com')).toBe('view');

    table.units[0].people = { 'nuevo@x.com': 'none' };
    const kept = toggleMember(table, 'Ballesteros', 'nuevo@x.com');
    expect(getEffectiveLevel(kept, 'Familia/Viajes', 'nuevo@x.com')).toBe('none');
  });

  it('moves the permissions that everyone in a group shares to the group', () => {
    const table = structuredClone(family);
    table.units[1].people = { 'pau@x.com': 'view', 'irene@x.com': 'view', 'ana@x.com': 'none' };
    table.units[2].people = { 'pau@x.com': 'view', 'irene@x.com': 'edit' };
    const gathered = gatherIntoGroup(table, 'Suárez');
    expect(gathered.paths).toEqual(['Familia/Viajes']);
    expect(gathered.table.units[1]).toMatchObject({ groups: { Suárez: 'view' }, people: { 'ana@x.com': 'none' } });
    expect(gathered.table.units[2]).toEqual(table.units[2]);
    expect(access(gathered.table)).toEqual(access(table));
  });

  it('keeps personal permissions when moving them would change what someone sees', () => {
    const table = structuredClone(family);
    table.groups.Sánchez = ['ana@x.com', 'pau@x.com'];
    table.units[0].people = { 'pau@x.com': 'none', 'irene@x.com': 'none' };
    expect(gatherIntoGroup(table, 'Suárez').paths).toEqual([]);
  });
});
