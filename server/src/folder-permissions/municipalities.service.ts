import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from 'src/decorators.js';
import { ImmichWorker } from 'src/enum.js';
import { findMunicipality, loadMunicipalities } from 'src/folder-permissions/municipalities.js';
import { FolderMunicipalityRepository } from 'src/folder-permissions/municipalities.repository.js';
import type { ReverseGeocodeResult } from 'src/repositories/map.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { handlePromiseError } from 'src/utils/misc.js';

const ENGLISH_NAME = 'Spain';
const AFTER_GEODATA_IMPORT = 1000;

type Renaming = { from: ReverseGeocodeResult; to: ReverseGeocodeResult; assetIds: string[] };

@Injectable()
export class FolderMunicipalityService extends BaseService {
  @Inject(FolderMunicipalityRepository)
  municipalityRepository!: FolderMunicipalityRepository;

  @OnEvent({ name: 'AppBootstrap', priority: AFTER_GEODATA_IMPORT, workers: [ImmichWorker.Microservices] })
  onAppBootstrap() {
    handlePromiseError(this.renamePhotos(), this.logger);
  }

  async renamePhotos() {
    const { reverseGeocoding } = await this.getConfig({ withCache: true });
    if (!reverseGeocoding.enabled) {
      return 0;
    }

    const map = await loadMunicipalities();
    const names = new Map<string, ReverseGeocodeResult>();
    const renamings = new Map<string, Renaming>();
    for (const { assetId, latitude, longitude, ...from } of await this.municipalityRepository.getLocatedPhotos()) {
      const municipality = findMunicipality(map, { latitude, longitude });
      if (!municipality && from.country !== ENGLISH_NAME) {
        continue;
      }
      const place = municipality?.code ?? `${latitude},${longitude}`;
      const to = names.get(place) ?? (await this.mapRepository.reverseGeocode({ latitude, longitude }));
      names.set(place, to);
      if (from.city === to.city && from.state === to.state && from.country === to.country) {
        continue;
      }
      const key = JSON.stringify([from.city, from.state, from.country, to.city, to.state, to.country]);
      const renaming = renamings.get(key) ?? { from, to, assetIds: [] };
      renaming.assetIds.push(assetId);
      renamings.set(key, renaming);
    }

    let photos = 0;
    for (const { from, to, assetIds } of renamings.values()) {
      await this.municipalityRepository.rename(assetIds, from, to);
      photos += assetIds.length;
    }
    if (photos > 0) {
      this.logger.log(`Updated the place names of ${photos} photos and videos`);
    }
    return photos;
  }
}
