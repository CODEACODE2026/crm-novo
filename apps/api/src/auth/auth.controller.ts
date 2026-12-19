import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import type { AuthenticatedUser } from './authenticated-user';
import { ChangePasswordDto } from './dto/change-password.dto';
import { LoginDto } from './dto/login.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { accountMutationThrottle, loginThrottle, refreshThrottle } from '../config/rate-limit';

type AuthenticatedRequest = Request & { user?: AuthenticatedUser };

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('login')
  @Throttle(loginThrottle)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) response: Response) {
    const result = await this.authService.login(dto.email, dto.password);
    this.authService.setSessionCookies(response, result);
    return { user: publicUser(result.user) };
  }

  @Post('logout')
  @Throttle(accountMutationThrottle)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.authService.logout(request.cookies?.crm_novo_refresh as string | undefined);
    this.authService.clearSessionCookies(response);
    return { ok: true };
  }

  @Post('refresh')
  @Throttle(refreshThrottle)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const result = await this.authService.refresh(
      request.cookies?.crm_novo_refresh as string | undefined,
    );
    this.authService.setSessionCookies(response, result);
    return { user: publicUser(result.user) };
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout-all')
  @Throttle(accountMutationThrottle)
  async logoutAll(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const user = requiredUser(request);
    await this.authService.logoutAll(user);
    this.authService.clearSessionCookies(response);
    return { ok: true };
  }

  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  @Throttle(accountMutationThrottle)
  async changePassword(
    @Body() dto: ChangePasswordDto,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const user = requiredUser(request);
    await this.authService.changePassword(
      user,
      dto.currentPassword,
      dto.newPassword,
      dto.confirmation,
    );
    this.authService.clearSessionCookies(response);
    return { ok: true };
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@Req() request: AuthenticatedRequest) {
    return { user: publicUser(requiredUser(request)) };
  }
}

function requiredUser(request: AuthenticatedRequest) {
  const user: AuthenticatedUser | undefined = request.user;
  if (!user) throw new UnauthorizedException();
  return user;
}

function publicUser(user: AuthenticatedUser) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}
