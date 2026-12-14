import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import type { QueryResult, QueryResultRow } from 'pg';

/** Anything that runs a query: the pool (`Db`) or the client of a transaction. */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
}

export const newId = (): string => randomUUID();

// ---- request validation: a few plain checks, no schema library ----

export function bad(message: string): never {
  throw new BadRequestException(message);
}
export function forbidden(message = 'not allowed'): never {
  throw new ForbiddenException(message);
}
export function missing(message = 'not found'): never {
  throw new NotFoundException(message);
}
export function conflict(message: string, extra: Record<string, unknown> = {}): never {
  throw new ConflictException({ statusCode: 409, message, code: message, ...extra });
}
/** An error with a status and a body of our own (`{ code, ... }`), for the cases the contract names. */
export function fail(status: number, code: string, extra: Record<string, unknown> = {}): never {
  throw new HttpException({ statusCode: status, code, message: code, ...extra }, status);
}

export type Body = Record<string, unknown>;

export function asBody(value: unknown): Body {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return bad('a JSON object is expected');
  return value as Body;
}

export function str(b: Body, key: string, required = false): string | undefined {
  const v = b[key];
  if (v === undefined || v === null) return required ? bad(`${key} is required`) : undefined;
  if (typeof v !== 'string' || (required && v.trim() === '')) return bad(`${key} must be a non-empty string`);
  return v.trim();
}

export function oneOf<T extends string>(
  b: Body,
  key: string,
  allowed: readonly T[],
  required = false,
): T | undefined {
  const v = b[key];
  if (v === undefined || v === null) return required ? bad(`${key} is required`) : undefined;
  if (typeof v !== 'string' || !allowed.includes(v as T))
    return bad(`${key} must be one of ${allowed.join(', ')}`);
  return v as T;
}

export function bool(b: Body, key: string): boolean | undefined {
  const v = b[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') return bad(`${key} must be true or false`);
  return v;
}

export function num(b: Body, key: string, required = false): number | undefined {
  const v = b[key];
  if (v === undefined || v === null) return required ? bad(`${key} is required`) : undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) return bad(`${key} must be a number`);
  return v;
}

/** True when the key is present in the body, even as null (a PATCH clears a field with null). */
export const has = (b: Body, key: string): boolean => key in b;

// ---- calendar days as 'YYYY-MM-DD' strings, computed in UTC so no time zone moves them ----

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export const isPeriod = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
export const periodOf = (day: string): string => day.slice(0, 7);

/** The month after `period` (`2026-12` gives `2027-01`). */
export function nextPeriod(period: string, n = 1): string {
  const [y, m] = period.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/** Last day of the month of `period`, as a day. */
export function lastDayOf(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return dayOf(new Date(Date.UTC(y, m, 0)));
}

/** Money is kept to the cent: never sum floats without rounding. */
export const cents = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/** A page cursor is the offset, in text: opaque to the client, trivial to decode. */
export const cursorOf = (offset: number): string => Buffer.from(String(offset)).toString('base64url');
export const offsetOf = (cursor?: string): number => {
  const n = Number(cursor ? Buffer.from(cursor, 'base64url').toString() : 0);
  return Number.isInteger(n) && n >= 0 ? n : 0;
};

export const MB = 1024 * 1024;

/** A numeric column comes back from pg as text: the number the API speaks. */
export const n = (v: string | number | null | undefined): number =>
  v === null || v === undefined ? 0 : Number(v);
