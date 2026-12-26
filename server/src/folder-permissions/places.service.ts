import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { LRUMap } from 'mnemonist';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import z from 'zod';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { FolderGeocoderRepository } from 'src/folder-permissions/geocoder.repository.js';
import {
  CartoCiudadPlace,
  FoundPlace,
  PlaceViewer,
  SavedPlace,
  canManagePlace,
  canUsePlace,
  expandStreetType,
  fromCartoCiudad,
  fromNominatim,
  fromPhoton,
  looksLikeAddress,
  mergePlaces,
  normalizeText,
  pickAddresses,
} from 'src/folder-permissions/places.js';
import { BaseService } from 'src/services/base.service.js';

export const FOLDER_PERMISSIONS_PLACES =
  process.env.FOLDER_PERMISSIONS_PLACES ?? '/data/folder-permissions/places.json';

const STREETS_LIMIT = 4;

const PlaceSchema = z.object({
  name: z.string().trim().min(1).max(100),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  folders: z.array(z.string()).max(1000).default([]),
});

@Injectable()
export class FolderPlacesService extends BaseService {
  searchIntervalMs = 1100;
  private found = new LRUMap<string, FoundPlace[]>(500);
  private searches: Promise<unknown> = Promise.resolve();
  private writes: Promise<unknown> = Promise.resolve();

  @Inject(FolderPermissionsService)
  folders!: FolderPermissionsService;

  @Inject(FolderGeocoderRepository)
  geocoder!: FolderGeocoderRepository;

  async search(query: unknown, language: unknown): Promise<{ places: FoundPlace[]; failed: boolean }> {
    const text = typeof query === 'string' ? query.trim().replaceAll(/\s+/g, ' ') : '';
    if (text.length < 2 || text.length > 200) {
      throw new BadRequestException('Write between 2 and 200 characters');
    }
    const wanted = typeof language === 'string' && /^[a-z]{2,3}(-\w+)*$/i.test(language) ? language : 'es';
    const key = `${wanted}/${normalizeText(text)}`;
    const known = this.found.get(key);
    if (known) {
      return { places: known, failed: false };
    }

    const [streets, world] = await Promise.all([
      this.attempt(() => this.searchStreets(text)),
      this.attempt(() => this.searchWorld(text, wanted)),
    ]);
    const places = mergePlaces([...(streets?.exact ?? []), ...(world ?? []), ...(streets?.similar ?? [])]);
    const failed = !streets || !world;
    if (!failed) {
      this.found.set(key, places);
    }
    return { places, failed };
  }

  async getAll(auth: AuthDto) {
    const { viewer, editable } = await this.getViewer(auth);
    const places = await this.read();
    return {
      folders: editable,
      places: places
        .filter((place) => canUsePlace(place, viewer))
        .map((place) => this.map(place, viewer))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async create(auth: AuthDto, body: unknown) {
    const { viewer } = await this.getViewer(auth);
    const input = this.parse(body, viewer);
    const place: SavedPlace = { id: randomUUID(), createdBy: auth.user.id, ...input };
    await this.change((places) => [...places, place]);
    return this.map(place, viewer);
  }

  async update(auth: AuthDto, id: string, body: unknown) {
    const { viewer } = await this.getViewer(auth);
    const input = this.parse(body, viewer);
    let updated: SavedPlace | undefined;
    await this.change((places) => {
      const place = this.getManageable(places, id, viewer);
      const hidden = viewer.isAdmin ? [] : place.folders.filter((ownerId) => !viewer.editable.has(ownerId));
      updated = { ...place, ...input, folders: [...input.folders, ...hidden] };
      return places.map((other) => (other.id === id ? updated! : other));
    });
    return this.map(updated!, viewer);
  }

  async remove(auth: AuthDto, id: string) {
    const { viewer } = await this.getViewer(auth);
    await this.change((places) => {
      this.getManageable(places, id, viewer);
      return places.filter((place) => place.id !== id);
    });
  }

  private async searchStreets(query: string): Promise<{ exact: FoundPlace[]; similar: FoundPlace[] }> {
    const written = expandStreetType(query);
    if (!looksLikeAddress(written)) {
      return { exact: [], similar: [] };
    }
    const { exact, similar } = pickAddresses(written, await this.geocoder.searchCartoCiudad(written));
    return { exact: await this.locateStreets(exact), similar: await this.locateStreets(similar) };
  }

  private async locateStreets(candidates: CartoCiudadPlace[]): Promise<FoundPlace[]> {
    const places = await Promise.all(
      candidates.slice(0, STREETS_LIMIT).map(async (candidate) => {
        const place = fromCartoCiudad(candidate);
        if (place) {
          return place;
        }
        const found = await this.geocoder.findCartoCiudad(candidate);
        return fromCartoCiudad({ ...candidate, lat: found.lat, lng: found.lng, geom: found.geom });
      }),
    );
    return places.filter((place) => !!place);
  }

  private async searchWorld(query: string, language: string): Promise<FoundPlace[]> {
    const exact = await this.attempt(() => this.searchNominatim(query, language));
    if (exact && exact.length > 0) {
      return mergePlaces(exact.map((place) => fromNominatim(place)));
    }
    const similar = await this.attempt(() => this.geocoder.searchPhoton(query));
    if (!exact && !similar) {
      throw new Error('OpenStreetMap could not be searched');
    }
    return mergePlaces((similar ?? []).map((place) => fromPhoton(place)));
  }

  private searchNominatim(query: string, language: string) {
    const search = this.searches.then(() => this.geocoder.searchNominatim(query, language));
    this.searches = search.catch(() => {}).then(() => wait(this.searchIntervalMs, undefined, { ref: false }));
    return search;
  }

  private async attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      this.logger.warn(`Place search: ${(error as Error).message}`);
    }
  }

  private async getViewer(auth: AuthDto) {
    const editable = await this.folders.getEditableFolders(auth);
    const viewer: PlaceViewer = {
      userId: auth.user.id,
      isAdmin: auth.user.isAdmin,
      editable: new Set(editable.map(({ ownerId }) => ownerId)),
    };
    return { viewer, editable };
  }

  private getManageable(places: SavedPlace[], id: string, viewer: PlaceViewer) {
    const place = places.find((place) => place.id === id);
    if (!place || !canUsePlace(place, viewer)) {
      throw new NotFoundException('This place is gone');
    }
    if (!canManagePlace(place, viewer)) {
      throw new ForbiddenException('Only who saved a place or the administrator can change it');
    }
    return place;
  }

  private map(place: SavedPlace, viewer: PlaceViewer) {
    const { id, name, latitude, longitude, folders } = place;
    const canManage = canManagePlace(place, viewer);
    return {
      id,
      name,
      latitude,
      longitude,
      canManage,
      folders: canManage ? folders.filter((ownerId) => viewer.editable.has(ownerId)) : [],
    };
  }

  private parse(body: unknown, { editable }: PlaceViewer) {
    const { data, success } = PlaceSchema.safeParse(body);
    if (!success) {
      throw new BadRequestException('A place needs a name and its coordinates');
    }
    if (data.folders.some((ownerId) => !editable.has(ownerId))) {
      throw new ForbiddenException('You can only share a place with folders that you can edit');
    }
    return { ...data, folders: [...new Set(data.folders)] };
  }

  private async read(): Promise<SavedPlace[]> {
    try {
      return JSON.parse(await readFile(FOLDER_PERMISSIONS_PLACES, 'utf8')) as SavedPlace[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }
  }

  private change(edit: (places: SavedPlace[]) => SavedPlace[]) {
    const work = this.writes.then(async () => {
      const places = edit(await this.read());
      const draft = `${FOLDER_PERMISSIONS_PLACES}.tmp`;
      await mkdir(dirname(FOLDER_PERMISSIONS_PLACES), { recursive: true });
      await writeFile(draft, JSON.stringify(places, null, 2));
      await rename(draft, FOLDER_PERMISSIONS_PLACES);
    });
    this.writes = work.catch(() => {});
    return work;
  }
}
