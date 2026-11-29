import { SteamController } from './steam.controller';
import type { SteamLinkService } from './steam-link.service';
import type { SteamSyncService } from './steam-sync.service';
import type { PublicUser } from '../auth/auth.types';

const user = { id: 'user-1' } as PublicUser;

function setup() {
  const link = { startLink: jest.fn(), completeLink: jest.fn(), unlink: jest.fn(), status: jest.fn() };
  const sync = { syncLibrary: jest.fn(), syncAchievements: jest.fn() };
  const res = { redirect: jest.fn(), setHeader: jest.fn() };
  const controller = new SteamController(link as unknown as SteamLinkService, sync as unknown as SteamSyncService);
  return { controller, link, sync, res };
}

describe('SteamController', () => {
  it('callback vinculado redireciona para o app com status=linked, sem cache', async () => {
    const { controller, link, res } = setup();
    link.completeLink.mockResolvedValue({ status: 'linked' });
    await controller.callback({ state: 's' }, res as never);
    expect(link.completeLink).toHaveBeenCalledWith({ state: 's' });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.redirect).toHaveBeenCalledWith(302, 'gamelist://steam?status=linked');
  });

  it('callback com erro redireciona com o motivo', async () => {
    const { controller, link, res } = setup();
    link.completeLink.mockResolvedValue({ status: 'error', reason: 'steam_already_linked' });
    await controller.callback({}, res as never);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.redirect).toHaveBeenCalledWith(302, 'gamelist://steam?status=error&reason=steam_already_linked');
  });

  it('callback com completeLink lançando redireciona com steam_unavailable, sem cache', async () => {
    const { controller, link, res } = setup();
    link.completeLink.mockRejectedValue(new Error('banco fora'));
    await controller.callback({ state: 's' }, res as never);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.redirect).toHaveBeenCalledWith(302, 'gamelist://steam?status=error&reason=steam_unavailable');
  });

  it('link devolve a url do serviço para o usuário atual', async () => {
    const { controller, link } = setup();
    link.startLink.mockResolvedValue({ url: 'https://steam/x' });
    await expect(controller.link(user)).resolves.toEqual({ url: 'https://steam/x' });
    expect(link.startLink).toHaveBeenCalledWith('user-1');
  });

  it('sync repassa o id do usuário atual', async () => {
    const { controller, sync } = setup();
    sync.syncLibrary.mockResolvedValue({ imported: 1, alreadyInLibrary: 0 });
    await expect(controller.sync(user)).resolves.toEqual({ imported: 1, alreadyInLibrary: 0 });
    expect(sync.syncLibrary).toHaveBeenCalledWith('user-1');
  });

  it('unlink, status e steam-sync de jogo repassam o usuário', async () => {
    const { controller, link, sync } = setup();
    await controller.unlink(user);
    await controller.status(user);
    await controller.syncGame(user, 'game-1');
    expect(link.unlink).toHaveBeenCalledWith('user-1');
    expect(link.status).toHaveBeenCalledWith('user-1');
    expect(sync.syncAchievements).toHaveBeenCalledWith('user-1', 'game-1');
  });
});
