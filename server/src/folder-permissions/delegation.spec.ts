import { describe, expect, it } from 'vitest';
import { decideDelegation } from 'src/folder-permissions/delegation.js';

const unit = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const asset = '33333333-3333-4333-8333-333333333333';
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
    expect(decideDelegation(request(), editor)).toEqual({ type: 'delegate', ownerId: unit, assetIds: [asset] });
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

  it('rejects a malformed header', () => {
    expect(decideDelegation(request({ header: 'admin' }), editor)).toEqual({
      type: 'reject',
      reason: 'Invalid folder owner',
    });
  });
});
