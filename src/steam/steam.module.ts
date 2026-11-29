import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { SteamController } from './steam.controller';
import { SteamLinkService } from './steam-link.service';
import { SteamService } from './steam.service';
import { SteamSyncService } from './steam-sync.service';

@Module({
  imports: [JwtModule.register({}), ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }])],
  controllers: [SteamController],
  providers: [SteamService, SteamLinkService, SteamSyncService, ThrottlerGuard],
  exports: [SteamService],
})
export class SteamModule {}
