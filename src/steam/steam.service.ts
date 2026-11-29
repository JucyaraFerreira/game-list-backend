import { BadGatewayException, ConflictException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface SteamAchievement { apiName: string; title: string; description: string | null }
export interface SteamOwnedGame { appId: number; name: string }
export interface SteamPlayerAchievement { apiName: string; achieved: boolean; unlockedAt: Date | null }

export class SteamProfilePrivateException extends ConflictException {
  constructor() {
    super({ code: 'steam_profile_private', message: 'O perfil da Steam está privado. Deixe os detalhes do jogo públicos e tente de novo.' });
  }
}

// Conquistas pelo schema do jogo na Steam. A chave é opcional só em achievements(): sem ela o jogo importa sem conquistas.
@Injectable()
export class SteamService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  private key() {
    return this.config.get<string>('STEAM_API_KEY', '');
  }

  private requireKey() {
    const key = this.key();
    if (!key) throw new ServiceUnavailableException('Integração com a Steam não configurada.');
    return key;
  }

  // Nunca registre a URL: ela leva a chave. Devolve a resposta mesmo com erro HTTP; só falha de rede vira 502.
  private async call(path: string, params: Record<string, string>, key: string) {
    const query = new URLSearchParams({ key, ...params });
    const response = await fetch(`https://api.steampowered.com/${path}/?${query}`, { signal: AbortSignal.timeout(8000) }).catch(() => undefined);
    if (!response) throw new BadGatewayException('Não foi possível consultar a Steam.');
    return response;
  }

  async achievements(appId: number): Promise<SteamAchievement[]> {
    const key = this.key();
    if (!key) return [];
    const response = await this.call('ISteamUserStats/GetSchemaForGame/v2', { appid: String(appId), l: 'brazilian' }, key);
    if (!response.ok) throw new BadGatewayException('Não foi possível consultar a Steam.');
    const data = await response.json().catch(() => undefined);
    const list: any[] = data?.game?.availableGameStats?.achievements ?? [];
    return (Array.isArray(list) ? list : [])
      .filter((item) => typeof item?.displayName === 'string' && item.displayName.trim())
      .map((item) => ({
        apiName: String(item.name ?? ''),
        title: item.displayName.trim(),
        description: typeof item.description === 'string' && item.description ? item.description : null,
      }));
  }

  async ownedGames(steamId: string): Promise<SteamOwnedGame[]> {
    const response = await this.call('IPlayerService/GetOwnedGames/v1', { steamid: steamId, include_appinfo: 'true', include_played_free_games: 'true' }, this.requireKey());
    if (!response.ok) throw new BadGatewayException('Não foi possível consultar a Steam.');
    const data = (await response.json().catch(() => undefined))?.response;
    // Perfil privado: a Steam responde 200 com `response` sem game_count.
    if (typeof data?.game_count !== 'number') throw new SteamProfilePrivateException();
    const games: any[] = Array.isArray(data.games) ? data.games : [];
    return games
      .filter((game) => Number.isInteger(Number(game.appid)) && Number(game.appid) > 0)
      .map((game) => ({ appId: Number(game.appid), name: String(game.name ?? '').trim() || `App ${Number(game.appid)}` }));
  }

  async playerAchievements(steamId: string, appId: number): Promise<SteamPlayerAchievement[]> {
    const response = await this.call('ISteamUserStats/GetPlayerAchievements/v1', { steamid: steamId, appid: String(appId) }, this.requireKey());
    if (response.status === 400) return []; // "Requested app has no stats"
    const body = response.status === 403 || response.ok ? await response.json().catch(() => undefined) : undefined;
    // 403 também é a resposta para STEAM_API_KEY inválida; só com { playerstats } (error: 'Profile is not public') o perfil é privado.
    if (response.status === 403 && body?.playerstats && typeof body.playerstats === 'object') throw new SteamProfilePrivateException();
    if (!response.ok) throw new BadGatewayException('Não foi possível consultar a Steam.');
    const list: any[] = body?.playerstats?.achievements ?? [];
    return (Array.isArray(list) ? list : []).map((item) => ({
      apiName: String(item.apiname),
      achieved: item.achieved === 1,
      unlockedAt: item.unlocktime ? new Date(item.unlocktime * 1000) : null,
    }));
  }
}
