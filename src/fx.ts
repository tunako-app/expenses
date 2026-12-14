import { Injectable, Logger } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Audit } from './audit';
import { Settings } from './settings';
import { asBody, bad, isDay, missing, n, periodOf, str } from './util';

export interface FxRate {
  currency: string;
  base: string;
  date: string;
  rateDate?: string;
  rate: number;
  source: 'manual' | 'ecb';
}

const ECB_HIST = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml';

/** The reference rates: the admin's table, and the ECB's daily feed only when the setting says `ecb` (opt-in). */
@Injectable()
export class Fx {
  private readonly log = new Logger('Fx');
  private lastEcbFetch = 0;

  constructor(
    private readonly db: Db,
    private readonly settings: Settings,
    private readonly audit: Audit,
  ) {}

  /** The rate on `date` or the last one before it (a weekend), with its own day in `rateDate`. Null if none. */
  async rateOn(currency: string, date: string): Promise<FxRate | null> {
    const s = await this.settings.get();
    if (currency === s.baseCurrency)
      return { currency, base: s.baseCurrency, date, rate: 1, source: 'manual' };
    if (!s.currencies.includes(currency)) return null;
    if (s.fxSource === 'ecb') await this.refreshEcb(s.baseCurrency, s.currencies);
    const { rows } = await this.db.query<{ date: string; rate: string; source: 'manual' | 'ecb' }>(
      'SELECT date, rate, source FROM fx_rates WHERE currency = $1 AND date <= $2 ORDER BY date DESC LIMIT 1',
      [currency, date],
    );
    if (!rows[0]) return null;
    return {
      currency,
      base: s.baseCurrency,
      date,
      ...(rows[0].date !== date ? { rateDate: rows[0].date } : {}),
      rate: n(rows[0].rate),
      source: rows[0].source,
    };
  }

  async list(opts: { currency?: string; from?: string; to?: string }): Promise<FxRate[]> {
    const s = await this.settings.get();
    const where: string[] = [];
    const vals: unknown[] = [];
    for (const [col, op, v] of [
      ['currency', '=', opts.currency],
      ['date', '>=', opts.from],
      ['date', '<=', opts.to],
    ] as const) {
      if (!v) continue;
      vals.push(v);
      where.push(`${col} ${op} $${vals.length}`);
    }
    const { rows } = await this.db.query<{
      currency: string;
      date: string;
      rate: string;
      source: 'manual' | 'ecb';
    }>(
      `SELECT * FROM fx_rates ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY date DESC, currency LIMIT 1000`,
      vals,
    );
    return rows.map((r) => ({
      currency: r.currency,
      base: s.baseCurrency,
      date: r.date,
      rate: n(r.rate),
      source: r.source,
    }));
  }

  async put(actorId: string, raw: unknown): Promise<FxRate[]> {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 400)
      bad('an array of 1 to 400 rates is expected');
    const s = await this.settings.get();
    const out: FxRate[] = [];
    await this.db.tx(async (tx) => {
      for (const item of raw) {
        const b = asBody(item);
        const currency = str(b, 'currency', true) as string;
        const date = b.date;
        const rate = b.rate;
        if (!s.currencies.includes(currency)) bad(`${currency} is not an accepted currency`);
        if (!isDay(date)) bad('date must be a day');
        if (typeof rate !== 'number' || !(rate > 0)) bad('rate must be above 0');
        const closed = await tx.query('SELECT 1 FROM periods WHERE period = $1', [periodOf(date)]);
        if (closed.rowCount) bad(`${date} is in a closed period`);
        await tx.query(
          `INSERT INTO fx_rates (currency, date, rate, source) VALUES ($1, $2, $3, 'manual')
           ON CONFLICT (currency, date) DO UPDATE SET rate = EXCLUDED.rate, source = 'manual'`,
          [currency, date, rate],
        );
        out.push({ currency, base: s.baseCurrency, date, rate, source: 'manual' });
      }
      await this.audit.log(tx, 'fx.changed', actorId, null, { count: out.length });
    });
    return out;
  }

  /** Not-found helper for the public endpoint: 404 for a currency not accepted or no rate on or before the day. */
  async require(currency: string, date: string): Promise<FxRate> {
    return (await this.rateOn(currency, date)) ?? missing('no rate for that currency and day');
  }

  /**
   * The European Central Bank's reference rates of the last 90 days (units of currency per euro), stored as
   * `1 / value` so a rate always reads "units of the base currency for one unit of the currency". Only with an
   * euro base, at most once an hour, and a failure is silent: the table already holds what was fetched before.
   */
  private async refreshEcb(base: string, currencies: string[]): Promise<void> {
    if (base !== 'EUR' || Date.now() - this.lastEcbFetch < 3_600_000) return;
    this.lastEcbFetch = Date.now();
    try {
      const xml = await (await fetch(ECB_HIST, { signal: AbortSignal.timeout(10_000) })).text();
      for (const day of xml.matchAll(/<Cube time="(\d{4}-\d{2}-\d{2})">([\s\S]*?)<\/Cube>/g))
        for (const c of day[2].matchAll(/currency="([A-Z]{3})" rate="([\d.]+)"/g))
          if (currencies.includes(c[1]))
            await this.db.query(
              `INSERT INTO fx_rates (currency, date, rate, source) VALUES ($1, $2, $3, 'ecb')
               ON CONFLICT (currency, date) DO NOTHING`,
              [c[1], day[1], 1 / Number(c[2])],
            );
    } catch (err) {
      this.log.warn(`ECB feed not fetched: ${(err as Error).message}`);
    }
  }
}
