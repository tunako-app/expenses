import { Inject, Injectable } from '@nestjs/common';
import { formatUrn } from '@tunako/contracts';
import { TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';

/** `urn:tunako:<org>:expenses:<type>:<id>` for our objects, and the other apps' ones this app cites. */
@Injectable()
export class Urns {
  constructor(@Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig) {}

  report = (id: string) => formatUrn({ org: this.cfg.org, app: 'expenses', type: 'report', id });
  expense = (id: string) => formatUrn({ org: this.cfg.org, app: 'expenses', type: 'expense', id });
}

/** The id at the end of a URN, whatever its type. */
export const idOfUrn = (urn: string): string => urn.split(':').slice(-1)[0];
