import { describe, expect, it } from 'vitest';
import { getFreeFileName, isSafeFileName, toFileName, toFolderName } from 'src/folder-permissions/contributions.js';

describe('contributions', () => {
  it('turns a name into a folder name without accents or forbidden characters', () => {
    expect(toFolderName('María José Suárez Muñoz', 'x@x.com')).toBe('Maria Jose Suarez Munoz');
    expect(toFolderName('  Pepe / "El Tío"  ', 'x@x.com')).toBe('Pepe El Tio');
    expect(toFolderName('', 'tia.carmen@x.com')).toBe('tia.carmen');
    expect(toFolderName('..', '@x.com')).toBe('Familia');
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
});
