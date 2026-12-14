import { Injectable } from '@nestjs/common';
import { Peers } from './http';

export interface IdUser {
  id: string;
  name: string;
  email?: string | null;
}

/** Tunako ID (openapi/id.yaml): the members of the groups that give the accountant and finance roles, a user's address. */
@Injectable()
export class IdClient {
  constructor(private readonly peers: Peers) {}

  /** `urn:tunako:acme:id:team:sales` gives `sales`. Null when ID does not answer: the caller does not change roles. */
  async teamMembers(teamUrn: string): Promise<IdUser[] | null> {
    try {
      return await this.peers.json<IdUser[]>(
        'id',
        'GET',
        `/api/teams/${encodeURIComponent(teamUrn.split(':').at(-1) ?? '')}/members`,
      );
    } catch {
      return null;
    }
  }

  async user(id: string): Promise<IdUser | null> {
    try {
      return await this.peers.json<IdUser>('id', 'GET', `/api/users/${encodeURIComponent(id)}`);
    } catch {
      return null;
    }
  }
}
