import { describe, expect, it } from 'vitest';
import {
  AccessLevel,
  PermissionTableError,
  addPrivateUnits,
  findUnit,
  getAccessLevel,
  getLibraryLayout,
  getMembers,
  parsePermissionTable,
  serializePermissionTable,
} from 'src/folder-permissions/permission-table.js';

const example = `
root: /mnt/nas
private: [Personal]
units:
  Familia:
    groups:
      familia-cercana: ver
  Familia/Rama paterna:
    groups:
      rama-paterna: ver
      familia-cercana: editar
    people:
      Tio@Ejemplo.com: editar
      madre@ejemplo.com: ver
  Familia/Viajes [2019]:
    groups:
      familia-cercana: view
    people:
      andrea@ejemplo.com: view
  Vic_and_Girls:
    groups:
      amigos: edit
groups:
  rama-paterna: [tio@ejemplo.com, prima@ejemplo.com]
  familia-cercana: [padre@ejemplo.com, madre@ejemplo.com]
  amigos: [amiga@ejemplo.com]
`;

const table = parsePermissionTable(example);
const unit = (path: string) => {
  const found = table.units.find((item) => item.path === path);
  if (!found) {
    throw new Error(`missing unit ${path}`);
  }
  return found;
};

const expectProblem = (text: string, problem: string) => {
  try {
    parsePermissionTable(text);
  } catch (error) {
    expect(error).toBeInstanceOf(PermissionTableError);
    expect((error as PermissionTableError).problems.join('\n')).toContain(problem);
    return;
  }
  throw new Error('expected the table to be rejected');
};

describe('parsePermissionTable', () => {
  it('reads units, groups and Spanish level names', () => {
    expect(table.root).toBe('/mnt/nas');
    expect(table.privatePaths).toEqual(['Personal']);
    expect(table.units.map((item) => item.path)).toEqual([
      'Familia',
      'Familia/Rama paterna',
      'Familia/Viajes [2019]',
      'Vic_and_Girls',
    ]);
    expect(unit('Familia/Rama paterna').groups).toEqual({
      'rama-paterna': AccessLevel.View,
      'familia-cercana': AccessLevel.Edit,
    });
  });

  it('lowercases emails', () => {
    expect(unit('Familia/Rama paterna').people['tio@ejemplo.com']).toBe(AccessLevel.Edit);
  });

  it('accepts a unit with no permissions', () => {
    const parsed = parsePermissionTable('units:\n  Familia:\n');
    expect(parsed.units[0]).toEqual({ path: 'Familia', groups: {}, people: {} });
  });

  it('rejects invalid YAML', () => {
    expectProblem('units: [', 'not valid YAML');
  });

  it('rejects unknown levels', () => {
    expectProblem('units:\n  Familia:\n    people:\n      a@b.com: admin\n', 'Unknown access level "admin"');
  });

  it('rejects invalid emails', () => {
    expectProblem(
      'units:\n  Familia:\n    people:\n      not-an-email: view\n',
      '"not-an-email" is not a valid email address',
    );
  });

  it('rejects undefined groups', () => {
    expectProblem('units:\n  Familia:\n    groups:\n      nadie: view\n', 'group "nadie" is not defined');
  });

  it('rejects unknown keys', () => {
    expectProblem('units:\n  Familia:\n    owners: {}\n', 'owners');
  });

  it('rejects parent folder segments', () => {
    expectProblem('units:\n  Familia/../Personal:\n', 'is not a valid folder path');
  });

  it('rejects the same unit twice with different spelling', () => {
    expectProblem('units:\n  Familia:\n  /familia/:\n', 'is listed twice');
  });

  it('rejects units inside a private folder', () => {
    expectProblem('private: [Personal]\nunits:\n  Personal/Fotos:\n', 'is inside the private folder "Personal"');
  });

  it('rejects a unit that is a private folder', () => {
    expectProblem('private: [Familia/Diario]\nunits:\n  familia/diario:\n', 'is inside the private folder');
  });

  it('rejects a relative root', () => {
    expectProblem('root: nas\nunits:\n  Familia:\n', 'must be an absolute path');
  });
});

describe('findUnit', () => {
  it('uses the deepest unit above a file', () => {
    expect(findUnit(table, 'Familia/Rama paterna/1975/boda.jpg')?.path).toBe('Familia/Rama paterna');
  });

  it('inherits the parent unit for subfolders without their own entry', () => {
    expect(findUnit(table, 'Familia/Navidad 1980/a.jpg')?.path).toBe('Familia');
  });

  it('does not confuse folders that share a prefix', () => {
    expect(findUnit(table, 'Familia/Rama paterna 2/a.jpg')?.path).toBe('Familia');
  });

  it('never returns a unit for private folders', () => {
    expect(findUnit(table, 'Personal/a.jpg')).toBeNull();
  });

  it('returns null outside every unit', () => {
    expect(findUnit(table, 'Otra carpeta/a.jpg')).toBeNull();
  });
});

describe('getAccessLevel', () => {
  it('gives the highest level of all groups', () => {
    expect(getAccessLevel(table, unit('Familia/Rama paterna'), 'padre@ejemplo.com')).toBe(AccessLevel.Edit);
  });

  it('lets a personal exception lower the group level', () => {
    expect(getAccessLevel(table, unit('Familia/Rama paterna'), 'madre@ejemplo.com')).toBe(AccessLevel.View);
  });

  it('lets a personal exception raise the group level', () => {
    expect(getAccessLevel(table, unit('Familia/Rama paterna'), 'TIO@ejemplo.com')).toBe(AccessLevel.Edit);
  });

  it('gives view to group members', () => {
    expect(getAccessLevel(table, unit('Familia/Rama paterna'), 'prima@ejemplo.com')).toBe(AccessLevel.View);
  });

  it('gives none to everyone else', () => {
    expect(getAccessLevel(table, unit('Familia/Rama paterna'), 'amiga@ejemplo.com')).toBe(AccessLevel.None);
  });

  it('does not inherit permissions from the parent unit', () => {
    expect(getAccessLevel(table, unit('Familia/Viajes [2019]'), 'andrea@ejemplo.com')).toBe(AccessLevel.View);
    expect(getAccessLevel(table, unit('Familia'), 'andrea@ejemplo.com')).toBe(AccessLevel.None);
  });

  it('allows an explicit none exception', () => {
    const parsed = parsePermissionTable(
      'units:\n  Familia:\n    groups:\n      todos: edit\n    people:\n      b@x.com: none\ngroups:\n  todos: [a@x.com, b@x.com]\n',
    );
    expect(getAccessLevel(parsed, parsed.units[0], 'b@x.com')).toBe(AccessLevel.None);
    expect(getAccessLevel(parsed, parsed.units[0], 'a@x.com')).toBe(AccessLevel.Edit);
  });
});

describe('getMembers', () => {
  it('lists everyone with access and their level', () => {
    expect(Object.fromEntries(getMembers(table, unit('Familia/Rama paterna')))).toEqual({
      'tio@ejemplo.com': AccessLevel.Edit,
      'madre@ejemplo.com': AccessLevel.View,
      'prima@ejemplo.com': AccessLevel.View,
      'padre@ejemplo.com': AccessLevel.Edit,
    });
  });
});

describe('getLibraryLayout', () => {
  it('excludes child units so no photo belongs to two units', () => {
    expect(getLibraryLayout(table, unit('Familia'))).toEqual({
      importPath: '/mnt/nas/Familia',
      exclusionPatterns: ['/mnt/nas/Familia/Rama paterna/**', String.raw`/mnt/nas/Familia/Viajes \[2019\]/**`],
    });
  });

  it('only excludes the nearest child units', () => {
    const parsed = parsePermissionTable('units:\n  A:\n  A/B:\n  A/B/C:\n');
    expect(getLibraryLayout(parsed, parsed.units[0]).exclusionPatterns).toEqual(['/A/B/**']);
    expect(getLibraryLayout(parsed, parsed.units[1]).exclusionPatterns).toEqual(['/A/B/C/**']);
  });

  it('excludes private folders inside a unit', () => {
    const parsed = parsePermissionTable('private: [Familia/Diario]\nunits:\n  Familia:\n');
    expect(getLibraryLayout(parsed, parsed.units[0]).exclusionPatterns).toEqual(['/Familia/Diario/**']);
  });
});

describe('addPrivateUnits', () => {
  it('turns private folders into folders nobody is given access to', () => {
    const parsed = parsePermissionTable('private: [Personal/Diario, Personal, Familia/Cartas]\nunits:\n  Familia:\n');

    const { units, privatePaths } = addPrivateUnits(parsed);

    expect(units).toEqual([
      { path: 'Familia', groups: {}, people: {} },
      { path: 'Personal', groups: {}, people: {}, isPrivate: true },
      { path: 'Familia/Cartas', groups: {}, people: {}, isPrivate: true },
    ]);
    expect(privatePaths).toEqual([]);
    expect(parsed.units).toHaveLength(1);
  });

  it('keeps a private folder out of the library of the folder around it', () => {
    const parsed = addPrivateUnits(parsePermissionTable('private: [Familia/Cartas]\nunits:\n  Familia:\n'));

    expect(getLibraryLayout(parsed, parsed.units[0]).exclusionPatterns).toEqual(['/Familia/Cartas/**']);
    expect(findUnit(parsed, 'Familia/Cartas/1980')?.path).toBe('Familia/Cartas');
  });
});

describe('serializePermissionTable', () => {
  it('writes a table that reads back the same', () => {
    const table = parsePermissionTable(`
root: /mnt/nas
private: [Personal]
units:
  Familia:
    groups:
      cercana: ver
  Familia/Viajes:
    people:
      Andrea@x.com: edit
  Vic_and_Girls:
groups:
  cercana: [padre@x.com, madre@x.com]
`);

    const text = serializePermissionTable(table);

    expect(parsePermissionTable(text)).toEqual(table);
    expect(text).toContain('Familia/Viajes:\n    people:\n      andrea@x.com: edit');
  });
});
