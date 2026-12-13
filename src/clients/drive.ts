import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Peers } from './http';

export interface DriveFile {
  id: string;
  urn: string;
  name: string;
  size: number;
  mimeType: string;
}
export interface DriveFolder {
  id: string;
  urn: string;
  name: string;
}

/**
 * Drive's REST API (openapi/drive.yaml). Receipts and exports are stored there for the employee or the accounting
 * group: Expenses acts with its service account and `X-Tunako-Act-As`, so Drive checks the rights of the person.
 * Expenses keeps no bytes: a receipt is a file id and a URN.
 */
@Injectable()
export class Drive {
  constructor(
    private readonly peers: Peers,
    private readonly db: Db,
  ) {}

  /** The folder at `path` below the personal space of `userId` (or the company space), made when missing. */
  async ensurePath(actAs: string, root: 'personal' | 'company', names: string[]): Promise<DriveFolder> {
    const key = `${root}:${root === 'personal' ? actAs : ''}/${names.join('/')}`;
    const cached = await this.db.query<{ folder_id: string; urn: string }>(
      'SELECT folder_id, urn FROM drive_folders WHERE path = $1',
      [key],
    );
    if (cached.rows[0])
      return { id: cached.rows[0].folder_id, urn: cached.rows[0].urn, name: names.at(-1) ?? '' };
    // The spaces are `GET /api/folders` without a parent: `/api/spaces` does not take `X-Tunako-Act-As`.
    const spaces = await this.peers.json<Array<DriveFolder & { spaceKind?: string }>>(
      'drive',
      'GET',
      '/api/folders',
      {
        actAs,
      },
    );
    const space = spaces.find((s) => s.spaceKind === root);
    if (!space) throw new Error(`no ${root} space in Drive for ${actAs}`);
    let parent: DriveFolder = space;
    const walked: string[] = [];
    for (const name of names) {
      walked.push(name);
      const k = `${root}:${root === 'personal' ? actAs : ''}/${walked.join('/')}`;
      const have = await this.db.query<{ folder_id: string; urn: string }>(
        'SELECT folder_id, urn FROM drive_folders WHERE path = $1',
        [k],
      );
      if (have.rows[0]) {
        parent = { id: have.rows[0].folder_id, urn: have.rows[0].urn, name };
        continue;
      }
      const kids = await this.peers.json<DriveFolder[]>(
        'drive',
        'GET',
        `/api/folders?parentId=${encodeURIComponent(parent.id)}`,
        { actAs },
      );
      const found =
        kids.find((f) => f.name === name) ??
        (await this.peers.json<DriveFolder>('drive', 'POST', '/api/folders', {
          actAs,
          body: { name, parentId: parent.id },
        }));
      await this.db.query(
        'INSERT INTO drive_folders (path, folder_id, urn) VALUES ($1, $2, $3) ON CONFLICT (path) DO NOTHING',
        [k, found.id, found.urn],
      );
      parent = found;
    }
    return parent;
  }

  upload(actAs: string, folderId: string, name: string, mime: string, bytes: Buffer): Promise<DriveFile> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(bytes)], { type: mime }), name);
    form.set('name', name);
    form.set('folderId', folderId);
    return this.peers.json<DriveFile>('drive', 'POST', '/api/files/upload', { actAs, body: form });
  }

  async download(actAs: string, fileId: string): Promise<Buffer> {
    const res = await this.peers.request(
      'drive',
      'GET',
      `/api/files/${encodeURIComponent(fileId)}/download`,
      {
        actAs,
      },
    );
    return Buffer.from(await res.arrayBuffer());
  }

  /**
   * To the trash, restorable for the usual 30 days. Drive does not accept `X-Tunako-Act-As` on a delete (the
   * contract says so), so this is the service account's call: it works when the service account owns or may
   * delete the file; otherwise Drive refuses and the caller keeps the file (see the report: contract question).
   */
  trash(fileId: string): Promise<void> {
    return this.peers.json<void>('drive', 'DELETE', `/api/files/${encodeURIComponent(fileId)}`);
  }

  /**
   * Read access for a user (the approver when a report is submitted). Only the owner of a file shares it: Expenses
   * acts as the employee, and Drive lets a service account acting for a user give read access to a person, no more.
   */
  share(fileId: string, userId: string, ownerId: string): Promise<void> {
    return this.peers.json<void>('drive', 'POST', `/api/files/${encodeURIComponent(fileId)}/shares`, {
      actAs: ownerId,
      body: { userId, role: 'reader' },
    });
  }
}
