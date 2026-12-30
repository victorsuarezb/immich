import { describe, expect, it } from 'vitest';
import {
  decideDelegation,
  getCoverAlbum,
  getMergeIds,
  getNameChanges,
  getPictureChanges,
} from 'src/folder-permissions/delegation.js';

const unit = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const asset = '33333333-3333-4333-8333-333333333333';
const face = '44444444-4444-4444-8444-444444444444';
const person = '55555555-5555-4555-8555-555555555555';
const editor = { isSession: true, editableOwnerIds: new Set([unit]) };

const request = (overrides: Partial<Parameters<typeof decideDelegation>[0]> = {}) => ({
  method: 'PATCH',
  path: `/api/assets/${asset}`,
  body: { description: 'Boda de los abuelos' },
  header: unit,
  ...overrides,
});

describe('decideDelegation', () => {
  it('does nothing without the header', () => {
    expect(decideDelegation(request({ header: undefined }), editor)).toEqual({ type: 'none' });
  });

  it('delegates a metadata change to an editable folder', () => {
    expect(decideDelegation(request(), editor)).toEqual({
      type: 'delegate',
      ownerId: unit,
      assetIds: [asset],
      faceIds: [],
      personIds: [],
    });
  });

  it('delegates date, location and rating changes', () => {
    const body = { dateTimeOriginal: '1975-06-01T12:00:00.000Z', latitude: 40.4, longitude: -3.7, rating: 4 };
    expect(decideDelegation(request({ body }), editor).type).toBe('delegate');
  });

  it('delegates bulk changes and reports every photo', () => {
    const body = { ids: [asset, other], dateTimeRelative: 60, timeZone: 'Europe/Madrid' };
    expect(decideDelegation(request({ path: '/api/assets', body }), editor)).toEqual({
      type: 'delegate',
      ownerId: unit,
      assetIds: [asset, other],
      faceIds: [],
      personIds: [],
    });
  });

  it('rejects folders the user cannot edit', () => {
    expect(decideDelegation(request({ header: other }), editor)).toEqual({
      type: 'reject',
      reason: 'You cannot edit this folder',
    });
  });

  it('rejects viewers', () => {
    expect(decideDelegation(request(), { isSession: true, editableOwnerIds: new Set() }).type).toBe('reject');
  });

  it.each(['visibility', 'isFavorite', 'livePhotoVideoId', 'duplicateId'])('rejects changing %s', (field) => {
    expect(decideDelegation(request({ body: { [field]: 'x' } }), editor)).toEqual({
      type: 'reject',
      reason: `These changes are not allowed in shared folders: ${field}`,
    });
  });

  it('ignores fields sent as undefined', () => {
    expect(decideDelegation(request({ body: { description: 'x', isFavorite: undefined } }), editor).type).toBe(
      'delegate',
    );
  });

  it.each([
    ['DELETE', '/api/assets'],
    ['GET', `/api/assets/${asset}`],
    ['PUT', `/api/assets/${asset}/edits`],
    ['POST', '/api/albums'],
    ['PUT', `/api/tags/${asset}`],
    ['DELETE', `/api/tags/${asset}`],
    ['PATCH', '/api/users/me'],
  ])('rejects %s %s', (method, path) => {
    expect(decideDelegation(request({ method, path }), editor)).toEqual({
      type: 'reject',
      reason: 'This action is not available for shared folders',
    });
  });

  it('rejects API keys and shared links', () => {
    expect(decideDelegation(request(), { ...editor, isSession: false }).type).toBe('reject');
  });

  describe('with an API key of the administrator', () => {
    const adminKey = { ...editor, isSession: false, isAdminKey: true };
    const create = { method: 'POST', path: '/api/faces', body: { assetId: asset, personId: person } };

    it('adds and removes faces in an editable folder', () => {
      expect(decideDelegation(request(create), adminKey)).toEqual({
        type: 'delegate',
        ownerId: unit,
        assetIds: [asset],
        faceIds: [],
        personIds: [person],
      });
      const remove = { method: 'DELETE', path: `/api/faces/${face}`, body: { force: false } };
      expect(decideDelegation(request(remove), adminKey).type).toBe('delegate');
    });

    it('rejects everything else', () => {
      expect(decideDelegation(request(), adminKey).type).toBe('reject');
      const rename = { method: 'POST', path: '/api/people', body: { name: 'Ana' } };
      expect(decideDelegation(request(rename), adminKey).type).toBe('reject');
      const reassign = { method: 'PUT', path: `/api/faces/${person}`, body: { id: face } };
      expect(decideDelegation(request(reassign), adminKey).type).toBe('reject');
    });

    it('rejects folders the administrator cannot edit', () => {
      expect(decideDelegation(request({ ...create, header: other }), adminKey).type).toBe('reject');
    });
  });

  it('rejects a malformed header', () => {
    expect(decideDelegation(request({ header: 'admin' }), editor)).toEqual({
      type: 'reject',
      reason: 'Invalid folder owner',
    });
  });

  it('delegates moving a face to another person', () => {
    expect(
      decideDelegation(request({ method: 'PUT', path: `/api/faces/${person}`, body: { id: face } }), editor),
    ).toEqual({
      type: 'delegate',
      ownerId: unit,
      assetIds: [],
      faceIds: [face],
      personIds: [person],
    });
  });

  it('delegates marking a new face and creating a person', () => {
    const body = { assetId: asset, personId: person, imageWidth: 10, imageHeight: 10, x: 1, y: 1, width: 2, height: 2 };
    expect(decideDelegation(request({ method: 'POST', path: '/api/faces', body }), editor)).toMatchObject({
      type: 'delegate',
      assetIds: [asset],
      personIds: [person],
    });
    expect(decideDelegation(request({ method: 'POST', path: '/api/people', body: {} }), editor).type).toBe('delegate');
  });

  it('only lets faces be removed, not erased', () => {
    const path = `/api/faces/${face}`;
    expect(decideDelegation(request({ method: 'DELETE', path, body: { force: false } }), editor)).toMatchObject({
      type: 'delegate',
      faceIds: [face],
    });
    expect(decideDelegation(request({ method: 'DELETE', path, body: { force: true } }), editor).type).toBe('reject');
  });

  it.each([
    ['POST', '/api/faces', { assetId: asset, personId: person, userId: other }],
    ['POST', '/api/people', { isHidden: true }],
    ['PUT', `/api/people/${person}`, { name: 'Ana' }],
    ['POST', '/api/people/merge', { ids: [person] }],
  ])('rejects %s %s with %o', (method, path, body) => {
    expect(decideDelegation(request({ method, path, body }), editor).type).toBe('reject');
  });

  it('notices name changes that apply to everyone', () => {
    expect(getNameChanges({ method: 'PATCH', path: `/api/people/${person}`, body: { name: 'Ana' } })).toEqual([
      { personId: person, personal: false },
    ]);
    expect(
      getNameChanges({ method: 'PUT', path: `/api/people/${person}`, body: { name: 'Ana', userId: other } }),
    ).toEqual([{ personId: person, personal: true }]);
    expect(getNameChanges({ method: 'PATCH', path: `/api/people/${person}`, body: { isHidden: true } })).toEqual([]);
    expect(
      getNameChanges({
        method: 'PUT',
        path: '/api/people',
        body: {
          people: [
            { id: person, birthDate: '1950-01-01' },
            { id: other, isFavorite: true },
          ],
        },
      }),
    ).toEqual([{ personId: person, personal: false }]);
  });

  it('recognises both ways of merging people', () => {
    expect(getMergeIds({ method: 'POST', path: '/api/people/merge', body: { ids: [person, other] } })).toEqual([
      person,
      other,
    ]);
    expect(getMergeIds({ method: 'POST', path: `/api/people/${person}/merge`, body: { ids: [other] } })).toEqual([
      person,
      other,
    ]);
    expect(getMergeIds({ method: 'POST', path: '/api/people', body: {} })).toBeUndefined();
  });
});

describe('getCoverAlbum', () => {
  const path = `/api/albums/${other}`;

  it('finds the album when only its cover changes', () => {
    expect(getCoverAlbum({ method: 'PATCH', path, body: { albumThumbnailAssetId: asset } })).toBe(other);
    expect(getCoverAlbum({ method: 'PATCH', path, body: { albumThumbnailAssetId: asset, albumName: undefined } })).toBe(
      other,
    );
  });

  it.each([
    ['PATCH', path, { albumThumbnailAssetId: asset, albumName: 'Otra' }],
    ['PATCH', path, { isPinned: true }],
    ['PATCH', path, {}],
    ['PATCH', path, undefined],
    ['DELETE', path, { albumThumbnailAssetId: asset }],
    ['PATCH', `${path}/assets`, { albumThumbnailAssetId: asset }],
  ])('ignores %s %s with %o', (method, url, body) => {
    expect(getCoverAlbum({ method, path: url, body })).toBeUndefined();
  });
});

describe('getPictureChanges', () => {
  it('finds the people whose featured photo changes', () => {
    const path = `/api/people/${person}`;
    expect(getPictureChanges({ method: 'PATCH', path, body: { featureFaceAssetId: asset } })).toEqual([
      { personId: person, assetId: asset },
    ]);
    expect(getPictureChanges({ method: 'PATCH', path, body: { name: 'Ana' } })).toEqual([]);
    expect(getPictureChanges({ method: 'GET', path, body: undefined })).toEqual([]);
    const people = [{ id: person, featureFaceAssetId: asset }, { id: other, name: 'Luis' }, null];
    expect(getPictureChanges({ method: 'PUT', path: '/api/people', body: { people } })).toEqual([
      { personId: person, assetId: asset },
    ]);
  });
});
