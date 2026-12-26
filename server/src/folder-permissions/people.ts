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

export type NamedPeople = { name: string; personIds: string[] };

/** People with a name, one entry per name even if recognition split someone in two */
export const groupPeopleByName = (people: NamedPerson[], adminId: string): NamedPeople[] => {
  const names = new Map<string, string>();
  for (const { ownerId, personId, name } of people) {
    if (normalizeName(name) && (ownerId === adminId || !names.has(personId))) {
      names.set(personId, name);
    }
  }
  const groups = new Map<string, NamedPeople>();
  for (const [personId, name] of names) {
    const key = normalizeName(name);
    const group = groups.get(key) ?? { name, personIds: [] };
    group.personIds.push(personId);
    groups.set(key, group);
  }
  return groups
    .values()
    .toArray()
    .toSorted((a, b) => a.name.localeCompare(b.name));
};
