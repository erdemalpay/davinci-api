import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { Request } from 'express';
import { Public } from '../auth/public.decorator';
import { AssistantGuardService } from './assistant-guard.service';
import { ChatDto } from './assistant.dto';
import { AssistantService } from './assistant.service';

// API Cloudflare arkasında: bu başlığı Cloudflare yazar, istemci değiştiremez.
// x-forwarded-for kullanılmaz, çünkü ilk değerini istemci belirleyebilir.
const clientIp = (req: Request): string =>
  req.header('cf-connecting-ip') ?? req.ip;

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
