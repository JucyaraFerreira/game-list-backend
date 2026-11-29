import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { IgdbService } from './igdb.service';
import { SteamModule } from '../steam/steam.module';

@Module({ imports: [SteamModule], providers: [CatalogService, IgdbService], controllers: [CatalogController] })
export class CatalogModule {}
