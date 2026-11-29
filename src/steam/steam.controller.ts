import { Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import {
  ApiBadGatewayResponse, ApiBearerAuth, ApiConflictResponse, ApiCookieAuth, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse,
  ApiOperation, ApiResponse, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../auth/decorators/public.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { PublicUser } from '../auth/auth.types';
import { SteamLinkService } from './steam-link.service';
import { SteamSyncService } from './steam-sync.service';

const NOT_LINKED = 'Conta Steam não vinculada (steam_not_linked) ou perfil/biblioteca privados na Steam (steam_profile_private).';

@ApiTags('steam')
@Controller()
export class SteamController {
  constructor(
    @Inject(SteamLinkService) private readonly link_: SteamLinkService,
    @Inject(SteamSyncService) private readonly sync_: SteamSyncService,
  ) {}

  @Post('steam/link')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @ApiBearerAuth('sessionBearer')
  @ApiCookieAuth('sessionCookie')
  @ApiUnauthorizedResponse({ description: 'Sessão inválida ou expirada.' })
  @ApiOperation({ summary: 'Iniciar o vínculo com a Steam', description: 'Devolve a URL do login da Steam para o app abrir no navegador.' })
  @ApiOkResponse({ description: 'Objeto { url }.' })
  @ApiServiceUnavailableResponse({ description: 'PUBLIC_API_URL não configurada.' })
  link(@CurrentUser() user: PublicUser) {
    return this.link_.startLink(user.id);
  }

  @Get('steam/callback')
  @Public()
  @ApiOperation({
    summary: 'Retorno do login da Steam',
    description: 'Rota pública, chamada pelo navegador após o login na Steam. Responde com redirecionamento 302 para gamelist://steam?status=linked ou gamelist://steam?status=error&reason=<motivo>.',
  })
  @ApiResponse({ status: 302, description: 'Redireciona para o app com o resultado.' })
  async callback(@Query() query: Record<string, unknown>, @Res() res: Response) {
    // Sempre redireciona: se o serviço lançar (banco fora, usuário apagado), o navegador não pode receber JSON 500.
    const result = await this.link_.completeLink(query).catch(() => ({ status: 'error' as const, reason: 'steam_unavailable' }));
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, result.status === 'linked' ? 'gamelist://steam?status=linked' : `gamelist://steam?status=error&reason=${result.reason}`);
  }

  @Delete('steam/link')
  @HttpCode(204)
  @ApiBearerAuth('sessionBearer')
  @ApiCookieAuth('sessionCookie')
  @ApiUnauthorizedResponse({ description: 'Sessão inválida ou expirada.' })
  @ApiOperation({ summary: 'Desvincular a conta Steam', description: 'Idempotente.' })
  @ApiNoContentResponse({ description: 'Vínculo removido.' })
  async unlink(@CurrentUser() user: PublicUser) {
    await this.link_.unlink(user.id);
  }

  @Get('steam/status')
  @ApiBearerAuth('sessionBearer')
  @ApiCookieAuth('sessionCookie')
  @ApiUnauthorizedResponse({ description: 'Sessão inválida ou expirada.' })
  @ApiOperation({ summary: 'Situação do vínculo com a Steam' })
  @ApiOkResponse({ description: 'linked, steamId, linkedAt e syncedAt.' })
  status(@CurrentUser() user: PublicUser) {
    return this.link_.status(user.id);
  }

  @Post('steam/sync')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @ApiBearerAuth('sessionBearer')
  @ApiCookieAuth('sessionCookie')
  @ApiUnauthorizedResponse({ description: 'Sessão inválida ou expirada.' })
  @ApiOperation({ summary: 'Importar a biblioteca da Steam', description: 'Adiciona à biblioteca os jogos da Steam que ainda não estão nela. Pode ser repetido sem duplicar.' })
  @ApiOkResponse({ description: 'imported e alreadyInLibrary.' })
  @ApiConflictResponse({ description: NOT_LINKED })
  @ApiBadGatewayResponse({ description: 'A Steam falhou ou respondeu algo inesperado.' })
  @ApiServiceUnavailableResponse({ description: 'STEAM_API_KEY não configurada ou Steam indisponível.' })
  sync(@CurrentUser() user: PublicUser) {
    return this.sync_.syncLibrary(user.id);
  }

  @Post('games/:id/steam-sync')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @ApiBearerAuth('sessionBearer')
  @ApiCookieAuth('sessionCookie')
  @ApiUnauthorizedResponse({ description: 'Sessão inválida ou expirada.' })
  @ApiOperation({ summary: 'Sincronizar as conquistas de um jogo com a Steam', description: 'Desbloqueia as conquistas já obtidas na Steam; nunca bloqueia as marcadas à mão.' })
  @ApiOkResponse({ description: 'total, unlocked e newlyUnlocked.' })
  @ApiNotFoundResponse({ description: 'Jogo ausente ou de outra conta.' })
  @ApiConflictResponse({ description: NOT_LINKED })
  @ApiBadGatewayResponse({ description: 'A Steam falhou ou respondeu algo inesperado.' })
  @ApiServiceUnavailableResponse({ description: 'STEAM_API_KEY não configurada ou Steam indisponível.' })
  syncGame(@CurrentUser() user: PublicUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sync_.syncAchievements(user.id, id);
  }
}
