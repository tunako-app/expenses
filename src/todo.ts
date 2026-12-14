import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Access } from './access';
import { Clock } from './clock';
import { euros } from './money';
import { Urns } from './urns';
import { n } from './util';

interface Item {
  urn: string;
  title: string;
  due: string | null;
  actions: Array<{
    id: string;
    label: string;
    method: 'POST';
    path: string;
    style?: 'primary' | 'neutral' | 'danger';
  }>;
}

/**
 * The shared "To do" contract (todo.yaml) for Home: reports waiting for the caller's approval (with an Approve
 * button: Refuse and complement need a reason, so they go through opening the report), the caller's own reports
 * that came back with a complement request, and for an accountant the approved reports whose reimbursement day has come.
 */
@Injectable()
export class Todo {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly urns: Urns,
    private readonly clock: Clock,
  ) {}

  async list(userId: string, limit: number): Promise<{ count: number; items: Item[] }> {
    const items: Array<Item & { at: string }> = [];
    const total = (r: { total: string }[]) => euros(n(r[0]?.total));
    const approvals = await this.db.query<{
      id: string;
      title: string;
      owner_name: string;
      submitted_at: Date;
      total: string;
    }>(
      `SELECT r.id, r.title, r.owner_name, r.submitted_at, coalesce(sum(e.amount_base), 0) AS total FROM reports r
         LEFT JOIN expenses e ON e.report_id = r.id WHERE r.state = 'submitted' AND r.approver_id = $1 GROUP BY r.id ORDER BY r.submitted_at`,
      [userId],
    );
    for (const r of approvals.rows)
      items.push({
        urn: this.urns.report(r.id),
        title: `Approuver la note « ${r.title} » de ${r.owner_name}, ${total([r])}`,
        due: null,
        at: r.submitted_at.toISOString(),
        actions: [
          {
            id: 'approve',
            label: 'Approuver',
            method: 'POST',
            path: `/api/reports/${r.id}/approve`,
            style: 'primary',
          },
        ],
      });
    const back = await this.db.query<{ id: string; title: string; reason: string | null; decided_at: Date }>(
      "SELECT id, title, reason, decided_at FROM reports WHERE owner_id = $1 AND state = 'changes_requested' ORDER BY decided_at",
      [userId],
    );
    for (const r of back.rows)
      items.push({
        urn: this.urns.report(r.id),
        title: `Compléter la note « ${r.title} »${r.reason ? ` : ${r.reason}` : ''}`,
        due: null,
        at: r.decided_at.toISOString(),
        actions: [],
      });
    if (await this.access.isAccountant(userId)) {
      const due = await this.db.query<{
        id: string;
        title: string;
        owner_name: string;
        planned: string;
        total: string;
      }>(
        `SELECT r.id, r.title, r.owner_name, r.planned_reimbursement_on AS planned,
                coalesce(sum(e.amount_base) FILTER (WHERE e.payment_means = 'employee_advance'), 0) AS total
           FROM reports r LEFT JOIN expenses e ON e.report_id = r.id
          WHERE r.state = 'approved' AND r.planned_reimbursement_on <= $1 GROUP BY r.id HAVING
                coalesce(sum(e.amount_base) FILTER (WHERE e.payment_means = 'employee_advance'), 0) > 0 ORDER BY r.planned_reimbursement_on`,
        [this.clock.today()],
      );
      for (const r of due.rows)
        items.push({
          urn: this.urns.report(r.id),
          title: `Rembourser ${r.owner_name} : « ${r.title} », ${total([r])}`,
          due: new Date(`${r.planned}T00:00:00Z`).toISOString(),
          at: r.planned,
          actions: [
            {
              id: 'reimburse',
              label: 'Marquer remboursée',
              method: 'POST',
              path: `/api/reports/${r.id}/reimburse`,
              style: 'neutral',
            },
          ],
        });
    }
    items.sort((a, b) => a.at.localeCompare(b.at));
    return { count: items.length, items: items.slice(0, limit).map(({ at: _at, ...i }) => i) };
  }
}
