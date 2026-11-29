import { ServiceUnavailableException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '../generated/prisma/client';
import { SteamLinkService } from './steam-link.service';

const API = 'https://api.example.com';
const SECRET = 'segredo-de-teste';
const STEAM_ID = '76561198000000000';
const OP = 'https://steamcommunity.com/openid/login';
const jwt = new JwtService({});

const setup = (values: Record<string, string> = { PUBLIC_API_URL: API, JWT_SECRET: SECRET }) => {
  const prisma = { user: { findUnique: jest.fn().mockResolvedValue(null), update: jest.fn().mockResolvedValue({}) } };
  const config = { get: (key: string, fallback = '') => values[key] ?? fallback } as any;
  return { prisma, service: new SteamLinkService(prisma as any, config, jwt) };
};

const stateOf = async (service: SteamLinkService) => {
  const { url } = await service.startLink('u1');
  return new URL(url).searchParams.get('openid.return_to')!.split('state=')[1];
};

const callback = (state: string, over: Record<string, unknown> = {}) => ({
  state,
  'openid.ns': 'http://specs.openid.net/auth/2.0',
  'openid.mode': 'id_res',
  'openid.op_endpoint': OP,
  'openid.claimed_id': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
  'openid.identity': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
  'openid.return_to': `${API}/steam/callback?state=${state}`,
  'openid.sig': 'sig',
  ...over,
});

const reply = (text: string) => ({ ok: true, text: async () => text }) as Response;

describe('SteamLinkService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('startLink monta a URL do OpenID', async () => {
    const { service } = setup();
    const url = new URL((await service.startLink('u1')).url);
    const p = url.searchParams;
    expect(`${url.origin}${url.pathname}`).toBe(OP);
    expect(p.get('openid.ns')).toBe('http://specs.openid.net/auth/2.0');
    expect(p.get('openid.mode')).toBe('checkid_setup');
    expect(p.get('openid.identity')).toBe('http://specs.openid.net/auth/2.0/identifier_select');
    expect(p.get('openid.claimed_id')).toBe('http://specs.openid.net/auth/2.0/identifier_select');
    expect(p.get('openid.realm')).toBe(API);
    expect(p.get('openid.return_to')).toMatch(new RegExp(`^${API}/steam/callback\\?state=[\\w-]+\\.[\\w-]+\\.[\\w-]+$`));
  });

  it('startLink falha sem PUBLIC_API_URL https', async () => {
    await expect(setup({ JWT_SECRET: SECRET }).service.startLink('u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(setup({ PUBLIC_API_URL: 'http://x.com', JWT_SECRET: SECRET, NODE_ENV: 'production' }).service.startLink('u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('PUBLIC_API_URL com barra final gera return_to com uma só barra e o callback valida', async () => {
    const { service, prisma } = setup({ PUBLIC_API_URL: `${API}/`, JWT_SECRET: SECRET });
    const { url } = await service.startLink('u1');
    const returnTo = new URL(url).searchParams.get('openid.return_to')!;
    expect(returnTo).toMatch(new RegExp(`^${API}/steam/callback\\?state=`));
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply('is_valid:true\n'));
    expect(await service.completeLink(callback(returnTo.split('state=')[1]))).toEqual({ status: 'linked' });
    expect(prisma.user.update).toHaveBeenCalled();
  });

  it("PUBLIC_API_URL 'https://' ou inválida: startLink dá 503 e completeLink dá invalid_response", async () => {
    for (const url of ['https://', 'https:///', 'nada']) {
      const { service } = setup({ PUBLIC_API_URL: url, JWT_SECRET: SECRET });
      await expect(service.startLink('u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(await service.completeLink({})).toEqual({ status: 'error', reason: 'invalid_response' });
    }
  });

  describe('base http (emulador Android)', () => {
    const HTTP = 'http://10.0.2.2:3000';

    it('fora de produção, startLink aceita http', async () => {
      const { service } = setup({ PUBLIC_API_URL: HTTP, JWT_SECRET: SECRET });
      const p = new URL((await service.startLink('u1')).url).searchParams;
      expect(p.get('openid.return_to')!.startsWith(`${HTTP}/steam/callback?state=`)).toBe(true);
      expect(p.get('openid.realm')).toBe(HTTP);
    });

    it('em produção, http dá 503', async () => {
      const { service } = setup({ PUBLIC_API_URL: HTTP, JWT_SECRET: SECRET, NODE_ENV: 'production' });
      await expect(service.startLink('u1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('fluxo feliz do completeLink com base http', async () => {
      const { service, prisma } = setup({ PUBLIC_API_URL: HTTP, JWT_SECRET: SECRET });
      const state = await stateOf(service);
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply('is_valid:true\n'));
      expect(await service.completeLink(callback(state, { 'openid.return_to': `${HTTP}/steam/callback?state=${state}` }))).toEqual({ status: 'linked' });
      expect(prisma.user.update).toHaveBeenCalled();
    });
  });

  it('fluxo feliz grava o vínculo e confirma na Steam', async () => {
    const { service, prisma } = setup();
    const state = await stateOf(service);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n'));
    expect(await service.completeLink(callback(state))).toEqual({ status: 'linked' });
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(OP);
    expect(init.method).toBe('POST');
    const body = new URLSearchParams(String(init.body));
    expect(body.get('openid.mode')).toBe('check_authentication');
    expect(body.get('openid.sig')).toBe('sig');
    expect(body.get('openid.claimed_id')).toContain(STEAM_ID);
    expect(body.has('state')).toBe(false);
    const { data, where } = prisma.user.update.mock.calls[0][0];
    expect(where).toEqual({ id: 'u1' });
    expect(data.steamId).toBe(STEAM_ID);
    expect(data.steamLinkedAt).toBeInstanceOf(Date);
    expect(data.steamSyncedAt).toBeNull();
  });

  it.each([
    ['outro host', 'https://evil.example/openid/id/76561198000000000'],
    ['16 dígitos', 'https://steamcommunity.com/openid/id/7656119800000000'],
  ])('claimed_id forjado (%s) é recusado sem chamar a Steam', async (_n, claimed) => {
    const { service, prisma } = setup();
    const state = await stateOf(service);
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    expect(await service.completeLink(callback(state, { 'openid.claimed_id': claimed }))).toEqual({ status: 'error', reason: 'invalid_response' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('is_valid:false é invalid_response', async () => {
    const { service, prisma } = setup();
    const state = await stateOf(service);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply('is_valid:false\n'));
    expect(await service.completeLink(callback(state))).toEqual({ status: 'error', reason: 'invalid_response' });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('state inválido, expirado, de outro propósito ou access token é invalid_state', async () => {
    const { service } = setup();
    const good = await stateOf(service);
    const derived = (await import('node:crypto')).createHmac('sha256', SECRET).update('steam-link-state').digest('hex');
    const sign = (payload: object, secret: string, expiresIn: any = '10m') => jwt.sign(payload, { secret, algorithm: 'HS256', expiresIn });
    const tokens = [
      good.slice(0, -2) + (good.endsWith('aa') ? 'bb' : 'aa'),
      sign({ sub: 'u1', purpose: 'steam-link' }, derived, '-10s'),
      sign({ sub: 'u1', purpose: 'outro' }, derived),
      sign({ sub: 'u1' }, SECRET),
      sign({ sub: 'u1', purpose: 'steam-link' }, SECRET),
      '',
    ];
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    for (const t of tokens) {
      expect(await service.completeLink(callback(t))).toEqual({ status: 'error', reason: 'invalid_state' });
    }
    expect(await service.completeLink({})).toEqual({ status: 'error', reason: 'invalid_state' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('return_to diferente do esperado é invalid_response', async () => {
    const { service } = setup();
    const state = await stateOf(service);
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    expect(await service.completeLink(callback(state, { 'openid.return_to': `${API}/steam/callback?state=outro` }))).toEqual({ status: 'error', reason: 'invalid_response' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('op_endpoint e mode inesperados são invalid_response', async () => {
    const { service } = setup();
    const state = await stateOf(service);
    for (const over of [{ 'openid.op_endpoint': 'https://evil.example/openid/login' }, { 'openid.mode': 'cancel' }]) {
      expect(await service.completeLink(callback(state, over))).toEqual({ status: 'error', reason: 'invalid_response' });
    }
  });

  it('SteamID já em outro usuário é steam_already_linked sem update', async () => {
    const { service, prisma } = setup();
    const state = await stateOf(service);
    prisma.user.findUnique.mockResolvedValue({ id: 'u2' });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply('is_valid:true\n'));
    expect(await service.completeLink(callback(state))).toEqual({ status: 'error', reason: 'steam_already_linked' });
    expect(prisma.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { steamId: STEAM_ID } }));
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('P2002 no update (corrida) é steam_already_linked', async () => {
    const { service, prisma } = setup();
    const state = await stateOf(service);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(reply('is_valid:true\n'));
    prisma.user.update.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }));
    expect(await service.completeLink(callback(state))).toEqual({ status: 'error', reason: 'steam_already_linked' });
  });

  it('valor repetido ou não-string em openid.* é invalid_response', async () => {
    const { service } = setup();
    const state = await stateOf(service);
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    for (const v of [['a', 'b'], 5, undefined]) {
      expect(await service.completeLink(callback(state, { 'openid.sig': v }))).toEqual({ status: 'error', reason: 'invalid_response' });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falha de rede ou timeout é steam_unavailable', async () => {
    const { service, prisma } = setup();
    const state = await stateOf(service);
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('timeout'));
    expect(await service.completeLink(callback(state))).toEqual({ status: 'error', reason: 'steam_unavailable' });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('HTTP 5xx na confirmação com a Steam é steam_unavailable', async () => {
    const { service, prisma } = setup();
    const state = await stateOf(service);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 503, text: async () => '' } as Response);
    expect(await service.completeLink(callback(state))).toEqual({ status: 'error', reason: 'steam_unavailable' });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('unlink zera os campos e status reflete o vínculo', async () => {
    const { service, prisma } = setup();
    await service.unlink('u1');
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { steamId: null, steamLinkedAt: null, steamSyncedAt: null } });
    prisma.user.findUnique.mockResolvedValue({ steamId: null, steamLinkedAt: null, steamSyncedAt: null });
    expect(await service.status('u1')).toEqual({ linked: false, steamId: null, linkedAt: null, syncedAt: null });
    const d = new Date();
    prisma.user.findUnique.mockResolvedValue({ steamId: STEAM_ID, steamLinkedAt: d, steamSyncedAt: null });
    expect(await service.status('u1')).toEqual({ linked: true, steamId: STEAM_ID, linkedAt: d, syncedAt: null });
  });
});
