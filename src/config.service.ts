import { Injectable } from '@nestjs/common';
import { Apps } from '@tunako/nest';
import { Access } from './access';
import { Categories } from './categories';
import { Clock } from './clock';
import { Connector } from './connector';
import { plannedReimbursement } from './money';
import { Profiles } from './profiles';
import { Settings } from './settings';

/** `GET /api/config`: what the web needs to know about Expenses for the caller. */
@Injectable()
export class ConfigService {
  constructor(
    private readonly access: Access,
    private readonly profiles: Profiles,
    private readonly categories: Categories,
    private readonly settings: Settings,
    private readonly clock: Clock,
    private readonly connector: Connector,
    private readonly apps: Apps,
  ) {}

  async get(userId: string) {
    const s = await this.settings.get();
    const profile = await this.profiles.byUser(userId);
    return {
      roles: {
        approver: await this.profiles.isApprover(userId),
        accountant: await this.access.isAccountant(userId),
        finance: await this.access.isFinance(userId),
        admin: await this.access.isAdmin(userId),
      },
      profile: profile ? await this.profiles.view(profile) : null,
      categories: await this.categories.list(false),
      baseCurrency: s.baseCurrency,
      currencies: s.currencies,
      policy: s.policy,
      reimbursementIfApprovedToday: plannedReimbursement(this.clock.today(), s.reimbursement),
      apps: {
        chat: this.apps.isEnabled('chat'),
        mail: this.apps.isEnabled('mail'),
        ai: this.apps.isEnabled('ai'),
        people: this.apps.isEnabled('people'),
        invoicerr: await this.connector.isSet(),
      },
    };
  }
}
