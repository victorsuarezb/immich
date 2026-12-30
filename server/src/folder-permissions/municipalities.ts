import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { normalizeText } from 'src/folder-permissions/places.js';
import type { GeoPoint } from 'src/repositories/map.repository.js';

export type Municipality = {
  code: string;
  region: string;
  name: string;
  west: number;
  south: number;
  east: number;
  north: number;
  rings: Int32Array[];
};

export type KnownPlace = GeoPoint & { name: string; alternateNames: string | null };

export type MunicipalityMap = { scale: number; municipalities: Municipality[] };

type MunicipalityFile = { scale: number; municipalities: [string, string, string, number[][]][] };

export const SPAIN = 'España';

const REGIONS = [
  { code: '01', geonames: '51', name: 'Andalucía' },
  { code: '02', geonames: '52', name: 'Aragón' },
  { code: '03', geonames: '34', name: 'Asturias' },
  { code: '04', geonames: '07', name: 'Islas Baleares' },
  { code: '05', geonames: '53', name: 'Canarias' },
  { code: '06', geonames: '39', name: 'Cantabria' },
  { code: '07', geonames: '55', name: 'Castilla y León' },
  { code: '08', geonames: '54', name: 'Castilla-La Mancha' },
  { code: '09', geonames: '56', name: 'Cataluña' },
  { code: '10', geonames: '60', name: 'Comunidad Valenciana' },
  { code: '11', geonames: '57', name: 'Extremadura' },
  { code: '12', geonames: '58', name: 'Galicia' },
  { code: '13', geonames: '29', name: 'Madrid' },
  { code: '14', geonames: '31', name: 'Murcia' },
  { code: '15', geonames: '32', name: 'Navarra' },
  { code: '16', geonames: '59', name: 'País Vasco' },
  { code: '17', geonames: '27', name: 'La Rioja' },
  { code: '18', geonames: 'CE', name: 'Ceuta' },
  { code: '19', geonames: 'ML', name: 'Melilla' },
];

const MUNICIPALITIES_FILE = join(import.meta.dirname, '..', '..', 'folder-permissions', 'municipalities-es.json.gz');

let loading: Promise<MunicipalityMap> | undefined;

const toRing = (steps: number[]) => {
  const ring = Int32Array.from(steps);
  for (let index = 2; index < ring.length; index++) {
    ring[index] += ring[index - 2];
  }
  return ring;
};

const toMunicipality = ([code, region, name, lines]: MunicipalityFile['municipalities'][number]): Municipality => {
  const rings = lines.map((steps) => toRing(steps));
  const box = { west: Infinity, south: Infinity, east: -Infinity, north: -Infinity };
  for (const ring of rings) {
    for (let index = 0; index < ring.length; index += 2) {
      box.west = Math.min(box.west, ring[index]);
      box.east = Math.max(box.east, ring[index]);
      box.south = Math.min(box.south, ring[index + 1]);
      box.north = Math.max(box.north, ring[index + 1]);
    }
  }
  return { code, region, name, rings, ...box };
};

const readMunicipalities = async (): Promise<MunicipalityMap> => {
  const content = await promisify(gunzip)(await readFile(MUNICIPALITIES_FILE));
  const { scale, municipalities } = JSON.parse(content.toString('utf8')) as MunicipalityFile;
  return { scale, municipalities: municipalities.map((municipality) => toMunicipality(municipality)) };
};

export const loadMunicipalities = () => (loading ??= readMunicipalities());

const isInside = (rings: Int32Array[], x: number, y: number) => {
  let inside = false;
  for (const ring of rings) {
    let [fromX, fromY] = ring.subarray(-2);
    for (let index = 0; index < ring.length; index += 2) {
      const toX = ring[index];
      const toY = ring[index + 1];
      if (fromY > y !== toY > y && x < ((toX - fromX) * (y - fromY)) / (toY - fromY) + fromX) {
        inside = !inside;
      }
      fromX = toX;
      fromY = toY;
    }
  }
  return inside;
};

const contains = ({ west, south, east, north, rings }: Municipality, x: number, y: number) =>
  x >= west && x <= east && y >= south && y <= north && isInside(rings, x, y);

export const findMunicipality = ({ scale, municipalities }: MunicipalityMap, { latitude, longitude }: GeoPoint) =>
  municipalities.find((municipality) => contains(municipality, longitude * scale, latitude * scale));

export const getRegionName = (place: { countryCode: string; admin1Code: string | null }) =>
  place.countryCode === 'ES' ? REGIONS.find(({ geonames }) => geonames === place.admin1Code)?.name : undefined;

const capitalize = (name: string) => name.replace(/^\p{L}/u, (letter) => letter.toUpperCase());

export const describeMunicipality = (map: MunicipalityMap, municipality: Municipality, places: KnownPlace[]) => {
  const names = new Set(municipality.name.split('/').map((name) => normalizeText(name.trim())));
  const inside = places.filter(({ latitude, longitude }) =>
    contains(municipality, longitude * map.scale, latitude * map.scale),
  );
  const known =
    inside.find(({ name }) => names.has(normalizeText(name))) ??
    inside.find(({ alternateNames }) =>
      alternateNames?.split(',').some((name) => names.has(normalizeText(name.trim()))),
    );
  return {
    city: known?.name ?? capitalize(municipality.name),
    state: REGIONS.find(({ code }) => code === municipality.region)?.name ?? null,
  };
};
