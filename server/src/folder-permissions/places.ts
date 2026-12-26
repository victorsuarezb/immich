import type { PermissionTable } from 'src/folder-permissions/permission-table.js';

export type FoundPlace = { name: string; detail: string; latitude: number; longitude: number };

export type SavedPlace = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  createdBy: string;
  everyone?: boolean;
  folders: string[];
  groups?: string[];
  people?: string[];
};

export type NominatimPlace = {
  lat: string;
  lon: string;
  name?: string;
  display_name: string;
  address?: Record<string, string>;
};

export type PhotonPlace = {
  geometry: { coordinates: [number, number] };
  properties: Partial<
    Record<'name' | 'street' | 'housenumber' | 'district' | 'city' | 'county' | 'state' | 'country', string>
  >;
};

export type CartoCiudadPlace = {
  id: string;
  type: string;
  address: string;
  tip_via?: string | null;
  portalNumber?: number | null;
  extension?: string | null;
  muni?: string | null;
  province?: string | null;
  postalCode?: string | null;
  lat?: number | null;
  lng?: number | null;
  geom?: string | null;
};

const ABBREVIATIONS: Record<string, string> = {
  c: 'calle',
  cl: 'calle',
  avda: 'avenida',
  av: 'avenida',
  pza: 'plaza',
  pl: 'plaza',
  pº: 'paseo',
  ctra: 'carretera',
  urb: 'urbanizacion',
};
const STREET_WORDS = new Set([
  ...Object.keys(ABBREVIATIONS),
  ...(
    'calle avenida avinguda plaza plaça placa paseo passeig camino cami carretera ronda travesia urbanizacion ' +
    'carrer rua kalea pasaje passatge glorieta callejon numero num n'
  ).split(' '),
]);
const LINKING_WORDS = new Set('de del la las el los les y i en a al d l da do'.split(' '));

export const normalizeText = (text: string) =>
  text
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase();

const getWords = (text: string): string[] => normalizeText(text).match(/[\p{L}\p{N}º]+/gu) ?? [];

export const looksLikeAddress = (query: string) => {
  const words = getWords(query);
  return words.length > 1 && (STREET_WORDS.has(words[0]) || words.some((word) => /^\d+[a-z]?$/.test(word)));
};

export const expandStreetType = (query: string) =>
  query.replace(/^\s*(\p{L}+º?)\s*[./]?\s+|^\s*(c)\s*\/\s*/iu, (start, word?: string, slashed?: string) => {
    const type = ABBREVIATIONS[(word ?? slashed ?? '').toLowerCase()];
    return type ? `${type} ` : start;
  });

const getNameWords = (text: string) =>
  getWords(text).filter(
    (word) => !/\d/.test(word) && !STREET_WORDS.has(word) && !LINKING_WORDS.has(word) && word !== 'espana',
  );

const getNumber = (query: string) => {
  const number = getWords(query).find((word) => /^\d{1,4}[a-z]?$/.test(word));
  return number ? Number.parseInt(number) : undefined;
};

export const pickAddresses = (query: string, places: CartoCiudadPlace[]) => {
  const wanted = getNameWords(query);
  const number = getNumber(query);
  const matching = places
    .map((place) => {
      const street = getNameWords(place.address.split(',', 1)[0]);
      const town = getNameWords([place.address, place.muni, place.province].filter(Boolean).join(' '));
      return {
        place,
        isMatch: wanted.length > 0 && wanted.every((word) => town.includes(word)),
        isExact: street.every((word) => wanted.includes(word)),
        unasked: new Set(town.filter((word) => !wanted.includes(word))).size,
      };
    })
    .filter(({ isMatch }) => isMatch)
    .toSorted((a, b) => a.unasked - b.unasked);
  const numbered = matching.filter(({ place }) => number !== undefined && place.portalNumber === number);
  const chosen = numbered.length > 0 ? numbered : matching;
  return {
    exact: chosen.filter(({ isExact }) => isExact).map(({ place }) => place),
    similar: chosen.filter(({ isExact }) => !isExact).map(({ place }) => place),
  };
};

const toNameCase = (text: string) =>
  text === text.toUpperCase()
    ? text
        .toLowerCase()
        .split(' ')
        .map((word, index) =>
          index > 0 && LINKING_WORDS.has(normalizeText(word)) ? word : word.replace(/\p{L}/u, (c) => c.toUpperCase()),
        )
        .join(' ')
    : text;

const isPoint = (latitude: number, longitude: number) =>
  Number.isFinite(latitude) &&
  Number.isFinite(longitude) &&
  Math.abs(latitude) <= 90 &&
  Math.abs(longitude) <= 180 &&
  (latitude !== 0 || longitude !== 0);

const getMiddleOfGeometry = (geometry?: string | null) => {
  const points = (geometry ?? '').matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g).toArray();
  const middle = points[Math.floor(points.length / 2)];
  return middle && { longitude: Number(middle[1]), latitude: Number(middle[2]) };
};

const joinParts = (parts: (string | null | undefined)[]) =>
  [...new Set(parts.map((part) => part?.trim()).filter(Boolean))].join(', ');

export const fromCartoCiudad = (place: CartoCiudadPlace): FoundPlace | undefined => {
  const own = { latitude: place.lat ?? 0, longitude: place.lng ?? 0 };
  const point = isPoint(own.latitude, own.longitude) ? own : getMiddleOfGeometry(place.geom);
  if (!point || !isPoint(point.latitude, point.longitude)) {
    return;
  }
  const [street, ...rest] = place.address.split(',').map((part) => part.trim());
  const type = place.tip_via?.trim();
  const withType = type && !normalizeText(street).startsWith(normalizeText(type)) ? `${type} ${street}` : street;
  const number = place.portalNumber ? `${place.portalNumber}${place.extension?.trim() ?? ''}` : '';
  const name = number && !getWords(street).includes(normalizeText(number)) ? `${withType} ${number}` : withType;
  return {
    name: toNameCase(name),
    detail: joinParts([place.postalCode, ...rest, place.muni, place.province]),
    ...point,
  };
};

export const fromNominatim = ({ lat, lon, name, display_name, address }: NominatimPlace): FoundPlace | undefined => {
  const point = { latitude: Number(lat), longitude: Number(lon) };
  if (!isPoint(point.latitude, point.longitude)) {
    return;
  }
  const parts = display_name.split(',').map((part) => part.trim());
  const { road, house_number: number } = address ?? {};
  if (!name && road && number) {
    return {
      name: `${road}, ${number}`,
      detail: joinParts(parts.filter((part) => part !== road && part !== number)),
      ...point,
    };
  }
  const title = name || parts[0];
  return { name: title, detail: joinParts(parts.filter((part) => part !== title)), ...point };
};

export const fromPhoton = ({ geometry, properties }: PhotonPlace): FoundPlace | undefined => {
  const [longitude, latitude] = geometry.coordinates;
  if (!isPoint(latitude, longitude)) {
    return;
  }
  const { name, street, housenumber, district, city, county, state, country } = properties;
  const address = joinParts([street, housenumber]);
  const title = name || address || city;
  if (!title) {
    return;
  }
  return {
    name: title,
    detail: joinParts([name ? address : undefined, district, city, county, state, country].filter((p) => p !== title)),
    latitude,
    longitude,
  };
};

export const mergePlaces = (places: (FoundPlace | undefined)[], limit = 8): FoundPlace[] => {
  const merged = new Map<string, FoundPlace>();
  for (const place of places) {
    if (!place) {
      continue;
    }
    const key = `${normalizeText(place.name)}/${place.latitude.toFixed(3)}/${place.longitude.toFixed(3)}`;
    if (!merged.has(key)) {
      merged.set(key, place);
    }
  }
  return merged.values().take(limit).toArray();
};

export type PlaceViewer = {
  userId: string;
  isAdmin: boolean;
  hasAccess: boolean;
  editable: Set<string>;
  groups: Set<string>;
};

export const getGroupsOf = ({ groups, parents = {} }: PermissionTable, email: string) => {
  const own = Object.keys(groups).filter((name) => groups[name].includes(email.trim().toLowerCase()));
  return new Set([...own, ...own.map((name) => parents[name]).filter(Boolean)]);
};

export const isShared = ({ everyone, folders, groups = [], people = [] }: SavedPlace) =>
  !!everyone || folders.length > 0 || groups.length > 0 || people.length > 0;

export const canUsePlace = (place: SavedPlace, { userId, isAdmin, hasAccess, editable, groups }: PlaceViewer) =>
  place.createdBy === userId ||
  (isShared(place) &&
    (isAdmin ||
      (hasAccess &&
        (!!place.everyone ||
          place.folders.some((ownerId) => editable.has(ownerId)) ||
          (place.groups ?? []).some((name) => groups.has(name)) ||
          (place.people ?? []).includes(userId)))));

export const canManagePlace = (place: SavedPlace, viewer: PlaceViewer) =>
  place.createdBy === viewer.userId || (viewer.isAdmin && canUsePlace(place, viewer));
