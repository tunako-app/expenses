import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { type AuthUser, CurrentUser, Db } from '@tunako/nest';
import type { Response } from 'express';
import { Access } from './access';
import { Accounting } from './accounting';
import { Categories } from './categories';
import { ConfigService } from './config.service';
import { Connector } from './connector';
import { Expenses } from './expenses';
import { Fx } from './fx';
import { Profiles } from './profiles';
import { Rebill } from './rebill';
import { Receipts } from './receipts';
import { Reports } from './reports';
import { Roles } from './roles';
import { Search } from './search';
import { Settings } from './settings';
import { Todo } from './todo';
import { bad, cursorOf, forbidden, isDay, MB, offsetOf } from './util';

const int = (v: string | undefined, fallback?: number) =>
  v === undefined || v === '' ? fallback : Number(v);

@Controller()
export class CoreController {
  constructor(
    private readonly config: ConfigService,
    private readonly todo: Todo,
    private readonly search: Search,
    private readonly categories: Categories,
    private readonly fx: Fx,
  ) {}

  @Get('config')
  getConfig(@CurrentUser() user: AuthUser) {
    return this.config.get(user.id);
  }

  @Get('todo')
  getTodo(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    return this.todo.list(user.id, Math.min(100, Math.max(1, int(limit, 20) || 20)));
  }

  @Get('search')
  find(@CurrentUser() user: AuthUser, @Query('q') q?: string, @Query('limit') limit?: string) {
    if (!q?.trim()) bad('q is required');
    return this.search.find(user.id, q.trim(), Math.min(100, Math.max(1, int(limit, 20) || 20)));
  }

  @Get('categories')
  listCategories() {
    return this.categories.list(false);
  }

  @Get('fx-rates')
  fxRate(@Query('currency') currency: string, @Query('date') date: string) {
    if (!/^[A-Z]{3}$/.test(currency ?? '') || !isDay(date)) bad('currency and date are required');
    return this.fx.require(currency, date);
  }
}

@Controller('receipts')
export class ReceiptsController {
  constructor(private readonly receipts: Receipts) {}

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 21 * MB } }))
  async upload(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file:
      | { buffer: Buffer; originalname: string; mimetype: string; size: number }
      | undefined,
    @Body() body: { clientId?: string; expenseId?: string; page?: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    const out = await this.receipts.upload(user.id, file, {
      clientId: body.clientId || undefined,
      expenseId: body.expenseId || undefined,
      page: int(body.page),
    });
    res.status(out.status);
    return out.receipt;
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.receipts.get(user.id, id);
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.receipts.remove(user.id, id);
    res.status(204);
  }
}

@Controller('expenses')
export class ExpensesController {
  constructor(
    private readonly expenses: Expenses,
    private readonly rebill: Rebill,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>) {
    return this.expenses.list(user.id, { ...q, limit: int(q.limit) });
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.expenses.create(user.id, body);
  }

  @Post('check')
  @HttpCode(200)
  check(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.expenses.check(user.id, body);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.expenses.get(user.id, id);
  }

  @Patch(':id')
  patch(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.patch(user.id, id, body);
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.expenses.remove(user.id, id);
    res.status(204);
  }

  @Put(':id/receipt-check')
  checkReceipt(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.checkReceipt(user.id, id, body);
  }

  @Post(':id/rebill')
  rebillExpense(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.rebill.rebill(user.id, id);
  }
}

@Controller('invoicerr')
export class InvoicerrController {
  constructor(private readonly rebill: Rebill) {}

  @Get('customers')
  customers(@Query('q') q?: string) {
    if (!q?.trim()) bad('q is required');
    return this.rebill.customers(q.trim());
  }
}

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: Reports) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>) {
    return this.reports.list(user.id, {
      ...q,
      reimbursable: q.reimbursable === 'true' ? true : undefined,
      rebillable: q.rebillable === 'true' ? true : undefined,
      limit: int(q.limit),
    });
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.reports.create(user.id, body ?? {});
  }

  // Before `:id`, so the word "approve" is not taken for an id.
  @Post('approve')
  approveMany(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.reports.approveMany(user.id, body);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.reports.detail(user.id, id);
  }

  @Patch(':id')
  patch(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.reports.patch(user.id, id, body);
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.reports.remove(user.id, id);
    res.status(204);
  }

  @Put(':id/expenses')
  setExpenses(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.reports.setExpenses(user.id, id, body);
  }

  @Get(':id/checks')
  checks(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.reports.checks(user.id, id);
  }

  @Post(':id/submit')
  submit(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.reports.submit(user.id, id, body);
  }

  @Post(':id/approve')
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.reports.approve(user.id, id, body);
  }

  @Post(':id/refuse')
  refuse(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.reports.refuse(user.id, id, body);
  }

  @Post(':id/request-changes')
  requestChanges(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.reports.requestChanges(user.id, id, body);
  }

  @Post(':id/validate-receipts')
  validateReceipts(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.reports.validateReceipts(user.id, id);
  }

  @Post(':id/reimburse')
  reimburse(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.reports.reimburse(user.id, id, body);
  }

  @Get(':id/comments')
  comments(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.reports.comments(user.id, id);
  }

  @Post(':id/comments')
  addComment(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.reports.addComment(user.id, id, body);
  }

  @Get(':id/history')
  history(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.reports.history(user.id, id);
  }
}

@Controller()
export class AccountingController {
  constructor(private readonly accounting: Accounting) {}

  @Get('accounting/summary')
  summary(@CurrentUser() user: AuthUser) {
    return this.accounting.summary(user.id);
  }

  @Get('periods')
  periods(@CurrentUser() user: AuthUser, @Query('limit') limit?: string) {
    return this.accounting.periods(user.id, Math.min(60, Math.max(1, int(limit, 12) || 12)));
  }

  @Get('periods/:period')
  period(@CurrentUser() user: AuthUser, @Param('period') period: string) {
    return this.accounting.period(user.id, period);
  }

  @Post('periods/:period/close')
  async close(
    @CurrentUser() user: AuthUser,
    @Param('period') period: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.status(200);
    return this.accounting.close(user.id, period);
  }

  @Get('exports')
  exports(@CurrentUser() user: AuthUser, @Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    return this.accounting.listExports(user.id, int(limit, 20), cursor);
  }

  // Before `exports/:id`-like routes there are none, but `preview` is a word, kept first on purpose.
  @Get('exports/preview')
  preview(@CurrentUser() user: AuthUser, @Query('period') period: string, @Query('limit') limit?: string) {
    return this.accounting.preview(user.id, period, int(limit, 5));
  }

  @Post('exports')
  createExport(@CurrentUser() user: AuthUser, @Body() body: { period?: unknown; format?: unknown }) {
    return this.accounting.createExport(user.id, body ?? {});
  }
}

@Controller('admin')
export class AdminController {
  constructor(
    private readonly access: Access,
    private readonly settings: Settings,
    private readonly categories: Categories,
    private readonly fx: Fx,
    private readonly profiles: Profiles,
    private readonly roles: Roles,
    private readonly connector: Connector,
    private readonly db: Db,
  ) {}

  @Get('settings')
  async getSettings(@CurrentUser() user: AuthUser) {
    await this.access.requireSettings(user.id);
    return this.settings.get();
  }

  @Put('settings')
  async putSettings(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    await this.access.requireSettings(user.id);
    return this.settings.put(user.id, body);
  }

  @Get('categories')
  async listCategories(@CurrentUser() user: AuthUser) {
    await this.access.requireSettings(user.id);
    return this.categories.list(true);
  }

  @Post('categories')
  async createCategory(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    await this.access.requireSettings(user.id);
    return this.categories.create(user.id, body);
  }

  @Patch('categories/:id')
  async patchCategory(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    await this.access.requireSettings(user.id);
    return this.categories.patch(user.id, id, body);
  }

  @Get('fx-rates')
  async listFx(@CurrentUser() user: AuthUser, @Query() q: { currency?: string; from?: string; to?: string }) {
    await this.access.requireSettings(user.id);
    return this.fx.list(q);
  }

  @Put('fx-rates')
  async putFx(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    await this.access.requireSettings(user.id);
    return this.fx.put(user.id, body);
  }

  @Get('profiles')
  async listProfiles(
    @CurrentUser() user: AuthUser,
    @Query() q: { q?: string; situation?: string; limit?: string; cursor?: string },
  ) {
    await this.access.requireSettings(user.id);
    return this.profiles.list({ ...q, limit: int(q.limit) });
  }

  @Get('profiles/:userId')
  async getProfile(@CurrentUser() user: AuthUser, @Param('userId') userId: string) {
    await this.access.requireSettings(user.id);
    return this.profiles.get(userId);
  }

  @Put('profiles/:userId')
  async setProfile(@CurrentUser() user: AuthUser, @Param('userId') userId: string, @Body() body: unknown) {
    await this.access.requireSettings(user.id);
    return this.profiles.set(user.id, userId, body);
  }

  @Get('roles')
  async listRoles(@CurrentUser() user: AuthUser) {
    await this.access.requireSettings(user.id);
    return this.roles.list();
  }

  @Get('connectors/invoicerr')
  async getConnector(@CurrentUser() user: AuthUser) {
    await this.access.requireSettings(user.id);
    return this.connector.view();
  }

  @Put('connectors/invoicerr')
  async putConnector(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    await this.access.requireAdmin(user.id);
    return this.connector.put(user.id, body);
  }

  @Post('connectors/invoicerr/test')
  async testConnector(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.access.requireAdmin(user.id);
    res.status(200);
    return this.connector.test();
  }

  @Get('audit')
  async audit(
    @CurrentUser() user: AuthUser,
    @Query() q: {
      type?: string;
      actorId?: string;
      subject?: string;
      from?: string;
      to?: string;
      limit?: string;
      cursor?: string;
    },
  ) {
    if (
      !(await this.access.isAccountant(user.id)) &&
      !(await this.access.isFinance(user.id)) &&
      !(await this.access.isAdmin(user.id))
    )
      forbidden();
    const where: string[] = [];
    const vals: unknown[] = [];
    for (const [col, op, v] of [
      ['type', '=', q.type],
      ['actor_id', '=', q.actorId],
      ['subject', '=', q.subject],
      ['at', '>=', q.from],
      ['at', '<=', q.to],
    ] as const) {
      if (!v) continue;
      vals.push(v);
      where.push(`${col} ${op} $${vals.length}`);
    }
    const limit = Math.min(200, Math.max(1, int(q.limit, 50) || 50));
    const offset = offsetOf(q.cursor);
    const { rows } = await this.db.query<{
      id: string;
      at: Date;
      type: string;
      actor_id: string;
      subject: string | null;
      detail: unknown;
    }>(
      `SELECT * FROM audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC, id LIMIT ${limit + 1} OFFSET ${offset}`,
      vals,
    );
    return {
      items: rows.slice(0, limit).map((a) => ({
        id: a.id,
        at: a.at.toISOString(),
        type: a.type,
        actorId: a.actor_id,
        subject: a.subject,
        detail: a.detail,
      })),
      nextCursor: rows.length > limit ? cursorOf(offset + limit) : null,
    };
  }
}
