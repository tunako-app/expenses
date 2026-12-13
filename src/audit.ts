import { Injectable } from '@nestjs/common';
import { newId, type Queryable } from './util';

/**
 * The two append-only records: the journal of the whole app (`audit`, read by accounting, finance and admins) and
 * the history of one report (`report_history`, read by whoever may view the report). Both are written in the
 * transaction of the change they describe, so there is never an action without its trace.
 */
@Injectable()
export class Audit {
  async log(
    q: Queryable,
    type: string,
    actorId: string,
    subject: string | null,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    await q.query('INSERT INTO audit (id, type, actor_id, subject, detail) VALUES ($1, $2, $3, $4, $5)', [
      newId(),
      type,
      actorId,
      subject,
      JSON.stringify(detail),
    ]);
  }

  async history(
    q: Queryable,
    reportId: string,
    type: string,
    actorId: string,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    await q.query(
      'INSERT INTO report_history (id, report_id, type, actor_id, detail) VALUES ($1, $2, $3, $4, $5)',
      [newId(), reportId, type, actorId, JSON.stringify(detail)],
    );
  }
}
