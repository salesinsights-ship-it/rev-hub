import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { BackupController } from './backup.controller';
import { EmailController, EmailTemplatesController } from './email.controller';
import { EMAIL_OPTIONS, EmailService, MAILER, type EmailOptions } from './email/email.service';
import { GmailMailer, type Mailer } from './email/mailer';
import { CrmErrorFilter } from './errors';
import type { Db, DbPoolLike } from '@crm/db';
import { AutomationController, CustomFieldsController, ReportsController, HealthController, ImportsController, MeController, RecordsController, SalesController, TasksController, ActivitiesController, UsersController, ViewsController } from './controllers';
import { HygieneController } from './hygiene.controller';
import { QualityController } from './quality.controller';
import { IntegrationKickInterceptor, IntegrationsController } from './integrations/integrations.controller';
import { HooksController } from './integrations/hooks.controller';
import { INTEGRATION_HTTP, IntegrationRunner, SECRET_BOX } from './integrations/runner';
import { SafeHttp } from './integrations/safe-http';
import { SecretBox } from './integrations/secrets';
import { SessionGuard } from './session.guard';
import { betterAuthHasher, type Hasher } from './passwords';
import { DB, DB_POOL, HASHER, SESSIONS, type SessionReader } from './tokens';

/** Test hooks: tests pass an HTTP sender allowed to reach their local test server, and their own key. */
export interface IntegrationOptions { http?: SafeHttp; secrets?: SecretBox | null; mailer?: Mailer; email?: Partial<EmailOptions>; pool?: DbPoolLike | null }

@Module({})
export class AppModule {
  static create(db: Db, sessions: SessionReader, hasher?: Hasher, integrations: IntegrationOptions = {}): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, HygieneController, QualityController, MeController, UsersController, RecordsController, SalesController, TasksController, ActivitiesController, ViewsController, ImportsController, CustomFieldsController, ReportsController, AutomationController, IntegrationsController, HooksController, BackupController, EmailTemplatesController, EmailController],
      providers: [
        { provide: DB, useValue: db },
        { provide: DB_POOL, useValue: integrations.pool ?? null },
        { provide: SESSIONS, useValue: sessions },
        hasher ? { provide: HASHER, useValue: hasher } : { provide: HASHER, useFactory: betterAuthHasher },
        { provide: INTEGRATION_HTTP, useValue: integrations.http ?? new SafeHttp() },
        { provide: SECRET_BOX, useValue: integrations.secrets !== undefined ? integrations.secrets : SecretBox.fromEnv() },
        IntegrationRunner,
        { provide: MAILER, useValue: integrations.mailer ?? new GmailMailer() },
        {
          provide: EMAIL_OPTIONS,
          useValue: {
            appUrl: integrations.email?.appUrl ?? process.env.APP_URL ?? 'http://localhost:3000',
            // Unsubscribe links are signed with a key made from the sign-in secret, so no new setting is needed.
            linkSecret: integrations.email?.linkSecret ?? `${process.env.EMAIL_LINK_SECRET ?? process.env.BETTER_AUTH_SECRET ?? 'local-development-only'}:unsubscribe`,
            pauseMs: integrations.email?.pauseMs,
          } satisfies EmailOptions,
        },
        EmailService,
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_FILTER, useClass: CrmErrorFilter },
        { provide: APP_INTERCEPTOR, useClass: IntegrationKickInterceptor },
      ],
      exports: [IntegrationRunner, EmailService],
    };
  }
}
