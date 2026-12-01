import { ArgumentsHost, Catch, HttpException, type ExceptionFilter } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { CrmError } from '@crm/db';
import type { Response } from 'express';

/** Turns data-layer errors (CrmError) into plain JSON answers; everything else goes to Nest's default. */
@Catch()
export class CrmErrorFilter extends BaseExceptionFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost) {
    if (e instanceof CrmError) {
      const res = host.switchToHttp().getResponse<Response>();
      res.status(e.status).json({ statusCode: e.status, message: e.message, ...(e.details ? { details: e.details } : {}) });
      return;
    }
    if (e instanceof HttpException) return super.catch(e, host);
    return super.catch(e, host);
  }
}
