import { HttpService } from '@nestjs/axios';
import {
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { firstValueFrom } from 'rxjs';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { InstagramToken } from './instagram-token.schema';
import {
  InstagramPostRecord,
  matchProductPosts,
  productSearchName,
} from './instagramMatch';

type InstagramMediaItem = {
  id: string;
  caption?: string;
  media_type?: string;
  media_url?: string;
  permalink?: string;
  thumbnail_url?: string;
  timestamp?: string;
  username?: string;
};

type InstagramGraphResponse = {
  data?: InstagramMediaItem[];
  paging?: { next?: string };
};

type InstagramRefreshResponse = {
  access_token: string;
  token_type: string;
  expires_in: number;
};

const TOKEN_KEY = 'default';

// The accounts whose posts are shown on the product pages: the token key in
// InstagramToken and the env variable seeding it. 'default' is
// davinciboardgame (also the web site's feed).
const ACCOUNTS = [
  { key: TOKEN_KEY, env: 'INSTAGRAM_ACCESS_TOKEN' },
  { key: 'kutuoyunual', env: 'INSTAGRAM_KUTUOYUNUAL_ACCESS_TOKEN' },
];

// All posts of the accounts, for matching them to products.
const ALL_POSTS_KEY = `${RedisKeys.InstagramPosts}:all`;
const ALL_POSTS_TTL_SECONDS = 7 * 24 * 60 * 60;
const PRODUCT_POSTS_TTL_SECONDS = 60 * 60;
// At most this many pages of 100 posts per account.
const MAX_MEDIA_PAGES = 10;

@Injectable()
export class InstagramService {
  private readonly logger = new Logger(InstagramService.name);

  private readonly baseUrl = 'https://graph.instagram.com';

  private readonly seedTokens = new Map<string, string | undefined>();

  private readonly cacheTtlSeconds = 3 * 60 * 60; // 3 saat

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService,
    private readonly redisService: RedisService,
    @InjectModel(InstagramToken.name)
    private readonly instagramTokenModel: Model<InstagramToken>,
  ) {
    for (const account of ACCOUNTS) {
      this.seedTokens.set(
        account.key,
        this.configService.get<string>(account.env),
      );
    }
  }

  private async findAccessToken(key: string): Promise<string | undefined> {
    const stored = await this.instagramTokenModel.findOne({ key }).lean();
    if (stored?.accessToken) {
      return stored.accessToken;
    }
    const seed = this.seedTokens.get(key);
    if (!seed) {
      return undefined;
    }
    await this.instagramTokenModel.updateOne(
      { key },
      { $set: { accessToken: seed } },
      { upsert: true },
    );
    this.logger.log(
      `Seeded Instagram access token "${key}" from environment variable`,
    );
    return seed;
  }

  private async getAccessToken(key = TOKEN_KEY): Promise<string> {
    const token = await this.findAccessToken(key);
    if (!token) {
      throw new InternalServerErrorException(
        'Instagram access token is not configured',
      );
    }
    return token;
  }

  // The token keys that have a token (stored or seeded).
  async findConfiguredAccounts(): Promise<string[]> {
    const keys: string[] = [];
    for (const account of ACCOUNTS) {
      if (await this.findAccessToken(account.key)) keys.push(account.key);
    }
    return keys;
  }

  async refreshAccessToken(key = TOKEN_KEY): Promise<{
    accessToken: string;
    expiresAt: Date;
  }> {
    const currentToken = await this.getAccessToken(key);

    const { data } = await firstValueFrom(
      this.httpService.get<InstagramRefreshResponse>(
        `${this.baseUrl}/refresh_access_token`,
        {
          params: {
            grant_type: 'ig_refresh_token',
            access_token: currentToken,
          },
          timeout: 10000,
        },
      ),
    );

    if (!data?.access_token) {
      throw new InternalServerErrorException(
        'Instagram token refresh returned no access token',
      );
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + (data.expires_in ?? 0) * 1000);

    await this.instagramTokenModel.updateOne(
      { key },
      {
        $set: {
          accessToken: data.access_token,
          expiresAt,
          lastRefreshedAt: now,
        },
      },
      { upsert: true },
    );

    return { accessToken: data.access_token, expiresAt };
  }

  async getPosts(rawLimit: number) {
    const limit = Math.max(1, Math.min(rawLimit || 8, 12));
    const cacheKey = `${RedisKeys.InstagramPosts}:${limit}`;
    const staleFallbackKey = `${RedisKeys.InstagramPosts}:last-success:${limit}`;

    const cached = await this.redisService.get(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const accessToken = await this.getAccessToken();
      const posts = await this.fetchPosts(accessToken, limit);

      const payload = { data: posts };
      await Promise.all([
        this.redisService.set(cacheKey, payload, this.cacheTtlSeconds),
        this.redisService.set(staleFallbackKey, payload, 60 * 60 * 24 * 14),
      ]);
      return payload;
    } catch (error: any) {
      const errorCode = error?.response?.data?.error?.code;
      const errorMessage =
        error?.response?.data?.error?.message ||
        error?.message ||
        'unknown error';
      if (errorCode === 190) {
        this.logger.error(
          `Instagram access token is invalid or expired (code: ${errorCode}). Message: ${errorMessage}`,
        );
      }
      this.logger.error(`Instagram posts fetch failed: ${errorMessage}`);

      const stalePayload = await this.redisService.get(staleFallbackKey);
      if (stalePayload?.data?.length) {
        this.logger.warn(
          'Serving stale Instagram posts from cache due to upstream failure',
        );
        return stalePayload;
      }

      throw new HttpException(
        'Failed to fetch Instagram posts',
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  // Every post of every configured account, stored for the product pages.
  // The media URLs Instagram gives expire, so this runs again every few
  // hours (InstagramCronService) and keeps the last good list on failure.
  async syncAllPosts(): Promise<InstagramPostRecord[]> {
    const posts: InstagramPostRecord[] = [];
    for (const key of await this.findConfiguredAccounts()) {
      try {
        const token = await this.getAccessToken(key);
        posts.push(...(await this.fetchAllPosts(token, key)));
      } catch (error: any) {
        this.logger.error(
          `Instagram sync failed for "${key}": ${
            error?.response?.data?.error?.message || error?.message
          }`,
        );
        const previous: InstagramPostRecord[] =
          (await this.redisService.get(ALL_POSTS_KEY)) ?? [];
        posts.push(...previous.filter((p) => p.tokenKey === key));
      }
    }
    await this.redisService.set(ALL_POSTS_KEY, posts, ALL_POSTS_TTL_SECONDS);
    return posts;
  }

  private async fetchAllPosts(
    accessToken: string,
    tokenKey: string,
  ): Promise<InstagramPostRecord[]> {
    const fields =
      'id,caption,media_type,media_url,permalink,thumbnail_url,timestamp,username';
    const posts: InstagramPostRecord[] = [];
    let url: string | undefined = `${this.baseUrl}/me/media`;
    let params: Record<string, unknown> | undefined = {
      fields,
      limit: 100,
      access_token: accessToken,
    };
    for (let page = 0; url && page < MAX_MEDIA_PAGES; page++) {
      const { data } = await firstValueFrom(
        this.httpService.get<InstagramGraphResponse>(url, {
          params,
          timeout: 15000,
        }),
      );
      for (const item of data?.data ?? []) {
        if (!item?.id || !item?.permalink) continue;
        posts.push({
          id: item.id,
          account: item.username ?? tokenKey,
          tokenKey,
          caption: item.caption,
          mediaType: item.media_type,
          mediaUrl: item.media_url,
          thumbnailUrl: item.thumbnail_url,
          permalink: item.permalink,
          timestamp: item.timestamp,
        });
      }
      // The next page's URL carries the token and fields itself.
      url = data?.paging?.next;
      params = undefined;
    }
    return posts;
  }

  // The posts whose caption names the product, newest first.
  async getProductPosts(title: string, rawLimit: number) {
    const limit = Math.max(1, Math.min(rawLimit || 12, 24));
    const name = productSearchName(title);
    if (!name) return { data: [] };
    const cacheKey = `${RedisKeys.InstagramPosts}:product:${limit}:${name}`;
    const cached = await this.redisService.get(cacheKey);
    if (cached) return cached;

    let posts: InstagramPostRecord[] | undefined = await this.redisService.get(
      ALL_POSTS_KEY,
    );
    if (!posts) {
      posts = await this.syncAllPosts();
    }
    const payload = {
      data: matchProductPosts(posts, title, limit).map((post) => ({
        id: post.id,
        account: post.account,
        caption: post.caption,
        mediaType: post.mediaType,
        imageUrl:
          post.mediaType === 'VIDEO' ? post.thumbnailUrl : post.mediaUrl,
        permalink: post.permalink,
        timestamp: post.timestamp,
      })),
    };
    await this.redisService.set(cacheKey, payload, PRODUCT_POSTS_TTL_SECONDS);
    return payload;
  }

  private async fetchPosts(
    accessToken: string,
    limit: number,
  ): Promise<InstagramMediaItem[]> {
    const fields =
      'id,caption,media_type,media_url,permalink,thumbnail_url,timestamp,username';

    const { data } = await firstValueFrom(
      this.httpService.get<InstagramGraphResponse>(`${this.baseUrl}/me/media`, {
        params: {
          fields,
          limit,
          access_token: accessToken,
        },
        timeout: 10000,
      }),
    );

    return (data?.data ?? []).filter((post) =>
      Boolean(post?.id && post?.permalink),
    );
  }
}
