import { ConflictException } from '@nestjs/common';
import { SteamProfilePrivateException } from '../catalog/steam.service';
import { SteamSyncService } from './steam-sync.service';

// Prisma falso em memória: só o que o serviço usa. `calls` conta cada chamada ao Prisma (Review Focus 5).
function setup(opts: { steamId?: string | null; catalog?: any[]; games?: any[] } = {}) {
  const state = {
    user: { id: 'u1', steamId: opts.steamId === undefined ? '76561198000000001' : opts.steamId, steamSyncedAt: null as Date | null },
    platforms: [] as any[],
    catalog: (opts.catalog ?? []).map((c) => ({ developer: null, genre: null, coverUrl: null, igdbId: null, steamAppId: null, ...c })),
    games: (opts.games ?? []).map((g) => ({ userId: 'u1', status: null, rating: null, favorite: false, catalogGameId: null, ...g })),
    achievements: [] as any[],
    unlocks: [] as any[],
  };
  let seq = 0;
  const id = (p: string) => `${p}${++seq}`;
  const log: string[] = [];
  const queryRaw = jest.fn(async () => []);
  const prisma: any = {
    $transaction: async (fn: any) => fn(prisma),
    $queryRaw: queryRaw,
    user: {
      findUnique: async () => ({ steamId: state.user.steamId }),
      update: async ({ data }: any) => void Object.assign(state.user, data),
    },
    platform: {
      upsert: async ({ where, create }: any) => {
        let p = state.platforms.find((x) => x.name === where.name);
        if (!p) state.platforms.push((p = { id: state.platforms.length + 1, ...create }));
        return p;
      },
    },
    catalogGame: {
      findMany: async ({ where }: any = {}) => state.catalog.filter((c) => {
        if (!where?.steamAppId) return where?.steamAppId === null ? c.steamAppId === null : true;
        return where.steamAppId.in.includes(c.steamAppId);
      }),
      update: async ({ where, data }: any) => Object.assign(state.catalog.find((c) => c.id === where.id), data),
      createMany: async ({ data }: any) => {
        let count = 0;
        for (const row of data) {
          if (state.catalog.some((c) => c.title === row.title || (row.steamAppId && c.steamAppId === row.steamAppId))) continue;
          state.catalog.push({ id: id('c'), developer: null, genre: null, igdbId: null, ...row });
          count++;
        }
        return { count };
      },
    },
    game: {
      findFirst: async ({ where }: any) => {
        const g = state.games.find((x) => x.id === where.id && x.userId === where.userId);
        return g ? { ...g, catalogGame: state.catalog.find((c) => c.id === g.catalogGameId) ?? null } : null;
      },
      findMany: async ({ where }: any) => state.games.filter((g) => g.userId === where.userId && where.OR.some((w: any) =>
        w.catalogGameId?.in ? w.catalogGameId.in.includes(g.catalogGameId) : g.platformId === w.platformId && g.catalogGameId === null)),
      update: async ({ where, data }: any) => Object.assign(state.games.find((g) => g.id === where.id), data),
      createMany: async ({ data }: any) => {
        // Game não tem unique (userId, catalogGameId): o fake não deduplica; quem protege é a trava FOR UPDATE.
        for (const row of data) state.games.push({ id: id('g'), status: null, rating: null, favorite: false, ...row });
        return { count: data.length };
      },
    },
    achievement: {
      createMany: async ({ data }: any) => {
        for (const row of data) {
          if (!state.achievements.some((a) => a.catalogGameId === row.catalogGameId && a.title === row.title)) state.achievements.push({ id: id('a'), ...row });
        }
      },
      findMany: async ({ where }: any) => state.achievements.filter((a) => a.catalogGameId === where.catalogGameId),
    },
    userAchievement: {
      createMany: async ({ data }: any) => {
        let count = 0;
        for (const row of data) {
          if (state.unlocks.some((u) => u.userId === row.userId && u.achievementId === row.achievementId)) continue;
          state.unlocks.push(row);
          count++;
        }
        return { count };
      },
      count: async ({ where }: any) => state.unlocks.filter((u) => u.userId === where.userId && where.achievementId.in.includes(u.achievementId)).length,
    },
  };
  let calls = 0;
  const wrap = (obj: any, path = '') => {
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === 'function') {
        const fn = obj[key];
        const name = path + key;
        obj[key] = (...args: any[]) => { calls++; log.push(name); return fn(...args); };
      } else wrap(obj[key], `${path}${key}.`);
    }
  };
  wrap(prisma);
  const steam = { ownedGames: jest.fn(), achievements: jest.fn(), playerAchievements: jest.fn() };
  return { service: new SteamSyncService(prisma, steam as any), prisma, state, steam, queryRaw, log, calls: () => calls };
}

const owned = (...names: string[]) => names.map((name, i) => ({ appId: 100 + i, name }));

describe('SteamSyncService.syncLibrary', () => {
  it('sem steamId vira steam_not_linked e não chama a Steam', async () => {
    const { service, steam } = setup({ steamId: null });
    await expect(service.syncLibrary('u1')).rejects.toMatchObject({ response: { code: 'steam_not_linked', message: 'Vincule sua conta Steam primeiro.' } });
    await expect(service.syncLibrary('u1')).rejects.toBeInstanceOf(ConflictException);
    expect(steam.ownedGames).not.toHaveBeenCalled();
  });

  it('cria catálogo e jogos PC e é idempotente', async () => {
    const { service, steam, state } = setup();
    steam.ownedGames.mockResolvedValue(owned('Hades', 'Celeste'));
    expect(await service.syncLibrary('u1')).toEqual({ imported: 2, alreadyInLibrary: 0 });
    expect(state.catalog.map((c) => c.coverUrl)).toContain('https://cdn.cloudflare.steamstatic.com/steam/apps/100/header.jpg');
    expect(state.platforms).toEqual([expect.objectContaining({ name: 'PC' })]);
    expect(state.user.steamSyncedAt).toBeInstanceOf(Date);
    expect(await service.syncLibrary('u1')).toEqual({ imported: 0, alreadyInLibrary: 2 });
    expect(state.catalog).toHaveLength(2);
    expect(state.games).toHaveLength(2);
    expect(state.games[0]).toMatchObject({ title: 'Hades', status: null });
  });

  it('biblioteca vazia só atualiza steamSyncedAt', async () => {
    const { service, steam, state } = setup();
    steam.ownedGames.mockResolvedValue([]);
    expect(await service.syncLibrary('u1')).toEqual({ imported: 0, alreadyInLibrary: 0 });
    expect(state.user.steamSyncedAt).toBeInstanceOf(Date);
  });

  it('reivindica catálogo sem steamAppId com título em outra caixa', async () => {
    const { service, steam, state } = setup({ catalog: [{ id: 'c0', title: 'hades' }] });
    steam.ownedGames.mockResolvedValue(owned('Hades'));
    expect(await service.syncLibrary('u1')).toEqual({ imported: 1, alreadyInLibrary: 0 });
    expect(state.catalog).toHaveLength(1);
    expect(state.catalog[0]).toMatchObject({ id: 'c0', steamAppId: 100 });
    expect(state.games[0].catalogGameId).toBe('c0');
  });

  it('título ocupado por outro catálogo vira "Título (appId)"', async () => {
    const { service, steam, state } = setup({ catalog: [{ id: 'c0', title: 'Hades', steamAppId: 999 }] });
    steam.ownedGames.mockResolvedValue(owned('Hades'));
    expect(await service.syncLibrary('u1')).toEqual({ imported: 1, alreadyInLibrary: 0 });
    expect(state.catalog.map((c) => c.title).sort((a, b) => a.localeCompare(b))).toEqual(['Hades', 'Hades (100)']);
    expect(state.games[0].title).toBe('Hades (100)');
  });

  it('jogo manual de mesmo título na plataforma PC é vinculado, não duplicado', async () => {
    const { service, steam, state } = setup({ games: [{ id: 'm1', title: 'Hades', platformId: 1 }] });
    state.platforms.push({ id: 1, name: 'PC' });
    steam.ownedGames.mockResolvedValue(owned('hades'));
    expect(await service.syncLibrary('u1')).toEqual({ imported: 0, alreadyInLibrary: 1 });
    expect(state.games).toHaveLength(1);
    expect(state.games[0]).toMatchObject({ id: 'm1', title: 'Hades', catalogGameId: state.catalog[0].id });
  });

  it('não altera status, nota e favorito de jogo existente', async () => {
    const { service, steam, state } = setup({ catalog: [{ id: 'c0', title: 'Hades', steamAppId: 100 }],
      games: [{ id: 'g0', title: 'Hades', platformId: 1, catalogGameId: 'c0', status: 'COMPLETED', rating: 9, favorite: true }] });
    state.platforms.push({ id: 1, name: 'PC' });
    steam.ownedGames.mockResolvedValue(owned('Hades'));
    expect(await service.syncLibrary('u1')).toEqual({ imported: 0, alreadyInLibrary: 1 });
    expect(state.games[0]).toMatchObject({ status: 'COMPLETED', rating: 9, favorite: true });
  });

  it('1.500 jogos usam poucas chamadas ao Prisma', async () => {
    const { service, steam, calls } = setup();
    steam.ownedGames.mockResolvedValue(owned(...Array.from({ length: 1500 }, (_, i) => `Jogo ${i}`)));
    expect(await service.syncLibrary('u1')).toEqual({ imported: 1500, alreadyInLibrary: 0 });
    expect(calls()).toBeLessThanOrEqual(16); // 14 com 2 lotes de createMany em catálogo e em jogos
  });

  it('2.500 jogos novos geram game.createMany em 3 lotes de até 1.000 linhas', async () => {
    const { service, steam, prisma } = setup();
    steam.ownedGames.mockResolvedValue(owned(...Array.from({ length: 2500 }, (_, i) => `Jogo ${i}`)));
    const gameMany = jest.spyOn(prisma.game, 'createMany');
    const catalogMany = jest.spyOn(prisma.catalogGame, 'createMany');
    expect(await service.syncLibrary('u1')).toEqual({ imported: 2500, alreadyInLibrary: 0 });
    expect(gameMany.mock.calls.map(([arg]: any) => arg.data.length)).toEqual([1000, 1000, 500]);
    expect(catalogMany.mock.calls.map(([arg]: any) => arg.data.length)).toEqual([1000, 1000, 500]);
  });

  it('trava a linha do usuário (FOR UPDATE) antes de qualquer outra consulta da transação', async () => {
    const { service, steam, queryRaw, log } = setup();
    steam.ownedGames.mockResolvedValue(owned('Hades'));
    await service.syncLibrary('u1');
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect((queryRaw.mock.calls[0] as any[])[0].join(' ')).toContain('FOR UPDATE');
    expect(log[log.indexOf('$transaction') + 1]).toBe('$queryRaw');
  });

  it('colisão de título com outro usuário sincronizando: segunda rodada cria "Nome (appId)"', async () => {
    const { service, steam, state, prisma } = setup();
    steam.ownedGames.mockResolvedValue(owned('Hades', 'Celeste'));
    const real = prisma.catalogGame.createMany;
    let first = true;
    prisma.catalogGame.createMany = async (args: any) => {
      if (first) {
        first = false;
        // Outra sincronização gravou "Hades" (outro appId) no meio do caminho: a linha colide e é ignorada.
        state.catalog.push({ id: 'cx', title: 'Hades', steamAppId: 999, developer: null, genre: null, igdbId: null, coverUrl: null });
      }
      return real(args);
    };
    expect(await service.syncLibrary('u1')).toEqual({ imported: 2, alreadyInLibrary: 0 });
    expect(state.catalog.map((c) => c.title).sort((a, b) => a.localeCompare(b))).toEqual(['Celeste', 'Hades', 'Hades (100)']);
  });

  it('o que ainda faltar depois da segunda rodada é ignorado sem quebrar', async () => {
    const { service, steam, state, prisma } = setup();
    steam.ownedGames.mockResolvedValue(owned('Hades', 'Celeste'));
    prisma.catalogGame.createMany = async ({ data }: any) => {
      for (const row of data.filter((r: any) => !r.title.startsWith('Hades'))) state.catalog.push({ id: `c${state.catalog.length}`, developer: null, genre: null, igdbId: null, ...row });
      return { count: 0 };
    };
    expect(await service.syncLibrary('u1')).toEqual({ imported: 1, alreadyInLibrary: 0 });
    expect(state.games.map((g) => g.title)).toEqual(['Celeste']);
  });

  it('jogo manual é casado pelo nome da Steam quando o título do catálogo virou "Nome (appId)"', async () => {
    const { service, steam, state } = setup({
      catalog: [{ id: 'c0', title: 'Hades (100)', steamAppId: 100 }],
      games: [{ id: 'm1', title: 'Hades', platformId: 1 }],
    });
    state.platforms.push({ id: 1, name: 'PC' });
    steam.ownedGames.mockResolvedValue(owned('Hades'));
    expect(await service.syncLibrary('u1')).toEqual({ imported: 0, alreadyInLibrary: 1 });
    expect(state.games).toHaveLength(1);
    expect(state.games[0]).toMatchObject({ id: 'm1', catalogGameId: 'c0' });
  });

  it('perfil privado em ownedGames não grava nada', async () => {
    const { service, steam, state, calls } = setup();
    steam.ownedGames.mockRejectedValue(new SteamProfilePrivateException());
    await expect(service.syncLibrary('u1')).rejects.toBeInstanceOf(SteamProfilePrivateException);
    expect(state.catalog).toHaveLength(0);
    expect(state.user.steamSyncedAt).toBeNull();
    expect(calls()).toBe(1); // só a leitura do steamId
  });
});

describe('SteamSyncService.syncAchievements', () => {
  const schema = ['A', 'B', 'C'].map((x) => ({ apiName: `API_${x}`, title: x, description: `desc ${x}` }));
  const when = new Date('2026-01-02T03:04:05Z');
  const player = [
    { apiName: 'API_A', achieved: true, unlockedAt: when },
    { apiName: 'API_B', achieved: true, unlockedAt: null },
    { apiName: 'API_C', achieved: false, unlockedAt: null },
  ];
  const withGame = () => setup({ catalog: [{ id: 'c0', title: 'Hades', steamAppId: 100 }], games: [{ id: 'g0', title: 'Hades', platformId: 1, catalogGameId: 'c0' }] });

  it('sem steamId vira steam_not_linked e não chama a Steam', async () => {
    const { service, steam } = setup({ steamId: null });
    await expect(service.syncAchievements('u1', 'g0')).rejects.toMatchObject({ response: { code: 'steam_not_linked' } });
    expect(steam.achievements).not.toHaveBeenCalled();
    expect(steam.playerAchievements).not.toHaveBeenCalled();
  });

  it('jogo de outra conta dá 404', async () => {
    const { service } = withGame();
    await expect(service.syncAchievements('u1', 'outro')).rejects.toThrow('Jogo não encontrado.');
  });

  it('jogo sem steamAppId devolve zeros sem chamar a Steam', async () => {
    const { service, steam } = setup({ catalog: [{ id: 'c0', title: 'X' }], games: [{ id: 'g0', title: 'X', platformId: 1, catalogGameId: 'c0' }] });
    expect(await service.syncAchievements('u1', 'g0')).toEqual({ total: 0, unlocked: 0, newlyUnlocked: 0 });
    expect(steam.achievements).not.toHaveBeenCalled();
    expect(steam.playerAchievements).not.toHaveBeenCalled();
  });

  it('3 no schema e 2 achieved dá {3,2,2}; a segunda execução não cria nada novo', async () => {
    const { service, steam, state } = withGame();
    steam.achievements.mockResolvedValue(schema);
    steam.playerAchievements.mockResolvedValue(player);
    expect(await service.syncAchievements('u1', 'g0')).toEqual({ total: 3, unlocked: 2, newlyUnlocked: 2 });
    expect(state.unlocks.find((u) => u.unlockedAt.getTime() === when.getTime())).toBeDefined();
    expect(await service.syncAchievements('u1', 'g0')).toEqual({ total: 3, unlocked: 2, newlyUnlocked: 0 });
    expect(state.achievements).toHaveLength(3);
  });

  it('conquista marcada à mão e bloqueada na Steam continua desbloqueada', async () => {
    const { service, steam, state } = withGame();
    steam.achievements.mockResolvedValue(schema);
    steam.playerAchievements.mockResolvedValue(player);
    await service.syncAchievements('u1', 'g0');
    const manual = state.achievements.find((a) => a.title === 'C');
    state.unlocks.push({ userId: 'u1', achievementId: manual.id, unlockedAt: new Date() });
    expect(await service.syncAchievements('u1', 'g0')).toEqual({ total: 3, unlocked: 3, newlyUnlocked: 0 });
    expect(state.unlocks).toHaveLength(3);
  });

  it('jogo sem estatísticas (lista vazia) devolve zeros sem erro', async () => {
    const { service, steam } = withGame();
    steam.achievements.mockResolvedValue([]);
    steam.playerAchievements.mockResolvedValue([]);
    expect(await service.syncAchievements('u1', 'g0')).toEqual({ total: 0, unlocked: 0, newlyUnlocked: 0 });
  });

  it('perfil privado nas conquistas sobe como está', async () => {
    const { service, steam } = withGame();
    steam.achievements.mockResolvedValue(schema);
    steam.playerAchievements.mockRejectedValue(new SteamProfilePrivateException());
    await expect(service.syncAchievements('u1', 'g0')).rejects.toBeInstanceOf(SteamProfilePrivateException);
  });
});
