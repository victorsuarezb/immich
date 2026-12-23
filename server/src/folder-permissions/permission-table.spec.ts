import { describe, expect, it } from 'vitest';
import {
  AccessLevel,
  PermissionTableError,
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
    expect(table.units.map((item) => item.path)).toEqual([
      'Familia',
      'Familia/Rama paterna',
      'Familia/Viajes [2019]',
      'Vic_and_Girls',
      'Personal',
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

  it('reads private folders of older tables as folders without members', () => {
    const parsed = parsePermissionTable('private: [Personal]\nunits:\n  Personal/Boda:\n');
    expect(parsed.units).toEqual([
      { path: 'Personal/Boda', groups: {}, people: {} },
      { path: 'Personal', groups: {}, people: {} },
    ]);
  });

  it('rejects a unit that is also a private folder', () => {
    expectProblem('private: [Familia/Diario]\nunits:\n  familia/diario:\n', 'is also listed under units');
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

const parseUnits = (units: string) =>
  parsePermissionTable(
    `units:\n${units}\ngroups:\n  cercana: [padre@x.com, madre@x.com]\n  suarez: [tio@x.com, madre@x.com]\n`,
  );

const levelIn = (parsed: ReturnType<typeof parseUnits>, path: string, email: string) =>
  getAccessLevel(
    parsed,
    parsed.units.find((item) => item.path === path)!,
    email,
  );

describe('inherit', () => {
  it('follows the folder above for one group while another has its own level', () => {
    const parsed = parseUnits(`
  Familia: { groups: { cercana: editar } }
  Familia/Viajes: { groups: { cercana: igual, suarez: ver } }`);
    expect(levelIn(parsed, 'Familia/Viajes', 'padre@x.com')).toBe(AccessLevel.Edit);
    expect(levelIn(parsed, 'Familia/Viajes', 'tio@x.com')).toBe(AccessLevel.View);
    expect(levelIn(parsed, 'Familia', 'tio@x.com')).toBe(AccessLevel.None);
    expect(Object.fromEntries(getMembers(parsed, parsed.units[1]))).toEqual({
      'padre@x.com': AccessLevel.Edit,
      'madre@x.com': AccessLevel.Edit,
      'tio@x.com': AccessLevel.View,
    });
  });

  it('keeps a group that is missing or set to none without access', () => {
    const parsed = parseUnits(`
  Familia: { groups: { cercana: edit, suarez: edit } }
  Familia/Papelera: {}
  Familia/Ordenar: { groups: { cercana: none } }`);
    expect(getMembers(parsed, parsed.units[1]).size).toBe(0);
    expect(getMembers(parsed, parsed.units[2]).size).toBe(0);
  });

  it('goes up through several folders and stops at the first own level', () => {
    const parsed = parseUnits(`
  A: { groups: { cercana: edit } }
  A/B: { groups: { cercana: inherit } }
  A/B/C/D: { groups: { cercana: inherit } }
  A/E: { groups: { cercana: view } }
  A/E/F: { groups: { cercana: inherit } }`);
    expect(levelIn(parsed, 'A/B/C/D', 'padre@x.com')).toBe(AccessLevel.Edit);
    expect(levelIn(parsed, 'A/E/F', 'padre@x.com')).toBe(AccessLevel.View);
  });

  it('applies the personal exceptions of the folder above', () => {
    const parsed = parseUnits(`
  A: { groups: { cercana: edit }, people: { madre@x.com: none, vecina@x.com: view } }
  A/B: { groups: { cercana: inherit } }
  A/B/C: { groups: { cercana: inherit } }
  A/D: { groups: { cercana: edit }, people: { madre@x.com: inherit, vecina@x.com: inherit } }`);
    expect(levelIn(parsed, 'A/B', 'madre@x.com')).toBe(AccessLevel.None);
    expect(levelIn(parsed, 'A/B/C', 'madre@x.com')).toBe(AccessLevel.None);
    expect(levelIn(parsed, 'A/B', 'padre@x.com')).toBe(AccessLevel.Edit);
    expect(levelIn(parsed, 'A/B', 'vecina@x.com')).toBe(AccessLevel.None);
    expect(levelIn(parsed, 'A/D', 'madre@x.com')).toBe(AccessLevel.None);
    expect(levelIn(parsed, 'A/D', 'vecina@x.com')).toBe(AccessLevel.View);
    expect(getMembers(parsed, parsed.units[3]).has('madre@x.com')).toBe(false);
  });

  it('gives nothing when there is no shared folder above', () => {
    const parsed = parseUnits(`
  A/B: { groups: { cercana: inherit }, people: { vecina@x.com: inherit } }`);
    expect(getMembers(parsed, parsed.units[0]).size).toBe(0);
  });

  it('is written back as inherit', () => {
    const parsed = parseUnits(`
  A: { groups: { cercana: edit } }
  A/B: { groups: { cercana: igual } }`);
    expect(parsePermissionTable(serializePermissionTable(parsed))).toEqual(parsed);
    expect(serializePermissionTable(parsed)).toContain('cercana: inherit');
  });
});

const parseTree = (units: string, parents = '{ adan: ballesteros, sanchez: ballesteros }') =>
  parsePermissionTable(
    `units:\n${units}\ngroups:\n  ballesteros: [tio@x.com]\n  adan: [pablo@x.com]\n  sanchez: [ana@x.com]\nparents: ${parents}\n`,
  );

describe('groups inside groups', () => {
  it('keeps the level of the subgroup from the folder above and follows its group otherwise', () => {
    const parsed = parseTree(`
  Familia: { groups: { ballesteros: none, adan: inherit, sanchez: edit } }
  Familia/Privada: { groups: { ballesteros: none, adan: inherit, sanchez: inherit } }
  Familia/Viajes: { groups: { ballesteros: view, adan: inherit, sanchez: inherit } }
  Familia/Viajes/Roma: { groups: { ballesteros: inherit, adan: inherit, sanchez: view } }`);
    expect(levelIn(parsed, 'Familia/Privada', 'ana@x.com')).toBe(AccessLevel.Edit);
    expect(levelIn(parsed, 'Familia/Privada', 'pablo@x.com')).toBe(AccessLevel.None);
    expect(levelIn(parsed, 'Familia/Viajes', 'ana@x.com')).toBe(AccessLevel.Edit);
    expect(levelIn(parsed, 'Familia/Viajes', 'pablo@x.com')).toBe(AccessLevel.View);
    expect(levelIn(parsed, 'Familia/Viajes/Roma', 'pablo@x.com')).toBe(AccessLevel.View);
    expect(levelIn(parsed, 'Familia/Viajes/Roma', 'ana@x.com')).toBe(AccessLevel.View);
    expect(levelIn(parsed, 'Familia/Viajes/Roma', 'tio@x.com')).toBe(AccessLevel.View);
  });

  it('gives the same access after putting a group with saved levels inside another', () => {
    const units = `
  A: { groups: { ballesteros: view, sanchez: edit } }
  A/B: { groups: { ballesteros: view } }
  A/C: { groups: { ballesteros: edit, sanchez: inherit } }
  A/D: { groups: { ballesteros: inherit, sanchez: none } }`;
    const before = parseTree(units, '{}');
    const after = parseTree(units);
    for (const [index, unit] of before.units.entries()) {
      expect(getMembers(after, after.units[index]), unit.path).toEqual(getMembers(before, unit));
    }
  });

  it('applies the personal exceptions of the folder above to subgroups', () => {
    const parsed = parseTree(`
  A: { groups: { ballesteros: edit, adan: inherit }, people: { pablo@x.com: none } }
  A/B: { groups: { ballesteros: edit, adan: inherit } }`);
    expect(levelIn(parsed, 'A/B', 'pablo@x.com')).toBe(AccessLevel.None);
  });

  it('rejects unknown groups and more than one level', () => {
    expect(() => parseTree('  A: {}', '{ adan: nadie }')).toThrow('must be defined under groups');
    expect(() => parseTree('  A: {}', '{ adan: adan }')).toThrow('cannot contain other groups');
    expect(() => parseTree('  A: {}', '{ adan: sanchez, sanchez: ballesteros }')).toThrow(
      'cannot contain other groups',
    );
  });

  it('is written back, and left out when there are no subgroups', () => {
    const parsed = parseTree('  A: { groups: { adan: inherit } }');
    expect(parsePermissionTable(serializePermissionTable(parsed))).toEqual(parsed);
    expect(serializePermissionTable(parseTree('  A: {}', '{}'))).not.toContain('parents');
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
