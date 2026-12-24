import { describe, expect, it } from 'vitest';
import { MAX_DELETION, parseDeletionIds } from 'src/folder-permissions/deletion.js';
import { newUuid } from 'test/small.factory.js';

describe(parseDeletionIds.name, () => {
  it('returns each photo once', () => {
    const [first, second] = [newUuid(), newUuid()];
    expect(parseDeletionIds({ assetIds: [first, second, first] })).toEqual([first, second]);
  });

  it.each([
    ['nothing', undefined],
    ['no photos', { assetIds: [] }],
    ['a name', { assetIds: ['a.jpg'] }],
    ['something else', { assetIds: [1] }],
    ['too many', { assetIds: Array.from({ length: MAX_DELETION + 1 }, () => newUuid()) }],
  ])('rejects %s', (_, body) => {
    expect(() => parseDeletionIds(body)).toThrow('Expected between 1 and 1000 photos');
  });
});
