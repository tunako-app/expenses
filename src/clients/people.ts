import { Injectable } from '@nestjs/common';
import { Peers } from './http';

export interface PeopleEmployee {
  id: string;
  urn: string;
  name: string;
  status: string;
  userId?: string | null;
  jobTitle?: string;
  managerId?: string | null;
  startDate?: string;
  endDate?: string | null;
}

/** People's employee record (openapi/people.yaml): the manager of somebody, and the account behind an employee id. */
@Injectable()
export class People {
  constructor(private readonly peers: Peers) {}

  /** Null when People does not answer or does not know the employee: the caller keeps what it had. */
  async employee(id: string): Promise<PeopleEmployee | null> {
    try {
      return await this.peers.json<PeopleEmployee>(
        'people',
        'GET',
        `/api/employees/${encodeURIComponent(id)}`,
      );
    } catch {
      return null;
    }
  }
}
