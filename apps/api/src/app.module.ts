import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { BackupController } from './backup.controller';
import { EmailTemplatesController } from './email.controller';
import { CrmErrorFilter } from './errors';
import type { Db } from '@crm/db';
import { CustomFieldsController, ReportsController, HealthController, ImportsController, MeController, RecordsController, SalesController, TasksController, ActivitiesController, UsersController, ViewsController } from './controllers';
import { IntegrationKickInterceptor, IntegrationsController } from './integrations/integrations.controller';
import { HooksController } from './integrations/hooks.controller';
import { INTEGRATION_HTTP, IntegrationRunner, SECRET_BOX } from './integrations/runner';
import { SafeHttp } from './integrations/safe-http';
import { SecretBox } from './integrations/secrets';
import { SessionGuard } from './session.guard';
import { betterAuthHasher, type Hasher } from './passwords';
import { DB, HASHER, SESSIONS, type SessionReader } from './tokens';

/** Test hooks: tests pass an HTTP sender allowed to reach their local test server, and their own key. */
export interface IntegrationOptions { http?: SafeHttp; secrets?: SecretBox | null }

@Module({})
export class AppModule {
  static create(db: Db, sessions: SessionReader, hasher?: Hasher, integrations: IntegrationOptions = {}): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, MeController, UsersController, RecordsController, SalesController, TasksController, ActivitiesController, ViewsController, ImportsController, CustomFieldsController, ReportsController, IntegrationsController, HooksController, BackupController, EmailTemplatesController],
      providers: [
        { provide: DB, useValue: db },
        { provide: SESSIONS, useValue: sessions },
        hasher ? { provide: HASHER, useValue: hasher } : { provide: HASHER, useFactory: betterAuthHasher },
        { provide: INTEGRATION_HTTP, useValue: integrations.http ?? new SafeHttp() },
        { provide: SECRET_BOX, useValue: integrations.secrets !== undefined ? integrations.secrets : SecretBox.fromEnv() },
        IntegrationRunner,
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_FILTER, useClass: CrmErrorFilter },
        { provide: APP_INTERCEPTOR, useClass: IntegrationKickInterceptor },
      ],
      exports: [IntegrationRunner],
    };
  }
}
