import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { Request } from 'express';
import { clientIp } from 'src/lib/clientIp';
import { Public } from '../auth/public.decorator';
import { AssistantGuardService } from './assistant-guard.service';
import { ChatDto } from './assistant.dto';
import { AssistantService } from './assistant.service';

@Controller('/assistant')
export class AssistantController {
  constructor(
    private readonly assistantService: AssistantService,
    private readonly guardService: AssistantGuardService,
  ) {}

  // Siteler sohbet alanını buna göre gösterir (panel ayarı kapalıysa gizlenir).
  @Public()
  @Get('/available')
  async getAvailability() {
    return { available: await this.guardService.isAvailable() };
  }

  // Bu endpointi müşteri sitelerindeki sohbet alanı kullanıyor (AssistantSource).
  @Public()
  @Post('/chat')
  chat(@Body() dto: ChatDto, @Req() req: Request) {
    return this.assistantService.chat(dto, clientIp(req));
  }
}
