import { ArgumentsHost, Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { CrmError } from '@crm/db';
import type { Response } from 'express';

/** Turns data-layer errors (CrmError) into plain JSON answers and masks unexpected driver/database errors. */
@Catch()
export class CrmErrorFilter extends BaseExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('HttpError');

  catch(e: unknown, host: ArgumentsHost) {
    if (e instanceof CrmError) {
      const res = host.switchToHttp().getResponse<Response>();
      res.status(e.status).json({ statusCode: e.status, message: e.message, ...(e.details ? { details: e.details } : {}) });
      return;
    }
    if (e instanceof HttpException) return super.catch(e, host);
    // Preserve Express/body-parser 4xx HTTP errors (e.g. 413 PayloadTooLargeError, 400 malformed JSON).
    const httpErr = e as { status?: number; statusCode?: number; message?: string };
    const status = httpErr?.status ?? httpErr?.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const res = host.switchToHttp().getResponse<Response>();
      if (!res.headersSent) res.status(status).json({ statusCode: status, message: httpErr.message || 'Bad request' });
      return;
    }
    const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
    this.log.error(`Unhandled error: ${msg}`);
    const res = host.switchToHttp().getResponse<Response>();
    if (!res.headersSent) {
      res.status(500).json({ statusCode: 500, message: 'Something went wrong while processing that request. Your existing data is safe.' });
    }
  }
}
