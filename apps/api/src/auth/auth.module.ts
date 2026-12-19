import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AdminGuard } from './admin.guard';
import { JwtAuthGuard } from './jwt-auth.guard';
import { AuthSessionEventsService } from './auth-session-events.service';
import { getJwtExpiresIn } from './auth-config';
import { UsersModule } from '../users/users.module';

@Module({
  imports: [
    UsersModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService): JwtModuleOptions => {
        return {
          secret: config.getOrThrow<string>('JWT_SECRET'),
          signOptions: { expiresIn: getJwtExpiresIn(config) },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, AuthSessionEventsService, JwtAuthGuard, AdminGuard],
  exports: [AuthService, AuthSessionEventsService, JwtAuthGuard, AdminGuard],
})
export class AuthModule {}
