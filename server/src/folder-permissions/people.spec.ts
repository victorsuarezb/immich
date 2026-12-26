import { describe, expect, it } from 'vitest';
import { findDuplicateNames, groupPeopleByName, normalizeName } from 'src/folder-permissions/people.js';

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

describe('groupPeopleByName', () => {
  it('gathers the halves of someone under one name and prefers the name the administrator gave', () => {
    const people = groupPeopleByName(
      [
        { ownerId: 'unit', personId: 'p1', name: 'Sarita' },
        { ownerId: 'admin', personId: 'p1', name: 'Sara Navarro' },
        { ownerId: 'unit', personId: 'p2', name: 'sara  navarro' },
        { ownerId: 'unit', personId: 'p3', name: 'Carmen' },
        { ownerId: 'unit', personId: 'p4', name: ' ' },
      ],
      'admin',
    );
    expect(people).toEqual([
      { name: 'Carmen', personIds: ['p3'] },
      { name: 'Sara Navarro', personIds: ['p1', 'p2'] },
    ]);
  });
});
