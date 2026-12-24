import { describe, expect, it } from 'vitest';
import {
  PERSON_METHOD,
  getChangedFields,
  getFaceScope,
  getFaceUndo,
  getNamePropagation,
  getPersonChanges,
  getTagDifference,
  getUndoExif,
  parseChangeLog,
  parseTagValues,
  summarizeChanges,
  type ChangeEntry,
} from 'src/folder-permissions/change-log.js';
import { DELETE_METHOD } from 'src/folder-permissions/deletion.js';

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

const person = (ownerId: string, name: string, birthDate: string | null = null) => ({
  ownerId,
  personId: 'p',
  name,
  birthDate,
});

const named = (at: string, personId: string): ChangeEntry => ({
  at,
  userId: 'u',
  email: 'e',
  ownerId: 'u',
  method: PERSON_METHOD,
  path: `/api/people/${personId}`,
  body: { name: at },
  before: [],
  people: [{ ownerId: 'u', personId, name: '', birthDate: null }],
});

const scope = (method: string, path: string, body: Record<string, unknown>) => getFaceScope({ method, path, body });

const fieldsOf = (body: Record<string, unknown>) => getChangedFields({ method: 'PUT', path: '/api/assets', body });

describe('change log', () => {
  it('skips broken lines', () => {
    const text = `${JSON.stringify(entry('1', { description: 'x' }, ['a']))}\nnot json\n\n{"at":1}\n`;
    expect(parseChangeLog(text).map(({ at }) => at)).toEqual(['1']);
  });

  it('knows which fields a change touched', () => {
    expect(fieldsOf({ ids: ['a'], dateTimeRelative: 60, timeZone: 'Europe/Madrid' })).toEqual(['dateTimeOriginal']);
    expect(fieldsOf({ latitude: 1, longitude: 2, rating: 3 })).toEqual(['location', 'rating']);
    expect(fieldsOf({ description: null })).toEqual(['description']);
  });

  it('knows a rotation, which is undone without what the photos had before', () => {
    const rotation = { ...entry('1', { angle: 90, assetIds: ['a'] }, []), method: 'ROTATE', path: '' };
    expect(summarizeChanges([rotation, { ...rotation, at: '2' }])[0]).toMatchObject({
      fields: ['rotation'],
      supersededBy: [],
    });
  });

  it('knows a deletion', () => {
    const deletion = { ...entry('1', { assetIds: ['a'], removed: [] }, []), method: DELETE_METHOD, path: '' };
    expect(summarizeChanges([deletion])[0]).toMatchObject({ fields: ['deletion'], supersededBy: [], undone: false });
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

  it('follows undo and redo of the same change', () => {
    const undo = entry('2', {}, ['a'], '1');
    const redo = { ...entry('3', {}, ['a']), redoOf: '1' };

    expect(summarizeChanges([entry('1', { description: 'x' }, ['a']), undo])[0]).toEqual(
      expect.objectContaining({ undone: true, undoneBy: '2' }),
    );
    expect(summarizeChanges([entry('1', { description: 'x' }, ['a']), undo, redo])[0].undone).toBe(false);
    expect(
      summarizeChanges([entry('1', { description: 'x' }, ['a']), undo, redo, entry('4', {}, ['a'], '1')])[0].undoneBy,
    ).toBe('4');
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
    expect(fieldsOf({ add: ['Navidad'], remove: [] })).toEqual(['tags']);
    expect(getTagDifference(['Playa', 'Verano'], ['Navidad', 'Playa'])).toEqual({
      add: ['Navidad'],
      remove: ['Verano'],
    });
    expect(parseTagValues([' Familia//Padre ', 'Familia//Padre'])).toEqual(['Familia/Padre']);
    expect(() => parseTagValues(['/raiz'])).toThrow('Invalid tag name');
  });

  it('recognises face and name changes and how to undo face edits', () => {
    expect(getChangedFields({ method: 'PUT', path: '/api/faces/x', body: { id: 'f' } })).toEqual(['faces']);
    expect(getChangedFields({ method: PERSON_METHOD, path: '/api/people/x', body: { name: 'Ana' } })).toEqual(['name']);
    expect(getChangedFields({ method: 'MERGE', path: '/api/people/merge', body: {} })).toEqual(['merge']);
    expect(
      getFaceUndo(
        [
          { id: 'kept', personId: 'ana' },
          { id: 'moved', personId: 'ana' },
          { id: 'removed', personId: null },
        ],
        [
          { id: 'kept', personId: 'ana' },
          { id: 'moved', personId: 'luis' },
          { id: 'added', personId: 'luis' },
        ],
      ),
    ).toEqual([
      { faceId: 'moved', personId: 'ana', action: 'assign' },
      { faceId: 'removed', personId: null, action: 'restore' },
      { faceId: 'added', personId: 'luis', action: 'remove' },
    ]);
  });

  it('spreads a new name only to records that still use the old one', () => {
    const changes = getNamePropagation(
      [
        person('editor', 'María Suárez Ballesteros', '1950-01-01'),
        person('unit-a', 'María Suárez Ballesteros', '1950-01-01'),
        person('unit-b', 'Maria'),
        person('viewer', ''),
        person('nieto', 'Abuela'),
      ],
      {
        editorId: 'editor',
        previous: person('editor', 'Maria'),
        next: person('editor', 'María Suárez Ballesteros', '1950-01-01'),
      },
    );
    expect(changes.map(({ person, name, birthDate }) => [person.ownerId, name, birthDate])).toEqual([
      ['unit-b', 'María Suárez Ballesteros', '1950-01-01'],
      ['viewer', 'María Suárez Ballesteros', '1950-01-01'],
      ['nieto', undefined, '1950-01-01'],
    ]);
    expect(
      getPersonChanges(
        [person('unit-b', 'Maria'), person('nieto', 'Abuela')],
        [person('unit-b', 'María'), person('nieto', 'Abuela')],
      ),
    ).toEqual([person('unit-b', 'Maria')]);
  });

  it('links name changes of the same person', () => {
    const summary = summarizeChanges([named('1', 'p'), named('2', 'q'), named('3', 'p')]);
    expect(summary[0].supersededBy).toEqual(['3']);
    expect(summary[1].supersededBy).toEqual([]);
    expect(summary[0].personIds).toEqual(['p']);
  });

  it('undoes only the faces a change touched', () => {
    const before = [
      { id: 'f1', personId: 'ana' },
      { id: 'f2', personId: 'luis' },
    ];
    const current = [
      { id: 'f1', personId: 'eva' },
      { id: 'f2', personId: 'eva' },
      { id: 'f3', personId: 'eva' },
      { id: 'f4', personId: 'ana' },
    ];

    expect(getFaceUndo(before, current, scope('PUT', '/api/faces/eva', { id: 'f2' }))).toEqual([
      { faceId: 'f2', personId: 'luis', action: 'assign' },
    ]);
    expect(getFaceUndo(before, current, scope('POST', '/api/faces', { personId: 'eva' }))).toEqual([
      { faceId: 'f3', personId: 'eva', action: 'remove' },
    ]);
    expect(
      getFaceUndo([...before, { id: 'f5', personId: null }], current, scope('DELETE', '/api/faces/f5', {})),
    ).toEqual([{ faceId: 'f5', personId: null, action: 'restore' }]);
  });
});
