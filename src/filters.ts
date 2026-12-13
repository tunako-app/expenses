import { type ArgumentsHost, Catch, type ExceptionFilter, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { UpstreamError } from './clients/http';

/** Another app refusing or not answering is a 502 with our own words, never their text. */
@Catch(UpstreamError)
export class UpstreamFilter implements ExceptionFilter {
  private readonly log = new Logger('Upstream');

  catch(err: UpstreamError, host: ArgumentsHost): void {
    this.log.error(err.message);
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(HttpStatus.BAD_GATEWAY)
      .json({
        statusCode: 502,
        error: 'upstream',
        message: `${err.app} did not answer or refused the request`,
      });
  }
}
