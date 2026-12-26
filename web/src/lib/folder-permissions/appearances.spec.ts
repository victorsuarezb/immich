import {
  getEffectiveLevel,
  sortFolders,
  type LevelSetting,
  type PermissionTable,
  type PermissionUnit,
} from '#lib/folder-permissions/api.ts';
import { findPersonOf, getPendingFolders, giveAccess } from '#lib/folder-permissions/appearances.ts';

const SARA = 'sara@x.com';
const emails = ['padre@x.com', 'tio@x.com', 'amiga@x.com', SARA];
const family: PermissionTable = {
  root: '/mnt/nas',
  groups: { Familia: ['padre@x.com'], Tios: ['tio@x.com'] },
  parents: { Tios: 'Familia' },
  units: [
    { path: 'Familia', groups: { Familia: 'edit', Tios: 'view' }, people: { 'amiga@x.com': 'view' } },
    { path: 'Personal', groups: {}, people: {} },
  ],
};
const folders = [
  'Familia/2010',
  'Familia/2010/Boda',
  'Familia/2010/Playa',
  'Familia/2011/Enero/Nieve',
  'Familia/2011/Junio',
  'Familia/2012',
  'Personal/Cartas',
];
const levels = (table: PermissionTable) =>
  Object.fromEntries(folders.map((path) => [path, getEffectiveLevel(table, path, SARA)]));
const give = (table: PermissionTable, selected: string[]) =>
  giveAccess(table, { email: SARA, selected, folders, emails });

describe('access to the folders where someone appears', () => {
  it('opens the selected folders only, and keeps closed the ones inside them', () => {
    const table = give(family, ['Familia/2010', 'Familia/2010/Boda']);
    expect(levels(table)).toEqual({
      'Familia/2010': 'edit',
      'Familia/2010/Boda': 'edit',
      'Familia/2010/Playa': 'none',
      'Familia/2011/Enero/Nieve': 'none',
      'Familia/2011/Junio': 'none',
      'Familia/2012': 'none',
      'Personal/Cartas': 'none',
    });
    expect(table.units.map(({ path }) => path)).toEqual(['Familia', 'Personal', 'Familia/2010', 'Familia/2010/Playa']);
    expect(family.units).toHaveLength(2);
  });

  it('closes a folder without photos of its own once, for everything inside', () => {
    const table = giveAccess(family, { email: SARA, selected: ['Familia'], folders: ['Familia', ...folders], emails });
    const paths = table.units.map(({ path }) => path);
    expect(paths).toContain('Familia/2011');
    expect(paths).not.toContain('Familia/2011/Junio');
    expect(Object.values(levels(table)).every((level) => level === 'none')).toBe(true);
  });

  it('adds nothing the second time, and only the new folder later', () => {
    const first = give(family, ['Familia/2012']);
    expect(give(first, ['Familia/2012'])).toEqual(first);
    const second = give(first, ['Familia/2011/Junio']);
    expect(second.units).toHaveLength(first.units.length + 1);
    expect(getEffectiveLevel(second, 'Familia/2012', SARA)).toBe('edit');
  });

  it('never changes the access of anybody else, whatever the table', () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % max;
    };
    const pick = <T>(values: T[]) => values[random(values.length)];
    const settings: LevelSetting[] = ['none', 'view', 'edit', 'inherit'];
    const tree = sortFolders(
      ['A', 'B'].flatMap((top) => [
        top,
        ...['1', '2', '3'].flatMap((year) => [
          `${top}/${year}`,
          ...['x', 'y'].flatMap((leaf) => [`${top}/${year}/${leaf}`, `${top}/${year}/${leaf}/z`]),
        ]),
      ]),
    );

    const others = emails.filter((email) => email !== SARA);
    for (let round = 0; round < 500; round++) {
      const groups: PermissionTable['groups'] = { Uno: [], Dos: [], Sub: [] };
      for (const email of emails) {
        if (random(3) > 0) {
          pick(Object.values(groups)).push(email);
        }
      }
      const units: PermissionUnit[] = tree
        .filter((path) => !path.includes('/') || random(4) === 0)
        .map((path) => ({
          path,
          groups: Object.fromEntries(
            Object.keys(groups)
              .filter(() => random(2) === 0)
              .map((group) => [group, pick(settings)]),
          ),
          people: Object.fromEntries(emails.filter(() => random(4) === 0).map((email) => [email, pick(settings)])),
        }));
      const before: PermissionTable = { root: '/mnt/nas', groups, parents: { Sub: 'Uno' }, units };
      const withPhotos = tree.filter(() => random(3) > 0);
      const selected = withPhotos.filter(() => random(3) === 0);
      const after = giveAccess(before, { email: SARA, selected, folders: withPhotos, emails });

      for (const path of tree) {
        for (const email of others) {
          expect(getEffectiveLevel(after, path, email)).toBe(getEffectiveLevel(before, path, email));
        }
      }
      for (const path of withPhotos) {
        const expected = selected.includes(path) ? 'edit' : getEffectiveLevel(before, path, SARA);
        expect(getEffectiveLevel(after, path, SARA)).toBe(expected);
      }
    }
  });

  it('lists what is missing and tells which folders only administrators see', () => {
    const found = [
      { path: 'Familia/2010', photos: 3, total: 40 },
      { path: 'Familia/2012', photos: 0, total: 5 },
      { path: 'Personal/Cartas', photos: 1, total: 2 },
    ];
    expect(getPendingFolders(family, found, SARA, emails)).toEqual([
      { ...found[0], isPrivate: false },
      { ...found[2], isPrivate: true },
    ]);
    expect(getPendingFolders(give(family, ['Familia/2010']), found, SARA, emails)).toEqual([
      { ...found[2], isPrivate: true },
    ]);
  });

  it('finds who an account is in the photos by name', () => {
    const names = [
      { name: 'Sara', personIds: ['1'] },
      { name: 'SARA Navarro  Montalt', personIds: ['2', '3'] },
    ];
    expect(findPersonOf(names, 'Sara Navarro Montalt')?.personIds).toEqual(['2', '3']);
    expect(findPersonOf(names, 'Sara Navarro')).toBeUndefined();
  });
});
