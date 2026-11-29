import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { CatalogModule } from '../catalog/catalog.module';
import { SteamController } from './steam.controller';
import { SteamLinkService } from './steam-link.service';
import { SteamSyncService } from './steam-sync.service';

@Module({
  imports: [CatalogModule, JwtModule.register({}), ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }])],
  controllers: [SteamController],
  providers: [SteamLinkService, SteamSyncService, ThrottlerGuard],
})
export class SteamModule {}
