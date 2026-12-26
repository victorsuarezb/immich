import { Injectable } from '@nestjs/common';
import type { CartoCiudadPlace, NominatimPlace, PhotonPlace } from 'src/folder-permissions/places.js';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const PHOTON_URL = 'https://photon.komoot.io/api/';
const CARTOCIUDAD_URL = 'https://www.cartociudad.es/geocoder/api/geocoder';
const TIMEOUT_MS = 8000;

@Injectable()
export class FolderGeocoderRepository {
  searchNominatim(query: string, language: string) {
    return this.get<NominatimPlace[]>(NOMINATIM_URL, {
      q: query,
      format: 'jsonv2',
      addressdetails: '1',
      limit: '8',
      'accept-language': language,
    });
  }

  async searchPhoton(query: string) {
    const { features } = await this.get<{ features: PhotonPlace[] }>(PHOTON_URL, { q: query, limit: '8' });
    return features;
  }

  searchCartoCiudad(query: string) {
    return this.get<CartoCiudadPlace[]>(`${CARTOCIUDAD_URL}/candidates`, {
      q: query,
      limit: '20',
      no_process: 'expendeduria,punto_recarga_electrica',
    });
  }

  findCartoCiudad({ id, type, portalNumber }: CartoCiudadPlace) {
    return this.get<CartoCiudadPlace>(`${CARTOCIUDAD_URL}/find`, {
      id,
      type,
      ...(portalNumber && { portal: String(portalNumber) }),
    });
  }

  private async get<T>(url: string, params: Record<string, string>): Promise<T> {
    const response = await fetch(`${url}?${new URLSearchParams(params)}`, {
      headers: { 'User-Agent': 'immich-folder-permissions/1.0 (family photo archive)', Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`${new URL(url).hostname} answered ${response.status}`);
    }
    return (await response.json()) as T;
  }
}
