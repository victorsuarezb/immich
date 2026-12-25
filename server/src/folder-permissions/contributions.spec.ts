import { describe, expect, it } from 'vitest';
import {
  addInboxUnits,
  cleanWrittenName,
  getFreeFileName,
  isSafeFileName,
  toFileName,
  toFolderName,
  toRelativeFolder,
} from 'src/folder-permissions/contributions.js';
import { parsePermissionTable } from 'src/folder-permissions/permission-table.js';

describe('contributions', () => {
  it('turns a name into a folder name without accents or forbidden characters', () => {
    expect(toFolderName('María José Suárez Muñoz', 'x@x.com')).toBe('Maria Jose Suarez Munoz');
    expect(toFolderName('  Pepe / "El Tío"  ', 'x@x.com')).toBe('Pepe El Tio');
    expect(toFolderName('', 'tia.carmen@x.com')).toBe('tia.carmen');
    expect(toFolderName('..', '@x.com')).toBe('Familia');
  });

  it('keeps the accents of the names that someone writes for a folder', () => {
    expect(cleanWrittenName(' 1994  Cumplean\u{303}os / Se\u{301}tif. ')).toBe('1994 Cumplea\u{F1}os S\u{E9}tif');
    expect(cleanWrittenName('../')).toBe('');
  });

  it('keeps only the file name that was sent', () => {
    expect(toFileName('C:\\Fotos\\boda.jpg')).toBe('boda.jpg');
    expect(toFileName('../../etc/passwd')).toBe('passwd');
    expect(toFileName('Año nuevo: 1980?.jpg')).toBe('Año nuevo_ 1980_.jpg');
    expect(toFileName('...')).toBe('foto');
  });

  it('finds a free name without overwriting', () => {
    expect(getFreeFileName('a.jpg', new Set(['b.jpg']))).toBe('a.jpg');
    expect(getFreeFileName('a.jpg', new Set(['A.JPG', 'a (2).jpg']))).toBe('a (3).jpg');
  });

  it('accepts only plain file names', () => {
    expect(isSafeFileName('a.jpg')).toBe(true);
    expect(isSafeFileName('../a.jpg')).toBe(false);
    expect(isSafeFileName('..')).toBe(false);
    expect(isSafeFileName('')).toBe(false);
  });

  it('gives each person a private contributions folder once it exists', () => {
    const table = parsePermissionTable('root: /mnt/nas\nunits:\n  Familia: {}\n  Aportaciones/Tia Carmen: {}\n');
    const users = [
      { name: 'José Suárez', email: 'jose@x.com' },
      { name: 'Ana López', email: 'ana1@x.com' },
      { name: 'Ana Lopez', email: 'ana2@x.com' },
      { name: 'Tía Carmen', email: 'carmen@x.com' },
      { name: 'Carpeta: Familia', email: 'familia@folder-permissions.invalid' },
    ];

    const units = addInboxUnits(table, ['Jose Suarez', 'Ana Lopez', 'Tia Carmen', 'Nadie'], users).units;

    expect(units.map(({ path }) => path)).toEqual(['Familia', 'Aportaciones/Tia Carmen', 'Aportaciones/Jose Suarez']);
    expect(units[2]).toEqual({ path: 'Aportaciones/Jose Suarez', groups: {}, people: { 'jose@x.com': 'edit' } });
  });
});

describe('toRelativeFolder', () => {
  it('keeps folders inside the archive', () => {
    expect(toRelativeFolder('/Familia/Cumple/')).toBe('Familia/Cumple');
    expect(toRelativeFolder('Familia/./Cumple')).toBe('Familia/Cumple');
    expect(toRelativeFolder('../etc')).toBe('');
    expect(toRelativeFolder('Familia/../..')).toBe('');
    expect(toRelativeFolder('  ')).toBe('');
  });
});
