import { describe, expect, it } from 'vitest';
import { ApplierState, getUnitEmail, planApply } from 'src/folder-permissions/applier-plan.js';
import { AccessLevel, parsePermissionTable } from 'src/folder-permissions/permission-table.js';

const table = parsePermissionTable(`
root: /mnt/nas
units:
  Familia:
    groups:
      cercana: view
  Familia/Rama paterna:
    groups:
      cercana: edit
    people:
      madre@x.com: view
groups:
  cercana: [padre@x.com, madre@x.com]
`);

const familia = getUnitEmail({ path: 'Familia' });
const paterna = getUnitEmail({ path: 'Familia/Rama paterna' });

const base = (): ApplierState => ({
  users: [
    { id: 'admin', email: 'victor@x.com', isAdmin: true, clusterGroupId: 'cg-admin' },
    { id: 'padre', email: 'padre@x.com', isAdmin: false, clusterGroupId: 'cg-admin' },
    { id: 'madre', email: 'madre@x.com', isAdmin: false, clusterGroupId: 'cg-madre' },
  ],
  libraries: [],
  partners: [],
});

const applied = (): ApplierState => {
  const state = base();
  state.users[2].clusterGroupId = 'cg-admin';
  state.users.push(
    { id: 'u-familia', email: familia, isAdmin: false, clusterGroupId: 'cg-admin' },
    { id: 'u-paterna', email: paterna, isAdmin: false, clusterGroupId: 'cg-admin' },
  );
  const plan = planApply(table, base());
  for (const action of plan.actions) {
    if (action.type === 'create-library') {
      state.libraries.push({
        id: `lib-${action.unitPath}`,
        ownerId: action.ownerEmail === familia ? 'u-familia' : 'u-paterna',
        importPaths: action.importPaths,
        exclusionPatterns: action.exclusionPatterns,
      });
    } else if (action.type === 'create-partner') {
      state.partners.push({
        sharedById: action.unitEmail === familia ? 'u-familia' : 'u-paterna',
        sharedWithId: action.sharedWithId,
        inTimeline: true,
      });
    }
  }
  return state;
};

describe('planApply', () => {
  it('gives a folder without members only to the administrator, and a folder inside it to who is chosen', () => {
    const personal = parsePermissionTable(
      'root: /mnt/nas\nunits:\n  Personal:\n  Personal/Boda:\n    people:\n      padre@x.com: view\n',
    );

    const plan = planApply(personal, base());

    expect(plan.access.get('Personal/Boda')).toEqual(
      new Map([
        ['admin', AccessLevel.Edit],
        ['padre', AccessLevel.View],
      ]),
    );

    expect(plan.access.get('Personal')).toEqual(new Map([['admin', AccessLevel.Edit]]));
    expect(plan.actions).toContainEqual(
      expect.objectContaining({ type: 'create-library', unitPath: 'Personal', importPaths: ['/mnt/nas/Personal'] }),
    );
    expect(
      plan.actions.filter(
        (action) => action.type === 'create-partner' && action.unitEmail === getUnitEmail({ path: 'Personal' }),
      ),
    ).toEqual([expect.objectContaining({ sharedWithId: 'admin' })]);
  });

  it('empties the library of a folder that now follows the folder above', () => {
    const parent = parsePermissionTable('root: /mnt/nas\nunits:\n  Familia:\n');
    const other = parsePermissionTable('root: /mnt/nas\nunits:\n  Otra:\n');
    const emptied = { type: 'update-library', libraryId: 'lib-Familia/Rama paterna', importPaths: [] };

    expect(planApply(parent, applied()).actions).toContainEqual(expect.objectContaining(emptied));
    expect(planApply(other, applied()).actions).not.toContainEqual(expect.objectContaining(emptied));
  });

  it('creates accounts, libraries and partners on a fresh server', () => {
    const plan = planApply(table, base());
    expect(plan.actions).toContainEqual({
      type: 'create-unit-account',
      unitPath: 'Familia',
      email: familia,
      name: 'Carpeta: Familia',
    });
    expect(plan.actions).toContainEqual(
      expect.objectContaining({
        type: 'create-library',
        unitPath: 'Familia',
        importPaths: ['/mnt/nas/Familia'],
        exclusionPatterns: expect.arrayContaining(['**/@eaDir/**', '/mnt/nas/Familia/Rama paterna/**']),
      }),
    );
    expect(plan.actions).toContainEqual({ type: 'create-partner', unitEmail: paterna, sharedWithId: 'madre' });
    expect(plan.actions).toContainEqual({ type: 'create-partner', unitEmail: familia, sharedWithId: 'admin' });
  });

  it('puts members in the administrator cluster group once', () => {
    const joins = planApply(table, base()).actions.filter((action) => action.type === 'join-cluster-group');
    expect(joins).toEqual([{ type: 'join-cluster-group', userId: 'madre', clusterGroupId: 'cg-admin' }]);
  });

  it('gives administrators edit access everywhere', () => {
    const plan = planApply(table, base());
    expect(plan.access.get('Familia')?.get('admin')).toBe(AccessLevel.Edit);
    expect(plan.access.get('Familia/Rama paterna')?.get('madre')).toBe(AccessLevel.View);
    expect(plan.access.get('Familia/Rama paterna')?.get('padre')).toBe(AccessLevel.Edit);
  });

  it('does nothing when everything is already applied', () => {
    expect(planApply(table, applied()).actions).toEqual([]);
  });

  it('turns on the timeline for an existing partner', () => {
    const state = applied();
    state.partners[0].inTimeline = false;
    expect(planApply(table, state).actions).toEqual([
      {
        type: 'show-in-timeline',
        sharedById: state.partners[0].sharedById,
        sharedWithId: state.partners[0].sharedWithId,
      },
    ]);
  });

  it('removes partners of unit accounts that are no longer allowed', () => {
    const state = applied();
    state.partners.push({ sharedById: 'u-familia', sharedWithId: 'intruso', inTimeline: true });
    expect(planApply(table, state).actions).toEqual([
      { type: 'remove-partner', sharedById: 'u-familia', sharedWithId: 'intruso' },
    ]);
  });

  it('never removes partners between people', () => {
    const state = applied();
    state.partners.push({ sharedById: 'padre', sharedWithId: 'madre', inTimeline: false });
    expect(planApply(table, state).actions).toEqual([]);
  });

  it('updates a library whose folders changed', () => {
    const state = applied();
    const library = state.libraries.find((item) => item.ownerId === 'u-familia')!;
    library.exclusionPatterns = [];
    expect(planApply(table, state).actions).toEqual([
      expect.objectContaining({ type: 'update-library', libraryId: library.id }),
    ]);
  });

  it('warns about members without an account', () => {
    const state = applied();
    state.users = state.users.filter((user) => user.id !== 'padre');
    expect(planApply(table, state).warnings).toEqual(['padre@x.com has no Immich account yet: create it first']);
  });

  it('stops sharing a folder removed from the table and warns', () => {
    const state = applied();
    const smaller = parsePermissionTable(
      'root: /mnt/nas\nunits:\n  Familia:\n    groups:\n      cercana: view\ngroups:\n  cercana: [padre@x.com, madre@x.com]\n',
    );
    const plan = planApply(smaller, state);
    expect(plan.actions.filter((action) => action.type === 'remove-partner').map((action) => action.type)).toHaveLength(
      3,
    );
    expect(plan.warnings).toEqual([
      `${paterna} belongs to a folder that is no longer in the table: it is no longer shared`,
    ]);
  });

  it('applies nothing without an administrator', () => {
    const state = base();
    state.users[0].isAdmin = false;
    expect(planApply(table, state)).toEqual(
      expect.objectContaining({ actions: [], warnings: ['No administrator account found: nothing was applied'] }),
    );
  });
});
