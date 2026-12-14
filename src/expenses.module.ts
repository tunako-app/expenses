import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Access } from './access';
import { Accounting } from './accounting';
import { Audit } from './audit';
import { Categories } from './categories';
import { Drive } from './clients/drive';
import { Peers } from './clients/http';
import { IdClient } from './clients/id';
import { People } from './clients/people';
import { Clock } from './clock';
import { ConfigService } from './config.service';
import { Connector } from './connector';
import { InboundConsumers } from './consumers';
import {
  AccountingController,
  AdminController,
  CoreController,
  ExpensesController,
  InvoicerrController,
  ReceiptsController,
  ReportsController,
} from './controllers';
import { Departures } from './departures';
import { Expenses } from './expenses';
import { UpstreamFilter } from './filters';
import { Fx } from './fx';
import { Mailer } from './mailer';
import { Profiles } from './profiles';
import { Reader } from './reader/reader.service';
import { Rebill } from './rebill';
import { Receipts } from './receipts';
import { Reports } from './reports';
import { Roles } from './roles';
import { Search } from './search';
import { Settings } from './settings';
import { Todo } from './todo';
import { Urns } from './urns';

@Module({
  controllers: [
    CoreController,
    ReceiptsController,
    ExpensesController,
    InvoicerrController,
    ReportsController,
    AccountingController,
    AdminController,
  ],
  providers: [
    { provide: APP_FILTER, useClass: UpstreamFilter },
    Clock,
    Urns,
    Peers,
    Drive,
    People,
    IdClient,
    Audit,
    Access,
    Settings,
    Categories,
    Fx,
    Profiles,
    Connector,
    Mailer,
    Reader,
    Expenses,
    Receipts,
    Reports,
    Accounting,
    Rebill,
    Roles,
    Departures,
    Todo,
    Search,
    ConfigService,
    InboundConsumers,
  ],
  exports: [
    Clock,
    Access,
    Settings,
    Reports,
    Expenses,
    Accounting,
    Departures,
    Mailer,
    Peers,
    Roles,
    Reader,
    Profiles,
  ],
})
export class ExpensesModule {}
