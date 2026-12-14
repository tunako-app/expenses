import { Inject, Injectable, Logger } from '@nestjs/common';
import { type AppName } from '@tunako/contracts';
import { TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';

/** An answer other than 2xx, or no answer at all (`status` 503). */
export class UpstreamError extends Error {
  constructor(
    readonly app: string,
    readonly status: number,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
  }
}

/**
 * One small door to another app of the suite. Calls carry the token of an ID service account
 * (EXPENSES_SERVICE_TOKEN: the app roles `drive:act-as` and `mail:sender`, read access to People and ID), because
 * what Expenses does for the other apps is background work with nobody's own token: reading a receipt that
 * arrived minutes after the upload, telling a manager. Without the token those calls are refused, not faked.
 */
@Injectable()
export class Peers {
  private readonly log = new Logger('Peers');

  constructor(@Inject(TUNAKO_CONFIG) readonly cfg: TunakoConfig) {}

  get serviceAuth(): string | null {
    return process.env.EXPENSES_SERVICE_TOKEN ? `Bearer ${process.env.EXPENSES_SERVICE_TOKEN}` : null;
  }

  async request(
    app: AppName,
    method: string,
    path: string,
    opts: { body?: unknown; actAs?: string; headers?: Record<string, string>; auth?: string } = {},
  ): Promise<Response> {
    const auth = opts.auth ?? this.serviceAuth;
    if (!auth) throw new UpstreamError(app, 503, 'no EXPENSES_SERVICE_TOKEN: the service account is not set');
    const isForm = opts.body instanceof FormData;
    let res: Response;
    try {
      res = await fetch(`${this.cfg.appUrls[app].replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          Authorization: auth,
          ...(opts.actAs ? { 'X-Tunako-Act-As': opts.actAs } : {}),
          ...(opts.body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body:
          opts.body === undefined ? undefined : isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      this.log.warn(`${app} is not reachable: ${(err as Error).message}`);
      throw new UpstreamError(app, 503, `${app} is not reachable`);
    }
    if (!res.ok)
      throw new UpstreamError(app, res.status, `${app} answered ${res.status} on ${method} ${path}`);
    return res;
  }

  async json<T>(
    app: AppName,
    method: string,
    path: string,
    opts: Parameters<Peers['request']>[3] = {},
  ): Promise<T> {
    const res = await this.request(app, method, path, opts);
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
}
