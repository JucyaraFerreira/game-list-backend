import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { SteamController } from './steam.controller';
import { SteamLinkService } from './steam-link.service';
import { SteamModule } from './steam.module';
import { SteamSyncService } from './steam-sync.service';

@Global()
@Module({ providers: [{ provide: PrismaService, useValue: {} }], exports: [PrismaService] })
class FakePrismaModule {}

describe('SteamModule', () => {
  it('resolve as dependências do controller e dos serviços', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakePrismaModule,
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ JWT_SECRET: 'x'.repeat(40), PUBLIC_API_URL: 'https://api.exemplo.test', STEAM_API_KEY: 'k' })],
        }),
        SteamModule,
      ],
    }).compile();

    expect(moduleRef.get(SteamController)).toBeDefined();
    expect(moduleRef.get(SteamLinkService)).toBeDefined();
    expect(moduleRef.get(SteamSyncService)).toBeDefined();
  });
});
