import { describe, expect, it } from 'vitest';
import { findDuplicateNames, normalizeName } from 'src/folder-permissions/people.js';

describe('findDuplicateNames', () => {
  it('ignores accents, case and extra spaces', () => {
    expect(normalizeName('  María  Suárez Ballesteros ')).toBe('maria suarez ballesteros');
  });

  it('lists people with the same name once per person', () => {
    const duplicates = findDuplicateNames(
      [
        { ownerId: 'admin', personId: 'p1', name: 'María Suárez Ballesteros' },
        { ownerId: 'unit', personId: 'p1', name: 'María Suárez Ballesteros' },
        { ownerId: 'unit', personId: 'p2', name: 'Maria Suarez Ballesteros' },
        { ownerId: 'admin', personId: 'p3', name: 'Luis' },
        { ownerId: 'nieto', personId: 'p4', name: '' },
        { ownerId: 'admin', personId: 'p5', name: '' },
      ],
      'admin',
    );

    expect(duplicates).toEqual([
      {
        name: 'María Suárez Ballesteros',
        people: [
          { id: 'p1', name: 'María Suárez Ballesteros', canMerge: true },
          { id: 'p2', name: 'Maria Suarez Ballesteros', canMerge: false },
        ],
      },
    ]);
  });

  it("prefers the administrator's name for a person", () => {
    const duplicates = findDuplicateNames(
      [
        { ownerId: 'nieto', personId: 'p1', name: 'Abuela' },
        { ownerId: 'admin', personId: 'p1', name: 'Ana Pérez' },
        { ownerId: 'admin', personId: 'p2', name: 'Ana Perez' },
      ],
      'admin',
    );
    expect(duplicates[0].people.map(({ name }) => name)).toEqual(['Ana Pérez', 'Ana Perez']);
  });
});
