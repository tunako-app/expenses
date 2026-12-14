import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { OpenFgaClient } from '@openfga/sdk';
import type { AppId } from '@tunako/contracts';
import {
  buildEvent,
  Db,
  type EventType,
  Fga,
  Nats,
  subjectForType,
  TUNAKO_CONFIG,
  type TunakoConfig,
  TunakoModule,
  type Tuple,
} from '@tunako/nest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';
import { ExpensesCards } from '../src/cards';
import { Clock } from '../src/clock';
import { INBOUND_DURABLE } from '../src/consumers';
import { ExpensesModule } from '../src/expenses.module';

// Real PostgreSQL, NATS JetStream and OpenFGA (the platform stack). A test owns what it creates: a database, a
// stream, an OpenFGA store, thrown away at the end. Drive, People, ID, Mail and Invoicerr are small fakes here.
const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5132/postgres';
const FGA_URL = process.env.TEST_OPENFGA_URL ?? 'http://127.0.0.1:5180';
const PLATFORM = [
  process.env.PLATFORM_DIR,
  join(__dirname, '../../platform'),
  join(__dirname, '../platform'),
].find((d): d is string => !!d && existsSync(join(d, 'stack/openfga/model.json')));
if (!PLATFORM)
  throw new Error('the platform checkout (stack/openfga/model.json) was not found: set PLATFORM_DIR');
const MODEL = JSON.parse(readFileSync(join(PLATFORM, 'stack/openfga/model.json'), 'utf8'), (_k, v) =>
  v === null ? undefined : v,
);

export const ALL_APPS: AppId[] = [
  'id',
  'home',
  'people',
  'drive',
  'mail',
  'chat',
  'notes',
  'tasks',
  'expenses',
  'crm',
  'sign',
  'vault',
  'devices',
];

export const waitFor = async (cond: () => Promise<boolean> | boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('waitFor timed out');
};

export interface Reply<T = any> {
  status: number;
  body: T;
  headers: Headers;
}
export type TestExpenses = Awaited<ReturnType<typeof startExpenses>>;

/** A tiny HTTP server: `handle` answers every request; `offline` drops connections. */
class Fake {
  offline = false;
  calls: Array<{ method: string; path: string; headers: IncomingMessage['headers']; body: Buffer }> = [];
  readonly server: Server;
  url = '';

  constructor(
    private readonly handle: (
      req: { method: string; url: URL; body: Buffer; headers: IncomingMessage['headers'] },
      send: (code: number, body?: unknown, headers?: Record<string, string>) => void,
    ) => void,
  ) {
    this.server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      if (this.offline) return void req.socket.destroy();
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      const url = new URL(req.url ?? '/', 'http://x');
      this.calls.push({
        method: req.method ?? 'GET',
        path: url.pathname + url.search,
        headers: req.headers,
        body,
      });
      const send = (code: number, payload?: unknown, headers: Record<string, string> = {}) => {
        res.statusCode = code;
        for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
        if (payload === undefined) return void res.end();
        if (Buffer.isBuffer(payload)) return void res.end(payload);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(payload));
      };
      this.handle({ method: req.method ?? 'GET', url, body, headers: req.headers }, send);
    });
  }

  async listen(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  close = () => new Promise((r) => this.server.close(r));
}

/** The first file part of a multipart body, and its text fields. */
function multipart(body: Buffer, contentType: string) {
  const boundary = /boundary=(.+)$/.exec(contentType)?.[1] ?? '';
  const fields: Record<string, string> = {};
  let file: { name: string; bytes: Buffer } | null = null;
  for (const part of body.toString('latin1').split(`--${boundary}`)) {
    const [head, ...rest] = part.split('\r\n\r\n');
    if (!rest.length) continue;
    const content = rest.join('\r\n\r\n').replace(/\r\n$/, '');
    const name = /name="([^"]+)"/.exec(head)?.[1];
    const filename = /filename="([^"]*)"/.exec(head)?.[1];
    if (filename !== undefined) file = { name: filename, bytes: Buffer.from(content, 'latin1') };
    else if (name) fields[name] = content;
  }
  return { fields, file };
}

export async function startExpenses(opts: { apps?: AppId[] } = {}) {
  const id = randomBytes(4).toString('hex');
  const dbName = `expenses_test_${id}`;
  const storeName = `expenses-test-${id}`;
  process.env.EXPENSES_JOBS = 'off';
  process.env.EXPENSES_MAILER = 'off';
  process.env.EXPENSES_SERVICE_TOKEN = 'test-service-token';
  process.env.EXPENSES_SECRET_KEY = 'test-secret-key';
  process.env.EXPENSES_MAIL_FROM = 'notes-de-frais@acme.test';

  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const fgaAdmin = new OpenFgaClient({ apiUrl: FGA_URL });
  const storeId = (await fgaAdmin.createStore({ name: storeName })).id;
  await new OpenFgaClient({ apiUrl: FGA_URL, storeId }).writeAuthorizationModel(MODEL);

  // Tunako ID: a JWKS, the members of the groups, the accounts.
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alias: 'RS256', alg: 'RS256', use: 'sig' };
  const teams = new Map<string, Array<{ id: string; name: string }>>();
  const accounts = new Map<string, { id: string; name: string; email: string }>();
  const idFake = await new Fake(({ url }, send) => {
    if (url.pathname === '/jwks') return send(200, { keys: [jwk] });
    const m = /^\/api\/teams\/([^/]+)\/members$/.exec(url.pathname);
    if (m) return send(200, teams.get(m[1]) ?? []);
    const u = /^\/api\/users\/([^/]+)$/.exec(url.pathname);
    if (u) return accounts.get(u[1]) ? send(200, accounts.get(u[1])) : send(404);
    send(404);
  }).listen();

  // People: the employee records, by employee id.
  const employees = new Map<string, Record<string, unknown>>();
  const peopleFake = await new Fake(({ url }, send) => {
    const m = /^\/api\/employees\/([^/]+)$/.exec(url.pathname);
    if (m && employees.has(m[1])) return send(200, employees.get(m[1]));
    send(404);
  }).listen();

  // Drive: spaces, folders, uploads (bytes kept), downloads, trash, shares.
  const files = new Map<
    string,
    {
      id: string;
      urn: string;
      name: string;
      size: number;
      mimeType: string;
      bytes: Buffer;
      folderId: string;
      actAs: string | null;
    }
  >();
  const folders = new Map<string, { id: string; urn: string; name: string; parentId: string }>();
  const driveState = {
    trashed: [] as string[],
    shares: [] as Array<{ file: string; userId: string; actAs: string | null }>,
  };
  const driveFake = await new Fake(({ method, url, body, headers }, send) => {
    const actAs = (headers['x-tunako-act-as'] as string | undefined) ?? null;
    // Like the real Drive: the spaces are listed by `GET /api/folders` without a parent when acting for a user
    // (`/api/spaces` refuses `X-Tunako-Act-As`).
    if (url.pathname === '/api/spaces' && actAs)
      return send(403, { message: 'x-tunako-act-as is not accepted' });
    if (
      url.pathname === '/api/spaces' ||
      (url.pathname === '/api/folders' && method === 'GET' && !url.searchParams.get('parentId'))
    )
      return send(200, [
        {
          id: `space-personal-${actAs}`,
          urn: `urn:tunako:acme:drive:folder:space-personal-${actAs}`,
          name: 'Mon espace',
          spaceKind: 'personal',
        },
        {
          id: 'space-company',
          urn: 'urn:tunako:acme:drive:folder:space-company',
          name: 'Entreprise',
          spaceKind: 'company',
        },
      ]);
    if (url.pathname === '/api/folders' && method === 'GET')
      return send(
        200,
        [...folders.values()].filter((f) => f.parentId === url.searchParams.get('parentId')),
      );
    if (url.pathname === '/api/folders' && method === 'POST') {
      const b = JSON.parse(body.toString());
      const fid = `fo${folders.size + 1}`;
      const f = { id: fid, urn: `urn:tunako:acme:drive:folder:${fid}`, name: b.name, parentId: b.parentId };
      folders.set(fid, f);
      return send(201, f);
    }
    if (url.pathname === '/api/files/upload' && method === 'POST') {
      const { fields, file } = multipart(body, String(headers['content-type']));
      const fid = `fi${files.size + 1}`;
      const f = {
        id: fid,
        urn: `urn:tunako:acme:drive:file:${fid}`,
        name: fields.name ?? file?.name ?? 'file',
        size: file?.bytes.length ?? 0,
        mimeType: 'application/octet-stream',
        bytes: file?.bytes ?? Buffer.alloc(0),
        folderId: fields.folderId,
        actAs,
      };
      files.set(fid, f);
      return send(201, { ...f, bytes: undefined });
    }
    let m: RegExpExecArray | null;
    if ((m = /^\/api\/files\/([^/]+)\/download$/.exec(url.pathname)))
      return files.get(m[1]) ? send(200, files.get(m[1])?.bytes) : send(404);
    if ((m = /^\/api\/files\/([^/]+)\/shares$/.exec(url.pathname)) && method === 'POST') {
      driveState.shares.push({ file: m[1], userId: JSON.parse(body.toString()).userId, actAs });
      return send(204);
    }
    if ((m = /^\/api\/files\/([^/]+)$/.exec(url.pathname)) && method === 'DELETE') {
      driveState.trashed.push(m[1]);
      return send(204);
    }
    send(404);
  }).listen();

  // Mail: the transactional endpoint.
  const sentMails: any[] = [];
  const mailFake = await new Fake(({ url, body }, send) => {
    if (url.pathname === '/api/transactional') {
      sentMails.push(JSON.parse(body.toString()));
      return send(202, { id: `m${sentMails.length}`, status: 'queued' });
    }
    send(404);
  }).listen();

  // Invoicerr: customers, draft invoices, save-draft (the routes of its REST API).
  const invoicerr = {
    key: 'sk_live_fake',
    clients: [
      { id: 'cl1', name: 'Verdier Menuiseries' },
      { id: 'cl2', name: 'Atelier Morel' },
    ],
    drafts: new Map<string, { id: string; data: any }>(),
  };
  const invoicerrFake = await new Fake(({ method, url, body, headers }, send) => {
    if (headers['x-api-key'] !== invoicerr.key) return send(401, { message: 'Unauthorized' });
    if (url.pathname === '/api/clients' && method === 'GET') return send(200, { clients: invoicerr.clients });
    if (url.pathname === '/api/clients/search') {
      const q = (url.searchParams.get('query') ?? '').toLowerCase();
      return send(
        200,
        invoicerr.clients.filter((c) => c.name.toLowerCase().includes(q)),
      );
    }
    if (url.pathname === '/api/documents' && method === 'GET') {
      const client = url.searchParams.get('clientId');
      const items = [...invoicerr.drafts.values()].filter((d) => d.data.client === client);
      return send(200, { items, total: items.length, page: 1, pageSize: 1 });
    }
    if (url.pathname === '/api/documents/types/invoice/actions/save-draft' && method === 'POST') {
      const b = JSON.parse(body.toString());
      if (!invoicerr.clients.find((c) => c.id === b.data.client))
        return send(400, { message: 'unknown client' });
      const did = b.documentId ?? `inv${invoicerr.drafts.size + 1}`;
      invoicerr.drafts.set(did, { id: did, data: b.data });
      return send(200, { document: { id: did, status: 'draft', data: b.data } });
    }
    send(404);
  }).listen();

  process.env.APP_URL_ID = idFake.url;
  process.env.APP_URL_PEOPLE = peopleFake.url;
  process.env.APP_URL_DRIVE = driveFake.url;
  process.env.APP_URL_MAIL = mailFake.url;

  const module = await Test.createTestingModule({
    imports: [
      TunakoModule.forRoot({
        app: 'expenses',
        migrationsDir: join(__dirname, '..', 'migrations'),
        cards: ExpensesCards,
        config: {
          databaseUrl: ADMIN_URL.replace(/\/postgres$/, `/${dbName}`),
          natsStream: `TEST_${id}`,
          natsSubjectPrefix: `tunakotest${id}`,
          openfgaUrl: FGA_URL,
          openfgaStoreName: storeName,
          oidcJwksUrl: `${idFake.url}/jwks`,
          oidcIssuer: idFake.url,
          relay: false,
          enabledApps: opts.apps ?? ALL_APPS,
        },
      }),
      ExpensesModule,
    ],
  }).compile();
  const app: INestApplication = module.createNestApplication();
  app.setGlobalPrefix('api', { exclude: ['config.json'] });
  await app.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  const cfg = app.get<TunakoConfig>(TUNAKO_CONFIG);
  const db = app.get(Db);
  const nats = app.get(Nats);
  const fga = app.get(Fga);
  const clock = app.get(Clock);

  const token = (userId: string, claims: Record<string, unknown> = {}) =>
    new SignJWT({ name: userId, org: cfg.org, ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(cfg.oidcIssuer)
      .setAudience(cfg.oidcResource)
      .setSubject(userId)
      .setExpirationTime('10m')
      .sign(privateKey);

  async function call(
    user: string | null,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const h: Record<string, string> = { ...headers };
    if (user) h.Authorization = `Bearer ${await token(user)}`;
    let payload: string | FormData | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${url}${path}`, { method, headers: h, body: payload });
    const text = await res.text();
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { status: res.status, body: isJson && text ? JSON.parse(text) : text, headers: res.headers };
  }

  const org = `organization:${cfg.org}`;
  const t = {
    app,
    url,
    cfg,
    db,
    nats,
    fga,
    clock,
    token,
    call,
    org,
    drive: { files, folders, ...driveState, fake: driveFake },
    people: { employees, fake: peopleFake },
    id: { teams, accounts, fake: idFake },
    mail: { sent: sentMails, fake: mailFake },
    invoicerr: { ...invoicerr, fake: invoicerrFake, url: invoicerrFake.url },
    get: (user: string | null, path: string) => call(user, 'GET', path),
    post: (user: string | null, path: string, body?: unknown) => call(user, 'POST', path, body ?? {}),
    patch: (user: string | null, path: string, body: unknown) => call(user, 'PATCH', path, body),
    put: (user: string | null, path: string, body: unknown) => call(user, 'PUT', path, body),
    del: (user: string | null, path: string) => call(user, 'DELETE', path),
    grant: (tuples: Tuple[]) => fga.write(tuples),
    async seedOrg(
      members: string[],
      roles: { admin?: string[]; accountant?: string[]; finance?: string[] } = {},
    ) {
      const tuples: Tuple[] = members.map((u) => ({ user: `user:${u}`, relation: 'member', object: org }));
      for (const [role, users] of Object.entries(roles))
        for (const u of users ?? []) tuples.push({ user: `user:${u}`, relation: role, object: org });
      await fga.write(tuples);
    },
    async outbox(
      type?: string,
    ): Promise<Array<{ type: string; subject: string; data: any; actor: string; id: string }>> {
      const { rows } = await db.query<{ envelope: any }>('SELECT envelope FROM outbox ORDER BY seq');
      return rows
        .map((r) => ({
          type: r.envelope.type,
          subject: r.envelope.subject,
          data: r.envelope.data,
          actor: r.envelope.tunakoactor,
          id: r.envelope.id,
        }))
        .filter((e) => !type || e.type === type);
    },
    async publish(type: EventType, subject: string, data: unknown, actor = 'system') {
      const event = buildEvent({
        org: cfg.org,
        app: type.split('.')[2],
        type,
        subject,
        actor,
        data: data as never,
      });
      const { js } = await nats.ready();
      await js.publish(subjectForType(type, cfg.natsSubjectPrefix), JSON.stringify(event), {
        msgID: event.id,
      });
      return event;
    },
    async drained() {
      const { jsm } = await nats.ready();
      const last = (await jsm.streams.info(cfg.natsStream)).state.last_seq;
      await waitFor(async () => {
        const i = await jsm.consumers.info(cfg.natsStream, INBOUND_DURABLE);
        return i.num_pending === 0 && i.num_ack_pending === 0 && i.delivered.stream_seq >= last;
      });
    },
    /**
     * An arrival as People and ID publish it: the People record, the event, then the account. `manager` is another
     * user id; their employee record must be added first (hire the manager first).
     */
    async hire(userId: string, name: string, o: { manager?: string; endDate?: string } = {}) {
      const employeeId = `e-${userId}`;
      const employeeUrn = `urn:tunako:acme:people:employee:${employeeId}`;
      const record = {
        id: employeeId,
        urn: employeeUrn,
        name,
        status: 'active',
        userId,
        jobTitle: 'Conseiller',
        managerId: o.manager ? `e-${o.manager}` : null,
        startDate: '2026-01-01',
        endDate: o.endDate ?? null,
      };
      employees.set(employeeId, record);
      accounts.set(userId, { id: userId, name, email: `${userId}@acme.test` });
      await t.publish('app.tunako.people.employee.joined', employeeUrn, {
        employeeUrn,
        userId,
        name,
        jobTitle: 'Conseiller',
        teamUrn: null,
        managerId: o.manager ? `e-${o.manager}` : null,
        startDate: '2026-01-01',
        email: null,
        type: 'employee',
        refs: [],
      });
      await t.drained();
      await waitFor(
        async () => (await db.query('SELECT 1 FROM profiles WHERE user_id = $1', [userId])).rowCount === 1,
      );
      await fga.write([{ user: `user:${userId}`, relation: 'member', object: org }]);
      return employeeUrn;
    },
    async stop() {
      await app.close();
      await Promise.all([
        idFake.close(),
        peopleFake.close(),
        driveFake.close(),
        mailFake.close(),
        invoicerrFake.close(),
      ]);
      await new OpenFgaClient({ apiUrl: FGA_URL, storeId }).deleteStore();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await a.end();
    },
  };
  await t.seedOrg(['root'], { admin: ['root'] });
  return t;
}

/** A 1x1 PNG, enough for a receipt photo. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export function receiptForm(
  bytes: Buffer = PNG,
  name = 'recu.png',
  type = 'image/png',
  extra: Record<string, string> = {},
): FormData {
  const f = new FormData();
  f.set('file', new Blob([new Uint8Array(bytes)], { type }), name);
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
}
