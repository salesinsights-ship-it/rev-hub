import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Db } from '@crm/db';
import { HealthController, MeController, UsersController } from './controllers';
import { SessionGuard } from './session.guard';
import { DB, SESSIONS, type SessionReader } from './tokens';

@Module({})
export class AppModule {
  static create(db: Db, sessions: SessionReader): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, MeController, UsersController],
      providers: [
        { provide: DB, useValue: db },
        { provide: SESSIONS, useValue: sessions },
        { provide: APP_GUARD, useClass: SessionGuard },
      ],
    };
  }
}
