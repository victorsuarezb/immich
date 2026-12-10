import { describe, expect, it } from 'vitest';
import {
  getChangedFields,
  getTagDifference,
  getUndoExif,
  parseChangeLog,
  parseTagValues,
  summarizeChanges,
  type ChangeEntry,
} from 'src/folder-permissions/change-log.js';

const snapshot = (id: string) => ({
  id,
  dateTimeOriginal: '2014-12-07T14:18:07+00:00',
  timeZone: 'Europe/Madrid',
  latitude: 39.47,
  longitude: -0.38,
  description: 'old',
  rating: null,
});

const entry = (at: string, body: Record<string, unknown>, ids: string[], undoOf?: string): ChangeEntry => ({
  at,
  userId: 'padre',
  email: 'padre@x.com',
  ownerId: 'unit',
  method: undoOf ? 'UNDO' : 'PATCH',
  path: '/api/assets',
  body,
  before: ids.map((id) => snapshot(id)),
  undoOf,
});

describe('change log', () => {
  it('skips broken lines', () => {
    const text = `${JSON.stringify(entry('1', { description: 'x' }, ['a']))}\nnot json\n\n{"at":1}\n`;
    expect(parseChangeLog(text).map(({ at }) => at)).toEqual(['1']);
  });

  it('knows which fields a change touched', () => {
    expect(getChangedFields({ ids: ['a'], dateTimeRelative: 60, timeZone: 'Europe/Madrid' })).toEqual([
      'dateTimeOriginal',
    ]);
    expect(getChangedFields({ latitude: 1, longitude: 2, rating: 3 })).toEqual(['location', 'rating']);
    expect(getChangedFields({ description: null })).toEqual(['description']);
  });

  it('marks undone and overwritten changes', () => {
    const summary = summarizeChanges([
      entry('1', { description: 'x' }, ['a']),
      entry('2', { rating: 4 }, ['a']),
      entry('3', { description: 'y' }, ['a', 'b']),
      entry('4', { latitude: 1, longitude: 2 }, ['c']),
      entry('5', {}, ['c'], '4'),
    ]);

    expect(summary[0].supersededBy).toEqual(['3']);
    expect(summary[1].supersededBy).toEqual([]);
    expect(summary[3].undone).toBe(true);
    expect(summary[4].fields).toEqual([]);
  });

  it('restores only the fields that changed', () => {
    expect(getUndoExif(snapshot('a'), ['description', 'location'])).toEqual({
      description: 'old',
      latitude: 39.47,
      longitude: -0.38,
    });
    expect(getUndoExif({ ...snapshot('a'), description: null }, ['description', 'dateTimeOriginal'])).toEqual({
      description: '',
      dateTimeOriginal: '2014-12-07T14:18:07+00:00',
      timeZone: 'Europe/Madrid',
    });
  });

  it('treats tag changes as their own field and works out how to restore tags', () => {
    expect(getChangedFields({ add: ['Navidad'], remove: [] })).toEqual(['tags']);
    expect(getTagDifference(['Playa', 'Verano'], ['Navidad', 'Playa'])).toEqual({
      add: ['Navidad'],
      remove: ['Verano'],
    });
    expect(parseTagValues([' Familia//Padre ', 'Familia//Padre'])).toEqual(['Familia/Padre']);
    expect(() => parseTagValues(['/raiz'])).toThrow('Invalid tag name');
  });
});
