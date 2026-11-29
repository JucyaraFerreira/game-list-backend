import { createHmac } from 'node:crypto';
import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const OPENID_URL = 'https://steamcommunity.com/openid/login';
const OPENID_NS = 'http://specs.openid.net/auth/2.0';
const SELECT = `${OPENID_NS}/identifier_select`;
const CLAIMED_ID = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;
const PURPOSE = 'steam-link';

export type LinkResult =
  | { status: 'linked' }
  | { status: 'error'; reason: 'invalid_state' | 'invalid_response' | 'steam_already_linked' | 'steam_unavailable' };

const fail = (reason: 'invalid_state' | 'invalid_response' | 'steam_already_linked' | 'steam_unavailable'): LinkResult => ({ status: 'error', reason });

@Injectable()
export class SteamLinkService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(JwtService) private readonly jwt: JwtService,
  ) {}

  // Segredo derivado: o state nunca valida como access token (assinado com JWT_SECRET puro).
  private stateSecret() {
    return createHmac('sha256', this.config.get<string>('JWT_SECRET', '')).update('steam-link-state').digest('hex');
  }

  private apiUrl() {
    const invalid = new ServiceUnavailableException('A URL pública da API não está configurada.');
    let url: URL;
    try { url = new URL(this.config.get<string>('PUBLIC_API_URL', '')); } catch { throw invalid; }
    // http só fora de produção (emulador Android usa http://10.0.2.2)
    const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && this.config.get<string>('NODE_ENV') !== 'production');
    if (!allowed || !url.host) throw invalid;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  }

  async startLink(userId: string): Promise<{ url: string }> {
    const base = this.apiUrl();
    const state = this.jwt.sign({ sub: userId, purpose: PURPOSE }, { secret: this.stateSecret(), algorithm: 'HS256', expiresIn: '10m' });
    const params = new URLSearchParams({
      'openid.ns': OPENID_NS,
      'openid.mode': 'checkid_setup',
      'openid.identity': SELECT,
      'openid.claimed_id': SELECT,
      'openid.realm': new URL(base).origin,
      'openid.return_to': `${base}/steam/callback?state=${state}`,
    });
    return { url: `${OPENID_URL}?${params}` };
  }

  async completeLink(query: Record<string, unknown>): Promise<LinkResult> {
    let base: string;
    try { base = this.apiUrl(); } catch { return fail('invalid_response'); }

    const state = query.state;
    let userId: string;
    try {
      if (typeof state !== 'string') return fail('invalid_state');
      const payload = await this.jwt.verifyAsync<{ sub?: string; purpose?: string }>(state, { secret: this.stateSecret(), algorithms: ['HS256'] });
      if (payload.purpose !== PURPOSE || !payload.sub) return fail('invalid_state');
      userId = payload.sub;
    } catch {
      return fail('invalid_state');
    }

    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (!key.startsWith('openid.')) continue;
      if (typeof value !== 'string') return fail('invalid_response');
      params.set(key, value);
    }
    const steamId = CLAIMED_ID.exec(params.get('openid.claimed_id') ?? '')?.[1];
    if (
      !steamId ||
      params.get('openid.mode') !== 'id_res' ||
      params.get('openid.op_endpoint') !== OPENID_URL ||
      params.get('openid.return_to') !== `${base}/steam/callback?state=${state}`
    ) return fail('invalid_response');

    params.set('openid.mode', 'check_authentication');
    let text: string;
    try {
      const response = await fetch(OPENID_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return fail('steam_unavailable');
      text = await response.text();
    } catch {
      return fail('steam_unavailable');
    }
    if (!text.split('\n').some((line) => line.trim() === 'is_valid:true')) return fail('invalid_response');

    const owner = await this.prisma.user.findUnique({ where: { steamId }, select: { id: true } });
    if (owner && owner.id !== userId) return fail('steam_already_linked');
    try {
      await this.prisma.user.update({ where: { id: userId }, data: { steamId, steamLinkedAt: new Date(), steamSyncedAt: null } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return fail('steam_already_linked');
      throw error;
    }
    return { status: 'linked' };
  }

  async unlink(userId: string): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { steamId: null, steamLinkedAt: null, steamSyncedAt: null } });
  }

  async status(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { steamId: true, steamLinkedAt: true, steamSyncedAt: true } });
    return { linked: !!user?.steamId, steamId: user?.steamId ?? null, linkedAt: user?.steamLinkedAt ?? null, syncedAt: user?.steamSyncedAt ?? null };
  }
}
