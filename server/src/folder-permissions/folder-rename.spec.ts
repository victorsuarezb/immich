import { describe, expect, it } from 'vitest';
import { ChangeEntry } from 'src/folder-permissions/change-log.js';
import { followRenames, getRenameProblem, isNameTaken, renameUnits } from 'src/folder-permissions/folder-rename.js';

const table = {
  root: '/nas',
  groups: {},
  units: ['Familia', 'Familia/Boda', 'Familia/boda/Baile', 'Familia/Boda 2'].map((path) => ({
    path,
    groups: {},
    people: {},
  })),
};

const entry = (at: string, method: string, body: object): ChangeEntry => ({
  at,
  userId: 'admin',
  email: 'admin@x.com',
  ownerId: 'unit',
  method,
  path: '',
  body: body as ChangeEntry['body'],
  before: [],
});

describe('folder renames', () => {
  it('renames the folder and those inside it in the permission table', () => {
    const { table: renamed, renamed: units } = renameUnits(table, 'Familia/Boda', 'Familia/1995');
    expect(renamed.units.map(({ path }) => path)).toEqual([
      'Familia',
      'Familia/1995',
      'Familia/1995/Baile',
      'Familia/Boda 2',
    ]);
    expect(units).toHaveLength(2);
  });

  it('refuses a name of the table, but not another case of its own', () => {
    expect(getRenameProblem(table, 'Familia/Boda', 'Familia/boda 2')).toBe('rename_folder_exists');
    expect(getRenameProblem(table, 'Familia/Boda', 'Familia/BODA')).toBeNull();
  });

  it('compares names without case and with either form of the accents', () => {
    expect(isNameTaken(['Boda', 'Playa'], 'Boda', 'playa')).toBe(true);
    expect(isNameTaken(['Boda', 'Jose\u{301}'], 'Boda', 'Jos\u{E9}')).toBe(true);
    expect(isNameTaken(['Boda'], 'Boda', 'boda')).toBe(false);
  });

  it('follows the later renames in the paths of files, and in nothing else', () => {
    const moved = entry('1', 'MOVE', { folder: 'A/B', moves: [{ from: 'A/B 2/x.jpg', to: 'A/B/x.jpg' }] });
    const deleted = entry('2', 'DELETE_ASSETS', { removed: [{ path: '/nas/A/B/y.jpg' }] });
    const described = entry('3', 'PUT', { description: 'A/B' });
    const renamed = entry('4', 'RENAME_FOLDER', { folderRename: { root: '/nas', from: 'A/B', to: 'A/C' } });
    const again = entry('5', 'RENAME_FOLDER', { folderRename: { root: '/nas', from: 'A/C', to: 'A/D' } });
    const last = entry('6', 'MOVE', { folder: 'A/B', moves: [] });

    const entries = followRenames([moved, deleted, described, renamed, again, last]);

    expect(entries.map(({ body }) => body)).toEqual([
      { folder: 'A/D', moves: [{ from: 'A/B 2/x.jpg', to: 'A/D/x.jpg' }] },
      { removed: [{ path: '/nas/A/D/y.jpg' }] },
      described.body,
      { folderRename: { root: '/nas', from: 'A/B', to: 'A/D' } },
      again.body,
      last.body,
    ]);
  });
});
