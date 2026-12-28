import { Controller, type DynamicModule, Get, Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AccountController } from './auth/account.controller.js';
import { AccountService } from './auth/account.service.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { EmailService } from './auth/email.service.js';
import { MailService } from './mail/mail.service.js';
import { SessionGuard } from './auth/session.guard.js';
import { CONFIG, type Config } from './config.js';
import { ActivityService } from './activity/activity.service.js';
import { DevicesController, SharesController } from './devices/devices.controller.js';
import { SharesService } from './devices/shares.service.js';
import { DevicesService } from './devices/devices.service.js';
import { PlanReminderService } from './plans/plan-reminder.service.js';
import { PlansService } from './plans/plans.service.js';
import { PrismaService } from './prisma.service.js';
import { RelaysController } from './relays/relays.controller.js';
import { RelaysService } from './relays/relays.service.js';
import { AgentHub } from './signaling/agent-hub.js';
import { PassService } from './signaling/passes.js';
import { DeviceRegistry } from './signaling/registry.js';
import { SignalingService } from './signaling/signaling.service.js';
import { SetupController } from './updates/setup.controller.js';
import { UpdatesService } from './updates/updates.service.js';
import { InvitePreviewController, WorkspacesController } from './workspaces/workspaces.controller.js';
import { WorkspacesService } from './workspaces/workspaces.service.js';

@Controller()
class HealthController {
  constructor(private readonly hub: AgentHub) {}

  @Get('healthz')
  health() {
    return { ok: true, agents: this.hub.agents.size };
  }
}

@Module({})
export class AppModule {
  static forRoot(cfg: Config): DynamicModule {
    // The React app (apps/web/dist); unknown paths get index.html so its
    // router handles /login, /c/<device> and the dashboard.
    const web = existsSync(join(cfg.webRoot, 'index.html'))
      ? [ServeStaticModule.forRoot({ rootPath: cfg.webRoot, exclude: ['/api/{*rest}', '/healthz', '/ws/{*rest}', '/updates/{*rest}', '/download/{*rest}', '/install.sh'] })]
      : [];
    return {
      module: AppModule,
      imports: web,
      controllers: [HealthController, SetupController, AuthController, AccountController, DevicesController, SharesController, InvitePreviewController, WorkspacesController, RelaysController],
      providers: [
        { provide: CONFIG, useValue: cfg },
        PrismaService,
        PlansService,
        PlanReminderService,
        RelaysService,
        MailService,
        EmailService,
        AuthService,
        SessionGuard,
        AgentHub,
        DeviceRegistry,
        PassService,
        WorkspacesService,
        DevicesService,
        SignalingService,
        UpdatesService,
        ActivityService,
        SharesService,
        AccountService,
      ],
    };
  }
}
