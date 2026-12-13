import { Injectable } from '@nestjs/common';
import { Db, Fga } from '@tunako/nest';
import { Access } from './access';
import { IdClient } from './clients/id';

export type Role = 'accountant' | 'finance';
const ROLES: Role[] = ['accountant', 'finance'];

/**
 * The accountant and finance roles come from ID groups that give `expenses:accountant` and `expenses:finance`
 * (`app.tunako.id.team.approles.changed`). We keep which groups give which role and who is in them, and write the
 * union to OpenFGA as tuples on the organization: taking somebody out of the group takes the right away.
 */
@Injectable()
export class Roles {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    private readonly access: Access,
    private readonly ids: IdClient,
  ) {}

  /** The roles a group gives, from the event: replaces what was recorded for the group, reads its members from ID. */
  async setTeamRoles(teamUrn: string, roles: Role[]): Promise<void> {
    await this.db.query('DELETE FROM role_teams WHERE team_urn = $1', [teamUrn]);
    for (const role of roles)
      await this.db.query('INSERT INTO role_teams (team_urn, role) VALUES ($1, $2)', [teamUrn, role]);
    if (roles.length) {
      const members = await this.ids.teamMembers(teamUrn);
      // ID not answering must not wipe the group: the next member event or the next boot heals it.
      if (members) {
        await this.db.query('DELETE FROM team_members WHERE team_urn = $1', [teamUrn]);
        for (const m of members)
          await this.db.query(
            'INSERT INTO team_members (team_urn, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [teamUrn, m.id],
          );
      }
    } else await this.db.query('DELETE FROM team_members WHERE team_urn = $1', [teamUrn]);
    await this.recompute();
  }

  async memberChanged(teamUrn: string, userId: string, added: boolean): Promise<void> {
    const { rowCount } = await this.db.query('SELECT 1 FROM role_teams WHERE team_urn = $1', [teamUrn]);
    if (!rowCount) return;
    if (added)
      await this.db.query(
        'INSERT INTO team_members (team_urn, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [teamUrn, userId],
      );
    else
      await this.db.query('DELETE FROM team_members WHERE team_urn = $1 AND user_id = $2', [teamUrn, userId]);
    await this.recompute();
  }

  /** Writes the difference between who should hold each role and who was last written. Idempotent. */
  async recompute(): Promise<void> {
    for (const role of ROLES) {
      const want = new Set(
        (
          await this.db.query<{ user_id: string }>(
            'SELECT DISTINCT m.user_id FROM team_members m JOIN role_teams t ON t.team_urn = m.team_urn WHERE t.role = $1',
            [role],
          )
        ).rows.map((r) => r.user_id),
      );
      const have = new Set(
        (
          await this.db.query<{ user_id: string }>('SELECT user_id FROM role_members WHERE role = $1', [role])
        ).rows.map((r) => r.user_id),
      );
      const tuple = (u: string) => ({ user: `user:${u}`, relation: role, object: this.access.org });
      const add = [...want].filter((u) => !have.has(u));
      const del = [...have].filter((u) => !want.has(u));
      await this.fga.write(add.map(tuple));
      await this.fga.delete(del.map(tuple));
      for (const u of add)
        await this.db.query(
          'INSERT INTO role_members (role, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [role, u],
        );
      for (const u of del)
        await this.db.query('DELETE FROM role_members WHERE role = $1 AND user_id = $2', [role, u]);
    }
  }

  /** `GET /api/admin/roles`: who holds which role and from which group. */
  async list() {
    const out = [];
    for (const role of ROLES) {
      const teams = (
        await this.db.query<{ team_urn: string }>('SELECT team_urn FROM role_teams WHERE role = $1', [role])
      ).rows;
      const members = (
        await this.db.query<{ user_id: string; name: string | null }>(
          'SELECT m.user_id, p.name FROM role_members m LEFT JOIN profiles p ON p.user_id = m.user_id WHERE m.role = $1 ORDER BY p.name, m.user_id',
          [role],
        )
      ).rows;
      out.push({
        role,
        teams: teams.map((t) => ({
          id: t.team_urn.split(':').at(-1) as string,
          name: t.team_urn.split(':').at(-1) as string,
        })),
        members: members.map((m) => ({ userId: m.user_id, name: m.name ?? m.user_id })),
      });
    }
    return out;
  }
}
