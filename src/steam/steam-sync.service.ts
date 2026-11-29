import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SteamService } from '../catalog/steam.service';

const BATCH = 1000;
const batches = <T>(list: T[]) => Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));

@Injectable()
export class SteamSyncService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(SteamService) private readonly steam: SteamService,
  ) {}

  private async steamIdOf(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { steamId: true } });
    if (!user?.steamId) throw new ConflictException({ code: 'steam_not_linked', message: 'Vincule sua conta Steam primeiro.' });
    return user.steamId;
  }

  // Poucas consultas, qualquer que seja o tamanho da biblioteca; a trava da linha do usuário serializa dois syncs simultâneos.
  async syncLibrary(userId: string): Promise<{ imported: number; alreadyInLibrary: number }> {
    const steamId = await this.steamIdOf(userId);
    const list = await this.steam.ownedGames(steamId);
    const owned = [...new Map(list.map((game) => [game.appId, game])).values()];
    if (!owned.length) {
      await this.prisma.user.update({ where: { id: userId }, data: { steamSyncedAt: new Date() } });
      return { imported: 0, alreadyInLibrary: 0 };
    }
    const appIds = owned.map((game) => game.appId);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${userId} FOR UPDATE`;

      const byApp = new Map((await tx.catalogGame.findMany({ where: { steamAppId: { in: appIds } } })).map((c) => [c.steamAppId as number, c]));

      // shortcut: carrega todo o catálogo sem steamAppId para casar por título; trocar por consulta por título se passar de dezenas de milhares.
      let missing = owned.filter((game) => !byApp.has(game.appId));
      if (missing.length) {
        const unclaimed = new Map<string, { id: string }>();
        for (const c of await tx.catalogGame.findMany({ where: { steamAppId: null } })) unclaimed.set(c.title.toLowerCase(), c);
        for (const game of missing) {
          const claimed = unclaimed.get(game.name.toLowerCase());
          if (!claimed) continue;
          unclaimed.delete(game.name.toLowerCase());
          byApp.set(game.appId, await tx.catalogGame.update({ where: { id: claimed.id }, data: { steamAppId: game.appId } }));
        }
        missing = missing.filter((game) => !byApp.has(game.appId));
      }

      if (missing.length) {
        const taken = new Set((await tx.catalogGame.findMany({ select: { title: true } })).map((c) => c.title));
        const create = async (games: typeof missing, titleOf: (game: (typeof missing)[number]) => string) => {
          const data = games.map((game) => ({ steamAppId: game.appId, title: titleOf(game), coverUrl: `https://cdn.cloudflare.steamstatic.com/steam/apps/${game.appId}/header.jpg` }));
          for (const part of batches(data)) await tx.catalogGame.createMany({ data: part, skipDuplicates: true });
          for (const c of await tx.catalogGame.findMany({ where: { steamAppId: { in: games.map((game) => game.appId) } } })) byApp.set(c.steamAppId as number, c);
        };
        await create(missing, (game) => {
          const title = taken.has(game.name) ? `${game.name} (${game.appId})` : game.name;
          taken.add(title);
          return title;
        });
        // Colisão de título com outra sincronização simultânea: segunda rodada com "Nome (appId)"; o que ainda faltar é ignorado.
        missing = missing.filter((game) => !byApp.has(game.appId));
        if (missing.length) await create(missing, (game) => `${game.name} (${game.appId})`);
      }

      const nameOf = new Map(owned.map((game) => [game.appId, game.name.toLowerCase()]));
      const catalog = appIds.map((appId) => byApp.get(appId)).filter((c) => c !== undefined);
      const pc = await tx.platform.upsert({ where: { name: 'PC' }, update: {}, create: { name: 'PC' } });
      const existing = await tx.game.findMany({
        where: { userId, OR: [{ catalogGameId: { in: catalog.map((c) => c.id) } }, { platformId: pc.id, catalogGameId: null }] },
      });
      const linked = new Set(existing.map((g) => g.catalogGameId));
      const manual = new Map(existing.filter((g) => g.catalogGameId === null).map((g) => [g.title.toLowerCase(), g]));

      let alreadyInLibrary = 0;
      const toCreate: typeof catalog = [];
      for (const c of catalog) {
        // Casa pelo título do catálogo ou pelo nome da Steam (o título pode ter virado "Nome (appId)").
        const key = [c.title.toLowerCase(), nameOf.get(c.steamAppId as number)].find((k) => k && manual.has(k)) as string;
        if (linked.has(c.id)) alreadyInLibrary++;
        else if (key) {
          await tx.game.update({ where: { id: manual.get(key)!.id }, data: { catalogGameId: c.id } });
          manual.delete(key);
          alreadyInLibrary++;
        } else toCreate.push(c);
      }
      // shortcut: um update por jogo manual vinculado; são poucos na prática, trocar por UPDATE ... FROM em lote se virarem centenas.
      // Game não tem unique (userId, catalogGameId): sem duplicatas só graças à trava FOR UPDATE da linha do usuário acima.
      let imported = 0;
      for (const part of batches(toCreate)) {
        imported += (await tx.game.createMany({
          data: part.map((c) => ({ userId, platformId: pc.id, catalogGameId: c.id, title: c.title, developer: c.developer, genre: c.genre, coverUrl: c.coverUrl })),
        })).count;
      }

      await tx.user.update({ where: { id: userId }, data: { steamSyncedAt: new Date() } });
      return { imported, alreadyInLibrary };
    }, { timeout: 30_000, maxWait: 10_000 }); // o padrão de 5 s aborta a importação de bibliotecas grandes
  }

  // Nunca remove UserAchievement: conquista marcada à mão continua desbloqueada mesmo que a Steam diga o contrário.
  async syncAchievements(userId: string, gameId: string): Promise<{ total: number; unlocked: number; newlyUnlocked: number }> {
    const steamId = await this.steamIdOf(userId);
    const game = await this.prisma.game.findFirst({ where: { id: gameId, userId }, include: { catalogGame: true } });
    if (!game) throw new NotFoundException('Jogo não encontrado.');
    const appId = game.catalogGame?.steamAppId;
    if (!appId) return { total: 0, unlocked: 0, newlyUnlocked: 0 };

    const [schema, player] = await Promise.all([this.steam.achievements(appId), this.steam.playerAchievements(steamId, appId)]);
    const catalogGameId = game.catalogGame!.id;
    await this.prisma.achievement.createMany({
      data: schema.map((a) => ({ catalogGameId, title: a.title, description: a.description })),
      skipDuplicates: true,
    });
    const achievements = await this.prisma.achievement.findMany({ where: { catalogGameId }, select: { id: true, title: true } });
    const idByTitle = new Map(achievements.map((a) => [a.title, a.id]));
    const titleByApi = new Map(schema.map((a) => [a.apiName, a.title]));

    const data = player.flatMap((p) => {
      const achievementId = p.achieved ? idByTitle.get(titleByApi.get(p.apiName) ?? '') : undefined;
      return achievementId ? [{ userId, achievementId, unlockedAt: p.unlockedAt ?? new Date() }] : [];
    });
    const { count } = await this.prisma.userAchievement.createMany({ data, skipDuplicates: true });
    const unlocked = await this.prisma.userAchievement.count({ where: { userId, achievementId: { in: achievements.map((a) => a.id) } } });
    return { total: achievements.length, unlocked, newlyUnlocked: count };
  }
}
