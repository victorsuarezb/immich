import { getBaseUrl } from '@immich/sdk';

export type FoundPlace = { name: string; detail: string; latitude: number; longitude: number };

export type PlaceSharing = 'me' | 'everyone' | 'some';

export type SavedPlace = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  canManage: boolean;
  sharing?: PlaceSharing;
  folders?: string[];
  groups?: string[];
  people?: string[];
  hasOthers?: boolean;
};

export type SavedPlaceInput = Pick<SavedPlace, 'name' | 'latitude' | 'longitude'> & {
  sharing: PlaceSharing;
  folders: string[];
  groups: string[];
  people: string[];
};

export type PlaceAudience = {
  groups: { name: string; parent: string | null }[];
  people: { id: string; name: string }[];
};

export type PlaceFolder = { ownerId: string; path: string };

class PlaceRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const isTurnedOff = (error: unknown) => error instanceof PlaceRequestError && error.status === 404;

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${getBaseUrl()}/folder-permissions/places${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new PlaceRequestError((body as { message?: string }).message ?? response.statusText, response.status);
  }
  return body as T;
};

export const searchPrecisePlaces = (query: string, language: string, signal?: AbortSignal) =>
  request<{ places: FoundPlace[]; failed: boolean }>(
    `/search?query=${encodeURIComponent(query)}&language=${encodeURIComponent(language)}`,
    { signal },
  );

export const normalizePlaceName = (name: string) =>
  name
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();

class SavedPlacesManager {
  places = $state<SavedPlace[]>([]);
  folders = $state<PlaceFolder[]>([]);
  audience = $state<PlaceAudience | null>(null);
  canShare = $state(false);

  async load() {
    const { places, folders, audience, canShare } = await request<{
      places: SavedPlace[];
      folders: PlaceFolder[];
      audience: PlaceAudience | null;
      canShare: boolean;
    }>('');
    this.places = places;
    this.folders = folders;
    this.audience = audience;
    this.canShare = canShare;
  }

  async save(input: SavedPlaceInput, id?: string) {
    await request(id ? `/${id}` : '', { method: id ? 'PUT' : 'POST', body: JSON.stringify(input) });
    await this.load();
  }

  async remove(id: string) {
    await request(`/${id}`, { method: 'DELETE' });
    await this.load();
  }

  find(name: string) {
    const needle = normalizePlaceName(name);
    return needle ? this.places.filter((place) => normalizePlaceName(place.name).includes(needle)) : [];
  }
}

export const savedPlacesManager = new SavedPlacesManager();
