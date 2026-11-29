import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { SteamProfilePrivateException, SteamService } from './steam.service';

const json = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;
const notJson = (status: number) => ({ ok: false, status, json: async () => { throw new SyntaxError('não é JSON'); } }) as unknown as Response;
const config = (values: Record<string, string> = { STEAM_API_KEY: 'k' }) =>
  ({ get: (key: string, fallback = '') => values[key] ?? fallback }) as any;
const service = (values?: Record<string, string>) => new SteamService(config(values));

describe('SteamService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('achievements devolve apiName e vazio sem chave', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      json({ game: { availableGameStats: { achievements: [{ name: 'ACH_1', displayName: 'Fuga', description: 'Escape' }] } } }),
    );
    expect(await service().achievements(1)).toEqual([{ apiName: 'ACH_1', title: 'Fuga', description: 'Escape' }]);
    expect(await service({}).achievements(1)).toEqual([]);
  });

  describe('ownedGames', () => {
    it('pede os jogos com nome e free to play e mapeia a resposta', async () => {
      const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(json({ response: { game_count: 1, games: [{ appid: 10, name: 'X' }] } }));
      expect(await service().ownedGames('7656')).toEqual([{ appId: 10, name: 'X' }]);
      const url = String(spy.mock.calls[0][0]);
      expect(url).toContain('IPlayerService/GetOwnedGames/v1/');
      expect(url).toContain('steamid=7656');
      expect(url).toContain('include_appinfo=true');
      expect(url).toContain('include_played_free_games=true');
    });

    it('sem game_count é perfil privado; com game_count 0 é lista vazia', async () => {
      const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(json({ response: {} }));
      await expect(service().ownedGames('1')).rejects.toBeInstanceOf(SteamProfilePrivateException);
      spy.mockResolvedValue(json({ response: { game_count: 0 } }));
      expect(await service().ownedGames('1')).toEqual([]);
    });

    it('erro da Steam ou rede caída é 502 e a exceção de perfil privado é 409 com código', async () => {
      const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(json({}, false, 500));
      await expect(service().ownedGames('1')).rejects.toBeInstanceOf(BadGatewayException);
      spy.mockRejectedValue(new Error('rede'));
      await expect(service().ownedGames('1')).rejects.toBeInstanceOf(BadGatewayException);
      const error = new SteamProfilePrivateException();
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toEqual({ code: 'steam_profile_private', message: expect.any(String) });
    });

    it('ignora appid inválido, apara o nome e troca nome vazio por "App <appid>"', async () => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(json({ response: { game_count: 6, games: [
        { appid: 10, name: '  X  ' }, { appid: 0, name: 'Zero' }, { appid: -5, name: 'Neg' },
        { appid: 1.5, name: 'Frac' }, { name: 'Sem id' }, { appid: 20, name: '   ' }, { appid: 30 },
      ] } }));
      expect(await service().ownedGames('1')).toEqual([
        { appId: 10, name: 'X' }, { appId: 20, name: 'App 20' }, { appId: 30, name: 'App 30' },
      ]);
    });

    it('sem chave lança 503', async () => {
      await expect(service({}).ownedGames('1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('playerAchievements', () => {
    it('converte unlocktime em data e usa null quando é 0', async () => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(json({ playerstats: { achievements: [
        { apiname: 'A', achieved: 1, unlocktime: 100 },
        { apiname: 'B', achieved: 0, unlocktime: 0 },
      ] } }));
      expect(await service().playerAchievements('1', 10)).toEqual([
        { apiName: 'A', achieved: true, unlockedAt: new Date(100_000) },
        { apiName: 'B', achieved: false, unlockedAt: null },
      ]);
    });

    it('403 com playerstats é perfil privado, 400 é jogo sem estatísticas, 500 é 502', async () => {
      const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(json({ playerstats: { error: 'Profile is not public', success: false } }, false, 403));
      await expect(service().playerAchievements('1', 10)).rejects.toBeInstanceOf(SteamProfilePrivateException);
      spy.mockResolvedValue(json({}, false, 400));
      expect(await service().playerAchievements('1', 10)).toEqual([]);
      spy.mockResolvedValue(json({}, false, 500));
      await expect(service().playerAchievements('1', 10)).rejects.toBeInstanceOf(BadGatewayException);
    });

    it('403 sem corpo playerstats (chave inválida: vazio, HTML, nao-JSON) é 502', async () => {
      const spy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(notJson(403));
      await expect(service().playerAchievements('1', 10)).rejects.toBeInstanceOf(BadGatewayException);
      spy.mockResolvedValue(json({}, false, 403));
      await expect(service().playerAchievements('1', 10)).rejects.toBeInstanceOf(BadGatewayException);
    });

    it('sem chave lança 503', async () => {
      await expect(service({}).playerAchievements('1', 10)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });
});
