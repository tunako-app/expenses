import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { TunakoModule } from '@tunako/nest';
import { ExpensesCards } from './cards';
import { ExpensesModule } from './expenses.module';

@Module({
  imports: [
    TunakoModule.forRoot({
      app: 'expenses',
      migrationsDir: join(__dirname, '..', 'migrations'),
      cards: ExpensesCards,
    }),
    ExpensesModule,
  ],
})
export class AppModule {}
