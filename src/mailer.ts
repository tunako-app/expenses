import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Apps, Db, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { Peers } from './clients/http';
import { IdClient } from './clients/id';
import { newId, type Queryable } from './util';

export interface MailJob {
  to: string; // a user id
  subject: string;
  text: string;
  source: { urn: string };
}

/**
 * Confirmation mails (approval, refusal, complement: O-136, T-073). They go through Mail's `POST /api/transactional`,
 * queued with the change that causes them (same transaction) and sent by a small worker, so a Mail that is down
 * delays the mail and never the approval. `idempotencyKey` makes a retry send once. Without Mail enabled, or without
 * EXPENSES_MAIL_FROM, the queue stays empty: the field disappears, nothing is faked.
 */
@Injectable()
export class Mailer implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Mailer');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: Db,
    private readonly apps: Apps,
    private readonly peers: Peers,
    private readonly ids: IdClient,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  onModuleInit(): void {
    if (this.cfg.relay && process.env.EXPENSES_MAILER !== 'off')
      this.timer = setInterval(() => void this.flush(), 5000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  enabled = () => this.apps.isEnabled('mail') && !!process.env.EXPENSES_MAIL_FROM;

  async enqueue(q: Queryable, key: string, job: MailJob): Promise<void> {
    if (!this.enabled()) return;
    await q.query(
      'INSERT INTO mail_queue (id, idempotency_key, payload) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [newId(), key, JSON.stringify(job)],
    );
  }

  /** Sends what waits, oldest first, at most 20 a round; a failure is kept and retried (10 attempts). */
  async flush(): Promise<number> {
    const { rows } = await this.db.query<{
      id: string;
      idempotency_key: string;
      payload: MailJob;
      attempts: number;
    }>(
      'SELECT id, idempotency_key, payload, attempts FROM mail_queue WHERE sent_at IS NULL AND attempts < 10 ORDER BY created_at LIMIT 20',
    );
    let sent = 0;
    for (const m of rows) {
      try {
        const user = await this.ids.user(m.payload.to);
        if (!user?.email) throw new Error('no address for the recipient');
        await this.peers.json('mail', 'POST', '/api/transactional', {
          body: {
            from: process.env.EXPENSES_MAIL_FROM,
            to: [{ address: user.email, name: user.name }],
            subject: m.payload.subject,
            text: m.payload.text,
            source: { app: 'expenses', urn: m.payload.source.urn },
            idempotencyKey: m.idempotency_key,
          },
        });
        await this.db.query('UPDATE mail_queue SET sent_at = now() WHERE id = $1', [m.id]);
        sent++;
      } catch (err) {
        this.log.warn(`mail ${m.idempotency_key} not sent: ${(err as Error).message}`);
        await this.db.query('UPDATE mail_queue SET attempts = attempts + 1, last_error = $2 WHERE id = $1', [
          m.id,
          (err as Error).message,
        ]);
      }
    }
    return sent;
  }
}
