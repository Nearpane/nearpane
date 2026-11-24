import { type CanActivate, createParamDecorator, type ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService, parseCookies, SESSION_COOKIE, type SessionUser } from './auth.service.js';

type WithUser = Request & { user?: SessionUser };

/** Requires a logged-in user; puts it on the request. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<WithUser>();
    const user = await this.auth.userForToken(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!user) throw new UnauthorizedException('Not logged in');
    req.user = user;
    return true;
  }
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<WithUser>().user!);
