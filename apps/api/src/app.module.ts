import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { CrmErrorFilter } from './errors';
import type { Db } from '@crm/db';
import { CustomFieldsController, ReportsController, HealthController, ImportsController, MeController, RecordsController, SalesController, TasksController, UsersController, ViewsController } from './controllers';
import { SessionGuard } from './session.guard';
import { betterAuthHasher, type Hasher } from './passwords';
import { DB, HASHER, SESSIONS, type SessionReader } from './tokens';

@Module({})
export class AppModule {
  static create(db: Db, sessions: SessionReader, hasher?: Hasher): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, MeController, UsersController, RecordsController, SalesController, TasksController, ViewsController, ImportsController, CustomFieldsController, ReportsController],
      providers: [
        { provide: DB, useValue: db },
        { provide: SESSIONS, useValue: sessions },
        hasher ? { provide: HASHER, useValue: hasher } : { provide: HASHER, useFactory: betterAuthHasher },
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_FILTER, useClass: CrmErrorFilter },
      ],
    };
  }
}
