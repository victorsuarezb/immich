export type NamedPerson = { ownerId: string; personId: string; name: string };

export type DuplicateGroup = { name: string; people: { id: string; name: string; canMerge: boolean }[] };

export const normalizeName = (name: string) =>
  name
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .trim();

export const findDuplicateNames = (people: NamedPerson[], adminId: string): DuplicateGroup[] => {
  const byPerson = new Map<string, { name: string; canMerge: boolean }>();
  for (const person of people) {
    const known = byPerson.get(person.personId) ?? { name: '', canMerge: false };
    byPerson.set(person.personId, {
      name: person.ownerId === adminId || !known.name ? person.name || known.name : known.name,
      canMerge: known.canMerge || person.ownerId === adminId,
    });
  }

  const byName = new Map<string, DuplicateGroup>();
  for (const [id, { name, canMerge }] of byPerson) {
    const key = normalizeName(name);
    if (!key) {
      continue;
    }
    const group = byName.get(key) ?? { name, people: [] };
    group.people.push({ id, name, canMerge });
    byName.set(key, group);
  }

  return byName
    .values()
    .filter((group) => group.people.length > 1)
    .map((group) => ({ ...group, people: group.people.toSorted((a, b) => a.id.localeCompare(b.id)) }))
    .toArray()
    .toSorted((a, b) => a.name.localeCompare(b.name));
};
