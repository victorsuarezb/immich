import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SOURCE = 'https://api-features.ign.es/collections/administrativeunit/items';
const PAGE = 500;
const SCALE = 1e5;
const TOLERANCE_METERS = 10;
const METERS_PER_UNIT = 111_320 / SCALE;

const isTown = ({ nationalcode }) => nationalcode.slice(4, 6) === nationalcode.slice(6, 8);

const download = async () => {
  const features = [];
  for (;;) {
    const url = `${SOURCE}?f=json&nationallevelname=Municipio&limit=${PAGE}&offset=${features.length}`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`${response.status} ${url}`);
    }
    const page = await response.json();
    features.push(...page.features);
    console.log(`${features.length} of ${page.numberMatched}`);
    if (features.length >= page.numberMatched || page.features.length === 0) {
      return features;
    }
  }
};

const toKey = ([x, y]) => `${x},${y}`;

const toRing = (coordinates) => {
  const ring = [];
  for (const [longitude, latitude] of coordinates) {
    const point = [Math.round(longitude * SCALE), Math.round(latitude * SCALE)];
    if (ring.length === 0 || toKey(ring.at(-1)) !== toKey(point)) {
      ring.push(point);
    }
  }
  if (ring.length > 1 && toKey(ring[0]) === toKey(ring.at(-1))) {
    ring.pop();
  }
  return ring;
};

const findJunctions = (rings) => {
  const neighbours = new Map();
  const junctions = new Set();
  for (const ring of rings) {
    for (const [index, point] of ring.entries()) {
      const key = toKey(point);
      const pair = [toKey(ring.at(index - 1)), toKey(ring[(index + 1) % ring.length])].toSorted().join(' ');
      const known = neighbours.get(key);
      if (known === undefined) {
        neighbours.set(key, pair);
      } else if (known !== pair) {
        junctions.add(key);
      }
    }
  }
  return junctions;
};

const getDistance = (point, from, to) => {
  const shrink = Math.cos(((from[1] / SCALE) * Math.PI) / 180);
  const [x, y] = [(point[0] - from[0]) * shrink, point[1] - from[1]];
  const [dx, dy] = [(to[0] - from[0]) * shrink, to[1] - from[1]];
  const length = dx * dx + dy * dy;
  const along = length === 0 ? 0 : Math.max(0, Math.min(1, (x * dx + y * dy) / length));
  return Math.hypot(x - along * dx, y - along * dy) * METERS_PER_UNIT;
};

const simplifyLine = (line) => {
  const kept = new Set([0, line.length - 1]);
  const pending = [[0, line.length - 1]];
  while (pending.length > 0) {
    const [start, end] = pending.pop();
    let furthest = 0;
    let position = -1;
    for (let index = start + 1; index < end; index++) {
      const distance = getDistance(line[index], line[start], line[end]);
      if (distance > furthest) {
        furthest = distance;
        position = index;
      }
    }
    if (furthest > TOLERANCE_METERS) {
      kept.add(position);
      pending.push([start, position], [position, end]);
    }
  }
  return line.filter((_, index) => kept.has(index));
};

const comparePoints = (a, b) => a[0] - b[0] || a[1] - b[1];

const simplifySharedLine = (line) => {
  const order = comparePoints(line[0], line.at(-1)) || comparePoints(line[1], line.at(-2));
  return order > 0 ? simplifyLine(line.toReversed()).toReversed() : simplifyLine(line);
};

const simplifyRing = (ring, junctions) => {
  let cuts = ring
    .keys()
    .filter((index) => junctions.has(toKey(ring[index])))
    .toArray();
  if (cuts.length < 2) {
    const first = cuts[0] ?? ring.keys().reduce((a, b) => (comparePoints(ring[a], ring[b]) <= 0 ? a : b));
    const reach = (index) => getDistance(ring[index], ring[first], ring[first]);
    const second = ring.keys().reduce((a, b) => (reach(a) >= reach(b) ? a : b));
    cuts = [first, second].toSorted((a, b) => a - b);
  }
  return cuts.flatMap((start, index) => {
    const end = cuts[index + 1] ?? cuts[0] + ring.length;
    const line = [];
    for (let position = start; position <= end; position++) {
      line.push(ring[position % ring.length]);
    }
    return simplifySharedLine(line).slice(0, -1);
  });
};

const toSteps = (ring) =>
  ring.flatMap(([x, y], index) => (index === 0 ? [x, y] : [x - ring[index - 1][0], y - ring[index - 1][1]]));

const features = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : await download();
const towns = features
  .filter(({ properties }) => isTown(properties))
  .map(({ properties, geometry }) => ({
    code: properties.nationalcode.slice(-5),
    region: properties.nationalcode.slice(2, 4),
    name: properties.nameunit,
    rings: geometry.coordinates
      .flat()
      .map((ring) => toRing(ring))
      .filter((ring) => ring.length > 2),
  }))
  .toSorted((a, b) => a.code.localeCompare(b.code));
const junctions = findJunctions(towns.flatMap(({ rings }) => rings));
const municipalities = towns.map(({ code, region, name, rings }) => [
  code,
  region,
  name,
  rings
    .map((ring) => simplifyRing(ring, junctions))
    .filter((ring) => ring.length > 2)
    .map((ring) => toSteps(ring)),
]);

const target = join(dirname(fileURLToPath(import.meta.url)), 'municipalities-es.json.gz');
const content = gzipSync(JSON.stringify({ scale: SCALE, municipalities }), { level: 9 });
writeFileSync(target, content);
console.log(`${municipalities.length} municipalities, ${content.length} bytes`);
