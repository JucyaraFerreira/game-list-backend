import { CatalogService } from './catalog.service';

const txWith = (overrides: Record<string, unknown> = {}) => ({
  catalogGame: {
    findUnique: jest.fn().mockResolvedValue(null),
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue({ id: 'new' }),
    update: jest.fn(),
    ...overrides,
  },
  achievement: { createMany: jest.fn() },
});

const service = (tx: any, igdbGame: any) =>
  new CatalogService(
    { $transaction: (fn: any) => fn(tx) } as any,
    { findOne: async () => igdbGame } as any,
    { achievements: async () => [] } as any,
  );

describe('CatalogService importFromIgdb', () => {
  it('grava o steamAppId do jogo', async () => {
    const game = { igdbId: 7, title: 'Hades', developer: null, genre: 'Action', coverUrl: null, steamAppId: 1145360 };
    const tx = txWith();
    await service(tx, game).importFromIgdb(7);
    expect(tx.catalogGame.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ steamAppId: 1145360 }) }),
    );
  });

  it('jogo sem steamAppId não envia o campo', async () => {
    const game = { igdbId: 7, title: 'Hades', developer: null, genre: null, coverUrl: null, steamAppId: null };
    const tx = txWith();
    await service(tx, game).importFromIgdb(7);
    const callArg = tx.catalogGame.create.mock.calls[0][0];
    expect(callArg.data.steamAppId).toBeUndefined();
  });

  it('reimportar um jogo que já existe também grava o steamAppId', async () => {
    const game = { igdbId: 7, title: 'Hades', developer: null, genre: null, coverUrl: null, steamAppId: 1145360 };
    const tx = txWith({ findUnique: jest.fn().mockResolvedValue({ id: 'c1' }), update: jest.fn().mockResolvedValue({ id: 'c1' }) });
    await service(tx, game).importFromIgdb(7);
    expect(tx.catalogGame.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ steamAppId: 1145360 }) }),
    );
  });
});

describe('CatalogService importFromIgdb com linha da Steam', () => {
  const game = { igdbId: 7, title: 'Hades', developer: null, genre: null, coverUrl: null, steamAppId: 1145360 };
  const byKey = (rows: { igdbId?: any; steamAppId?: any }) =>
    jest.fn().mockImplementation(async ({ where }: any) => {
      if ('igdbId' in where) return rows.igdbId ?? null;
      if ('steamAppId' in where) return rows.steamAppId ?? null;
      return null;
    });

  it('reivindica a linha criada pela Steam (igdbId nulo) pelo steamAppId em vez de criar', async () => {
    const tx = txWith({
      findUnique: byKey({ steamAppId: { id: 's1', igdbId: null } }),
      update: jest.fn().mockResolvedValue({ id: 's1' }),
    });
    await service(tx, game).importFromIgdb(7);
    expect(tx.catalogGame.create).not.toHaveBeenCalled();
    expect(tx.catalogGame.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's1' }, data: expect.objectContaining({ igdbId: 7, steamAppId: 1145360 }) }),
    );
  });

  it('linha com o steamAppId de outro igdbId não é reivindicada e o create sai sem steamAppId', async () => {
    const tx = txWith({ findUnique: byKey({ steamAppId: { id: 's1', igdbId: 99 } }) });
    await service(tx, game).importFromIgdb(7);
    expect(tx.catalogGame.update).not.toHaveBeenCalled();
    expect(tx.catalogGame.create.mock.calls[0][0].data.steamAppId).toBeUndefined();
  });
});
