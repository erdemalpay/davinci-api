import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as config from 'config';
import { randomInt } from 'crypto';

// Giriş kodunu üretir ve gönderir. SMS firması bağlanınca yalnızca send değişecek.
@Injectable()
export class LoginCodeSender {
  private readonly logger = new Logger(LoginCodeSender.name);

  createCode(phone: string): string {
    return (
      this.fixedCode(phone) ?? String(randomInt(1_000_000)).padStart(6, '0')
    );
  }

  needsSms(phone: string): boolean {
    return !this.fixedCode(phone);
  }

  async send(_phone: string, _code: string): Promise<void> {
    this.logger.error('Login code not sent: no SMS provider is configured');
    throw new ServiceUnavailableException('Şu an SMS gönderemiyoruz.');
  }

  // Test ortamında herkesin (config), canlıda yalnızca mağaza incelemesi için
  // ayrılan numaranın kodu sabittir; bunlara SMS gitmez.
  private fixedCode(phone: string): string | undefined {
    if (config.has('customerLogin.testCode')) {
      return config.get<string>('customerLogin.testCode');
    }
    const { APP_REVIEW_PHONE, APP_REVIEW_CODE } = process.env;
    return phone === APP_REVIEW_PHONE && APP_REVIEW_CODE
      ? APP_REVIEW_CODE
      : undefined;
  }
}
