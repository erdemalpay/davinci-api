import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InstagramService } from './instagram.service';

@Injectable()
export class InstagramCronService {
  private readonly logger = new Logger(InstagramCronService.name);

  constructor(private readonly instagramService: InstagramService) {}

  /**
   * Her Pazartesi 04:00'te (Europe/Istanbul) Instagram access token'ını yeniler.
   *
   * Token 60 gün geçerlidir; haftalık yenileme güvenli bir marj bırakır.
   */
  @Cron('0 0 4 * * 1', { timeZone: 'Europe/Istanbul' })
  async handleTokenRefresh() {
    this.logger.log('Starting scheduled task: Refresh Instagram access token');

    for (const key of await this.instagramService.findConfiguredAccounts()) {
      try {
        const { expiresAt } = await this.instagramService.refreshAccessToken(
          key,
        );
        this.logger.log(
          `Instagram access token "${key}" refreshed, valid until ${expiresAt.toISOString()}`,
        );
      } catch (error) {
        this.logger.error(
          `Error in scheduled task: Refresh Instagram access token "${key}"`,
          error,
        );
      }
    }
  }

  // Every 3 hours: all posts for the product pages, with fresh media URLs.
  @Cron('0 15 */3 * * *', { timeZone: 'Europe/Istanbul' })
  async handlePostSync() {
    try {
      const posts = await this.instagramService.syncAllPosts();
      this.logger.log(`Instagram posts synced: ${posts.length}`);
    } catch (error) {
      this.logger.error('Error in scheduled task: Sync Instagram posts', error);
    }
  }
}
