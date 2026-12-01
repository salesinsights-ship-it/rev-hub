import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { CrmErrorFilter } from './errors';
import type { Db } from '@crm/db';
import { HealthController, ImportsController, MeController, RecordsController, SalesController, TasksController, UsersController, ViewsController } from './controllers';
import { SessionGuard } from './session.guard';
import { DB, SESSIONS, type SessionReader } from './tokens';

@Module({})
export class AppModule {
  static create(db: Db, sessions: SessionReader): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, MeController, UsersController, RecordsController, SalesController, TasksController, ViewsController, ImportsController],
      providers: [
        { provide: DB, useValue: db },
        { provide: SESSIONS, useValue: sessions },
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_FILTER, useClass: CrmErrorFilter },
      ],
    };
  }
}
