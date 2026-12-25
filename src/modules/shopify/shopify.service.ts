import { HttpService } from '@nestjs/axios';
import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { ApiVersion, Session, shopifyApi } from '@shopify/shopify-api';
import '@shopify/shopify-api/adapters/node';
import { Model } from 'mongoose';
import { firstValueFrom } from 'rxjs';
import { LocationService } from '../location/location.service';
import { MenuItem } from '../menu/item.schema';
import { NotificationEventType } from '../notification/notification.dto';
import { NotificationService } from '../notification/notification.service';
import { CreateOrderDto, OrderStatus } from '../order/order.dto';
import {
  PreOrderShipmentOrderInput,
  ShipmentFulfillmentInput,
  ShipmentSource,
  ShipmentTracking,
} from '../order/pre-order-shipment.plan';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { User } from '../user/user.schema';
import { UserService } from '../user/user.service';
import {
  WebhookSource,
  WebhookStatus,
} from '../webhook-log/webhook-log.schema';
import { WebhookLogService } from '../webhook-log/webhook-log.service';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { StockHistoryStatusEnum } from './../accounting/accounting.dto';
import { AccountingService } from './../accounting/accounting.service';
import { isOrderOnShelf, toReservedStockEntries } from 'src/lib/mappers';
import { ONLINE_STOCK_LOCATIONS, sumStockQuantity } from 'src/lib/marketplace';
import { ReservedStockEntry } from './../accounting/count.schema';
import { GameService } from './../game/game.service';
import { MenuService } from './../menu/menu.service';
import { OrderCollectionStatus } from './../order/order.dto';
import { OrderService } from './../order/order.service';
import { PreOrderShipmentService } from './../order/pre-order-shipment.service';
import {
  ShopifyDiscount,
  ShopifyDiscountKind,
  ShopifyDiscountMinimumRequirementType,
  ShopifyDiscountValueType,
} from './shopify-discount.schema';
import {
  BxgyBuyRequirementType,
  BxgyDiscountType,
  CreateAutomaticBxgyDiscountDto,
  CreateAutomaticOrderDiscountDto,
  CreateAutomaticProductDiscountDto,
  CreateBxgyDiscountDto,
  CreateFreeShippingDiscountDto,
  CreateOrderDiscountDto,
  CreateProductDiscountDto,
  DiscountMinimumRequirementType,
  DiscountValueType,
  FreeShippingMethod,
  OrderCancelReason,
  ProductDiscountAppliesTo,
  UpdateAutomaticBxgyDiscountDto,
  UpdateAutomaticOrderDiscountDto,
  UpdateAutomaticProductDiscountDto,
  UpdateBxgyDiscountDto,
  UpdateFreeShippingDiscountDto,
  UpdateOrderDiscountDto,
  UpdateProductDiscountDto,
} from './shopify.dto';
import {
  PickupLine,
  executePickupReadiness,
  planPickupFulfillment,
  planPickupReadiness,
  toPickupFulfillmentOrders,
} from './shopify.pickup-plan';
import { planOrderSync, ShopifySyncOrder } from './shopify.order-sync-plan';
import { planRefundActions } from './shopify.refund-plan';
import { shopifyTypeForItem } from './shopifyProductType';

const NEORAMA_DEPO_LOCATION = 6;
const GAMES_FOR_WEBSITE_CACHE_TTL_SECONDS = 600;

// Shopify'da henüz gönderilmemiş bir sipariş kalemi.
interface UnfulfilledLine {
  orderName: string;
  lineItemId: string;
  quantity: number;
}

interface SeenUsers {
  [key: string]: boolean;
}

interface ShopifyToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number; // Unix timestamp in milliseconds
  refreshTokenExpiresAt?: number; // Unix timestamp in milliseconds
  createdAt: number;
}

@Injectable()
export class ShopifyService {
  private readonly logger = new Logger(ShopifyService.name);
  private readonly storeUrl: string;
  private readonly apiKey: string;
  private readonly apiSecretKey: string;
  private readonly hostUrl: string;
  private readonly apiVersion: ApiVersion = ApiVersion.January26;
  private shopifyInstance: ReturnType<typeof shopifyApi> | null = null;
  private readonly scopes: string[] = [
    'read_products',
    'write_products',
    'read_orders',
    'read_all_orders',
    'write_orders',
    'read_inventory',
    'write_inventory',
    'read_publications',
    'write_publications',
    'read_customers',
    'read_discounts',
    'write_discounts',
    'read_fulfillments',
  ];

  constructor(
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
    private readonly httpService: HttpService,
    @Inject(forwardRef(() => OrderService))
    private readonly orderService: OrderService,
    @Inject(forwardRef(() => MenuService))
    private readonly menuService: MenuService,
    @Inject(forwardRef(() => AccountingService))
    private readonly accountingService: AccountingService,
    @Inject(forwardRef(() => UserService))
    private readonly userService: UserService,
    private readonly locationService: LocationService,
    private readonly websocketGateway: AppWebSocketGateway,
    private readonly notificationService: NotificationService,
    private readonly webhookLogService: WebhookLogService,
    @Inject(forwardRef(() => GameService))
    private readonly gameService: GameService,
    @InjectModel(ShopifyDiscount.name)
    private readonly shopifyDiscountModel: Model<ShopifyDiscount>,
    @Inject(forwardRef(() => PreOrderShipmentService))
    private readonly preOrderShipmentService: PreOrderShipmentService,
  ) {
    const isProduction = process.env.NODE_ENV === 'production';

    this.storeUrl = this.configService.get<string>(
      isProduction ? 'SHOPIFY_STORE_URL' : 'SHOPIFY_STAGING_STORE_URL',
    );
    this.apiKey =
      this.configService.get<string>(
        isProduction ? 'SHOPIFY_API_KEY' : 'SHOPIFY_STAGING_API_KEY',
      ) || '';
    this.apiSecretKey =
      this.configService.get<string>(
        isProduction ? 'SHOPIFY_API_SECRET' : 'SHOPIFY_STAGING_API_SECRET',
      ) || '';

    this.hostUrl =
      this.configService.get<string>(
        isProduction ? 'SHOPIFY_HOST_URL' : 'SHOPIFY_STAGING_HOST_URL',
      ) || '';

    if (!this.storeUrl) {
      this.logger.warn('Shopify store URL not configured');
    }

    this.logger.log(
      `Shopify initialized in ${
        isProduction ? 'PRODUCTION' : 'STAGING'
      } mode: ${this.storeUrl}`,
    );
  }

  private async getShopifyInstance(): Promise<ReturnType<typeof shopifyApi>> {
    if (this.shopifyInstance) {
      return this.shopifyInstance;
    }

    // Get token for adminApiAccessToken
    const accessToken = await this.getToken();

    // Initialize Shopify API client with token
    this.shopifyInstance = shopifyApi({
      apiKey: this.apiKey,
      apiSecretKey: this.apiSecretKey,
      apiVersion: this.apiVersion,
      scopes: this.scopes,
      hostName: this.hostUrl,
      isEmbeddedApp: false,
      isCustomStoreApp: true,
      adminApiAccessToken: accessToken,
    });

    return this.shopifyInstance;
  }

  private isTokenExpired(expiresAt?: number): boolean {
    if (!expiresAt) {
      return false; // Non-expiring token
    }
    const currentTime = new Date().getTime();
    // Add 5 minute buffer before expiration
    return currentTime >= expiresAt - 5 * 60 * 1000;
  }

  private async getToken(): Promise<string> {
    let shopifyToken: ShopifyToken | null = await this.redisService.get(
      RedisKeys.ShopifyToken,
    );

    // Check if token exists and is not expired
    if (shopifyToken && !this.isTokenExpired(shopifyToken.expiresAt)) {
      return shopifyToken.accessToken;
    }

    // Token expired or doesn't exist - get a new token using Client Credentials Grant
    try {
      shopifyToken = await this.getClientCredentialsToken();
      return shopifyToken.accessToken;
    } catch (error) {
      this.logError('Error getting client credentials token', error);
      throw new HttpException(
        'Shopify access token not found and unable to obtain new token. Please check configuration.',
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  /**
   * Get access token using Client Credentials Grant
   * This method is used for server-to-server integrations without user interaction
   * Token is valid for 24 hours (86399 seconds) and must be refreshed by calling this method again
   */
  private async getClientCredentialsToken(): Promise<ShopifyToken> {
    const tokenUrl = `https://${this.storeUrl}/admin/oauth/access_token`;

    if (!this.apiKey || !this.apiSecretKey) {
      throw new HttpException(
        'SHOPIFY_API_KEY and SHOPIFY_API_SECRET must be configured',
        HttpStatus.BAD_REQUEST,
      );
    }

    try {
      const response = await firstValueFrom(
        this.httpService.post(
          tokenUrl,
          new URLSearchParams({
            client_id: this.apiKey,
            client_secret: this.apiSecretKey,
            grant_type: 'client_credentials',
          }),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
          },
        ),
      );

      const tokenData: ShopifyToken = {
        accessToken: response.data.access_token,
        // Client Credentials Grant does not provide refresh tokens
        refreshToken: undefined,
        expiresAt: response.data.expires_in
          ? new Date().getTime() + response.data.expires_in * 1000
          : undefined,
        refreshTokenExpiresAt: undefined,
        createdAt: new Date().getTime(),
      };

      await this.resetShopifyToken(tokenData);
      return tokenData;
    } catch (error) {
      this.logError('Error getting client credentials token', error);
      throw new HttpException(
        'Unable to get access token using client credentials grant',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async exchangeAuthorizationCode(code: string): Promise<ShopifyToken> {
    const tokenUrl = `https://${this.storeUrl}/admin/oauth/access_token`;

    try {
      const response = await firstValueFrom(
        this.httpService.post(
          tokenUrl,
          new URLSearchParams({
            client_id: this.apiKey,
            client_secret: this.apiSecretKey,
            code: code,
            expiring: '1', // Request expiring offline token
          }),
          {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
          },
        ),
      );

      const tokenData: ShopifyToken = {
        accessToken: response.data.access_token,
        refreshToken: response.data.refresh_token,
        expiresAt: response.data.expires_in
          ? new Date().getTime() + response.data.expires_in * 1000
          : undefined,
        refreshTokenExpiresAt: response.data.refresh_token_expires_in
          ? new Date().getTime() + response.data.refresh_token_expires_in * 1000
          : undefined,
        createdAt: new Date().getTime(),
      };

      await this.resetShopifyToken(tokenData);
      return tokenData;
    } catch (error) {
      this.logError('Error exchanging authorization code', error);
      throw new HttpException(
        'Unable to exchange authorization code for access token',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  getAuthorizationUrl(redirectUri: string, state?: string): string {
    const scopes = this.scopes.join(',');
    const params = new URLSearchParams({
      client_id: this.apiKey,
      scope: scopes,
      redirect_uri: redirectUri,
      'granted_options[]': 'per-user',
    });

    if (state) {
      params.append('state', state);
    }

    return `https://${
      this.storeUrl
    }/admin/oauth/authorize?${params.toString()}`;
  }

  private async getSession(): Promise<Session> {
    const accessToken = await this.getToken();

    return new Session({
      id: `${this.storeUrl}_session`,
      shop: this.storeUrl || '',
      accessToken: accessToken,
      state: 'state',
      isOnline: false,
    });
  }

  private async getGraphQLClient(apiVersion?: string) {
    const shopify = await this.getShopifyInstance();
    const session = await this.getSession();
    return new shopify.clients.Graphql({
      session,
      ...(apiVersion ? { apiVersion: apiVersion as ApiVersion } : {}),
    });
  }

  /** Shopify admin link of an order, for staff emails. */
  adminOrderUrl(orderId: string | number): string {
    const store = (this.storeUrl || '').replace(/\.myshopify\.com$/, '');
    const id = String(orderId).split('/').pop();
    return `https://admin.shopify.com/store/${store}/orders/${id}`;
  }

  /**
   * Runs an Admin GraphQL request for other modules (token refresh and
   * throttling retries included) and throws on GraphQL or user errors.
   */
  /** The shop's myshopify domain (e.g. stored on back-in-stock subscriptions). */
  storeDomain(): string {
    return this.storeUrl;
  }

  async adminGraphQL<T = any>(
    query: string,
    variables?: Record<string, any>,
    userErrorsPath?: string,
    // Newer than the SDK's default, for fields only a later version has
    // (e.g. buyer-requested order edits, 2026-10).
    apiVersion?: string,
  ): Promise<T> {
    const response: any = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient(apiVersion);
      return await client.request(query, { variables: variables ?? {} });
    });
    this.handleGraphQLErrors(response, userErrorsPath);
    return response.data as T;
  }

  /**
   * Format Shopify ID to GID format if not already formatted
   */
  private formatShopifyId(
    type: 'Product' | 'ProductVariant' | 'Location' | 'Collection',
    id: string,
  ): string {
    if (id.includes('gid://')) {
      return id;
    }
    return `gid://shopify/${type}/${id}`;
  }

  /**
   * Handle GraphQL response errors
   */
  private handleGraphQLErrors(response: any, userErrorsPath?: string): void {
    const userErrors = userErrorsPath
      ? userErrorsPath
          .split('.')
          .reduce((current, prop) => current?.[prop], response)
      : null;
    const hasErrors =
      response.errors ||
      (userErrors && Array.isArray(userErrors) && userErrors.length > 0);

    if (hasErrors) {
      const errors = response.errors || userErrors;
      throw new HttpException(
        `Shopify API error: ${JSON.stringify(errors)}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Reset Shopify token and instance
   */
  private async resetShopifyToken(tokenData: ShopifyToken): Promise<void> {
    await this.redisService.set(RedisKeys.ShopifyToken, tokenData);
    this.shopifyInstance = null;
  }

  /**
   * Log error with consistent format
   */
  private logError(context: string, error: any): void {
    this.logger.error(
      context,
      JSON.stringify(error.response?.data || error.message || error, null, 2),
    );
  }

  /**
   * Sleep/delay helper function
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Execute GraphQL request with automatic token refresh on 401 errors
   * and rate limit handling with exponential backoff
   * @param requestFn Function that executes the GraphQL request
   * @param maxRetries Maximum number of retries for rate limiting (default: 3)
   * @returns Promise with the GraphQL response
   */
  private async executeGraphQLRequest<T>(
    requestFn: () => Promise<T>,
    maxRetries = 3,
  ): Promise<T> {
    let retryCount = 0;

    while (retryCount <= maxRetries) {
      try {
        const response = await requestFn();
        return response;
      } catch (error: any) {
        // Check if it's a 401 Unauthorized error
        if (error?.response?.code === 401) {
          this.logger.warn(
            'Received 401 error, refreshing token and retrying request',
          );
          // Clear the token and shopify instance to force refresh
          await this.redisService.reset(RedisKeys.ShopifyToken);
          this.shopifyInstance = null;

          // Get new token
          await this.getToken();

          // Retry the request once after token refresh
          try {
            return await requestFn();
          } catch (retryError: any) {
            // If retry after token refresh fails, check if it's a throttling error
            // If so, continue with exponential backoff instead of throwing immediately
            const isThrottledAfterRefresh =
              retryError?.response?.code === 429 ||
              retryError?.message?.toLowerCase().includes('throttled') ||
              retryError?.status === 429 ||
              retryError?.statusCode === 429;

            if (isThrottledAfterRefresh && retryCount < maxRetries) {
              this.logger.warn(
                'Request failed after token refresh due to rate limiting, applying exponential backoff',
              );
              // Fall through to throttling handling below
              error = retryError;
            } else {
              // If it's not a throttling error or max retries reached, throw
              this.logger.error(
                'Request failed again after token refresh',
                retryError,
              );
              throw retryError;
            }
          }
        }

        // Check if it's a rate limit / throttling error
        const isThrottled = error?.message?.toLowerCase().includes('throttled');

        if (isThrottled && retryCount < maxRetries) {
          // Calculate exponential backoff: 2^retryCount seconds
          const backoffMs = Math.pow(2, retryCount) * 1000;
          // Add some jitter to avoid thundering herd
          const jitter = Math.random() * 1000;
          const waitTime = backoffMs + jitter;

          this.logger.warn(
            `Rate limited. Retrying in ${Math.round(waitTime)}ms (attempt ${
              retryCount + 1
            }/${maxRetries})`,
          );

          await this.sleep(waitTime);
          retryCount++;
          continue;
        }

        // If not a retryable error or max retries reached, throw the original error
        throw error;
      }
    }

    throw new Error('Max retries exceeded for GraphQL request');
  }

  // Cache SADECE bu fonksiyonun ciktisinda; getAllProducts() cagiranlar
  // (stok senkronu, toplu fiyat guncelleme) canli veriyle calismaya devam eder.
  async getGamesForWebSite() {
    try {
      const cached = await this.redisService.get(RedisKeys.ShopifyWebsiteGames);
      if (cached) {
        return cached;
      }
    } catch (error) {
      this.logError('Failed to read website games from Redis', error);
    }

    const [games, items, shopify] = await Promise.all([
      this.gameService.getGamesWithBgg(),
      this.menuService.findAllItems(),
      this.getAllProducts(),
    ]);

    const itemsByProduct = new Map(
      items
        .filter((item) => item.matchedProduct)
        .map((item) => [item.matchedProduct, item]),
    );
    const shopifyById = new Map(shopify.map((p) => [p.id, p]));

    const result = games.map((game) => {
      const foundMenuItem = game.product
        ? itemsByProduct.get(game.product)
        : undefined;
      const shopifyProductGid = foundMenuItem?.shopifyId
        ? this.formatShopifyId('Product', foundMenuItem.shopifyId)
        : undefined;
      const foundShopifyProduct = shopifyProductGid
        ? shopifyById.get(shopifyProductGid)
        : undefined;
      const shopifyPrice =
        foundShopifyProduct?.variants?.edges?.[0]?.node?.price ?? null;
      const shopifyUrl = foundShopifyProduct?.handle
        ? `https://kutuoyunual.com/products/${foundShopifyProduct.handle}`
        : null;
      const onlineStoreUrl = foundShopifyProduct?.onlineStoreUrl ?? shopifyUrl;

      return { ...game.toObject(), shopifyPrice, shopifyUrl, onlineStoreUrl };
    });

    try {
      await this.redisService.set(
        RedisKeys.ShopifyWebsiteGames,
        result,
        GAMES_FOR_WEBSITE_CACHE_TTL_SECONDS,
      );
    } catch (error) {
      this.logError('Failed to cache website games in Redis', error);
    }

    return result;
  }

  async getAllProducts() {
    const allProducts: any[] = [];
    let hasNextPage = true;
    let cursor: string | null = null;

    while (hasNextPage) {
      const query = `
        query GetProducts($cursor: String) {
          products(first: 50, after: $cursor) {
            pageInfo {
              hasNextPage
              endCursor
            }
            edges {
              node {
                id
                title
                description
                handle
                onlineStoreUrl
                status
                productType
                vendor
                tags
                createdAt
                updatedAt
                variants(first: 50) {
                  edges {
                    node {
                      id
                      title
                      price
                      sku
                      barcode
                      inventoryQuantity
                      image {
                        url
                      }
                      inventoryItem {
                        id
                        tracked
                        inventoryLevels(first: 10) {
                          edges {
                            node {
                              id
                              quantities(names: ["available", "on_hand"]) {
                                name
                                quantity
                              }
                              location {
                                id
                                name
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
                images(first: 10) {
                  edges {
                    node {
                      id
                      url
                      altText
                    }
                  }
                }
              }
            }
          }
        }
      `;

      try {
        const response = await this.executeGraphQLRequest(async () => {
          const client = await this.getGraphQLClient();
          return await client.request(query, {
            variables: cursor ? { cursor } : {},
          });
        });

        this.handleGraphQLErrors(response);

        const products = response.data.products.edges.map(
          (edge: any) => edge.node,
        );
        allProducts.push(...products);

        hasNextPage = response.data.products.pageInfo.hasNextPage;
        cursor = response.data.products.pageInfo.endCursor;
      } catch (error) {
        this.logError('Error fetching products', error);
        throw new HttpException(
          'Unable to fetch products from Shopify.',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }

    return allProducts;
  }

  async getProductById(productId: string) {
    // Ensure productId is in the correct format
    const formattedProductId = this.formatShopifyId('Product', productId);

    const query = `
      query GetProduct($id: ID!) {
        product(id: $id) {
          id
          title
          onlineStoreUrl
          featuredImage {
            url(transform: { maxWidth: 800 })
          }
          variants(first: 1) {
            edges {
              node {
                id
                title
                price
                compareAtPrice
                inventoryQuantity
              }
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query, {
          variables: { id: formattedProductId },
        });
      });

      this.handleGraphQLErrors(response);

      return response.data.product;
    } catch (error) {
      this.logError('Error fetching product by ID', error);
      throw new HttpException(
        `Unable to fetch product ${productId} from Shopify.`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getAllOrders() {
    const allOrders: any[] = [];
    let hasNextPage = true;
    let cursor: string | null = null;

    while (hasNextPage) {
      const query = `
        query GetOrders($cursor: String) {
          orders(first: 50, after: $cursor) {
            pageInfo {
              hasNextPage
              endCursor
            }
            edges {
              node {
                id
                name
                email
                createdAt
                updatedAt
                totalPriceSet {
                  shopMoney {
                    amount
                    currencyCode
                  }
                }
                lineItems(first: 50) {
                  edges {
                    node {
                      id
                      title
                      quantity
                      variant {
                        id
                        product {
                          id
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      `;

      try {
        const response = await this.executeGraphQLRequest(async () => {
          const client = await this.getGraphQLClient();
          return await client.request(query, {
            variables: cursor ? { cursor } : {},
          });
        });

        this.handleGraphQLErrors(response);

        const orders = response.data.orders.edges.map((edge: any) => edge.node);
        allOrders.push(...orders);

        hasNextPage = response.data.orders.pageInfo.hasNextPage;
        cursor = response.data.orders.pageInfo.endCursor;
      } catch (error) {
        this.logError('Error fetching orders', error);
        throw new HttpException(
          'Unable to fetch orders from Shopify.',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }

    return allOrders;
  }

  /**
   * Sayımda ayrılmış gösterilecek, Shopify'da henüz gönderilmemiş kalemler.
   * Ön siparişteki ürünler rafta olmadığı, getirilmiş pickup ürünleri de
   * depodan çıktığı için dahil edilmez.
   */
  async getReservedStocks(
    stockLocation: number,
  ): Promise<ReservedStockEntry[]> {
    const unfulfilledLines: UnfulfilledLine[] = [];
    let hasNextPage = true;
    let cursor: string | null = null;

    while (hasNextPage) {
      const page = await this.fetchUnfulfilledLinesPage(cursor);
      unfulfilledLines.push(...page.lines);
      hasNextPage = page.hasNextPage;
      cursor = page.endCursor;
    }

    if (unfulfilledLines.length === 0) return [];

    const orders = await this.orderService.findByShopifyOrderLineItemIds(
      unfulfilledLines.map((line) => line.lineItemId),
    );
    const orderByLineItemId = new Map(
      orders.map((order) => [String(order.shopifyOrderLineItemId), order]),
    );

    return unfulfilledLines.flatMap((line) => {
      const order = orderByLineItemId.get(line.lineItemId);
      if (!isOrderOnShelf(order, stockLocation)) return [];
      return toReservedStockEntries(
        order.item,
        Math.min(line.quantity, order.quantity),
        { channel: 'shopify', orderNumber: line.orderName },
      );
    });
  }

  private async fetchUnfulfilledLinesPage(cursor: string | null): Promise<{
    lines: UnfulfilledLine[];
    endCursor: string | null;
    hasNextPage: boolean;
  }> {
    const query = `
      query GetUnfulfilledOrders($cursor: String) {
        orders(
          first: 250
          after: $cursor
          query: "fulfillment_status:unshipped OR fulfillment_status:partial"
        ) {
          pageInfo {
            hasNextPage
            endCursor
          }
          edges {
            node {
              name
              cancelledAt
              lineItems(first: 50) {
                pageInfo {
                  hasNextPage
                }
                edges {
                  node {
                    id
                    unfulfilledQuantity
                  }
                }
              }
            }
          }
        }
      }
    `;

    const response = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient();
      return await client.request(query, {
        variables: cursor ? { cursor } : {},
      });
    });
    this.handleGraphQLErrors(response);

    const lines: UnfulfilledLine[] = [];
    for (const { node: order } of response.data.orders.edges) {
      if (order.cancelledAt) continue;
      // Eksik kalem okunursa ayrılmış adet yanlış olur; hiç hesaplanmaması daha güvenli.
      if (order.lineItems.pageInfo.hasNextPage) {
        throw new Error(
          `Shopify order ${order.name} has more line items than fetched`,
        );
      }
      for (const { node: line } of order.lineItems.edges) {
        if (line.unfulfilledQuantity > 0) {
          lines.push({
            orderName: order.name,
            lineItemId: String(line.id).split('/').pop(),
            quantity: line.unfulfilledQuantity,
          });
        }
      }
    }

    return {
      lines,
      endCursor: response.data.orders.pageInfo.endCursor || null,
      hasNextPage: response.data.orders.pageInfo.hasNextPage,
    };
  }

  private async fetchCustomersPage(
    cursor: string | null,
    limit: number,
    search?: string,
  ): Promise<{
    customers: any[];
    endCursor: string | null;
    hasNextPage: boolean;
  }> {
    const query = `
      query GetCustomersPaginated($cursor: String, $limit: Int!, $query: String) {
        customers(
          first: $limit
          after: $cursor
          sortKey: CREATED_AT
          reverse: true
          query: $query
        ) {
          pageInfo {
            hasNextPage
            endCursor
          }
          edges {
            node {
              id
              firstName
              lastName
              defaultEmailAddress { emailAddress }
              defaultPhoneNumber { phoneNumber }
              emailMarketingConsent { marketingState }
              defaultAddress { address1 city province country zip }
              createdAt
              updatedAt
              numberOfOrders
              amountSpent { amount currencyCode }
              tags
            }
          }
        }
      }
    `;

    const response = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient();
      return await client.request(query, {
        variables: { cursor: cursor || null, limit, query: search || null },
      });
    });

    this.handleGraphQLErrors(response);

    return {
      customers: response.data.customers.edges.map((e: any) => e.node),
      endCursor: response.data.customers.pageInfo.endCursor || null,
      hasNextPage: response.data.customers.pageInfo.hasNextPage,
    };
  }

  private async fetchCustomersCount(search?: string): Promise<number> {
    const query = `
      query GetCustomersCount($query: String) {
        customersCount(query: $query) {
          count
        }
      }
    `;

    const response = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient();
      return await client.request(query, {
        variables: { query: search || null },
      });
    });

    this.handleGraphQLErrors(response);
    return response.data.customersCount.count;
  }

  async getCustomersPaginated(page: number, limit: number, search?: string) {
    const CURSOR_TTL = 1800;
    const searchKey = encodeURIComponent(search || '');
    const cursorCacheKey = `${RedisKeys.ShopifyCustomerCursors}:${searchKey}`;
    const countCacheKey = `${RedisKeys.ShopifyCustomerCount}:${searchKey}`;

    const cursors: Record<number, string> =
      (await this.redisService.get(cursorCacheKey)) || {};

    let cursor: string | null = null;
    if (page > 1) {
      if (cursors[page]) {
        cursor = cursors[page];
      } else {
        // Find last known cursor and traverse forward
        for (let p = page - 1; p >= 2; p--) {
          if (cursors[p]) {
            cursor = cursors[p];
            for (let traverse = p; traverse < page; traverse++) {
              const result = await this.fetchCustomersPage(
                cursor,
                limit,
                search,
              );
              if (!result.endCursor) break;
              cursor = result.endCursor;
              cursors[traverse + 1] = cursor;
            }
            break;
          }
        }
        // No known cursor at all — traverse from the start
        if (!cursor) {
          let traverseCursor: string | null = null;
          for (let traverse = 1; traverse < page; traverse++) {
            const result = await this.fetchCustomersPage(
              traverseCursor,
              limit,
              search,
            );
            if (!result.endCursor) break;
            traverseCursor = result.endCursor;
            cursors[traverse + 1] = traverseCursor;
          }
          cursor = traverseCursor;
        }
        await this.redisService.set(cursorCacheKey, cursors, CURSOR_TTL);
      }
    }

    const pageResult = await this.fetchCustomersPage(cursor, limit, search);

    if (pageResult.endCursor && pageResult.hasNextPage) {
      cursors[page + 1] = pageResult.endCursor;
      await this.redisService.set(cursorCacheKey, cursors, CURSOR_TTL);
    }

    let totalCount: number = await this.redisService.get(countCacheKey);
    if (!totalCount) {
      try {
        totalCount = await this.fetchCustomersCount(search);
        await this.redisService.set(countCacheKey, totalCount, CURSOR_TTL);
      } catch {
        totalCount = 0;
      }
    }

    // Fetch matching orders from our DB for all customers on this page
    const numericIds = pageResult.customers.map((c: any) =>
      c.id.split('/').pop(),
    );
    const orders = await this.orderService.findByShopifyCustomerIds(numericIds);

    const ordersByCustomerId = orders.reduce(
      (acc: Record<string, any[]>, order: any) => {
        const cid = order.shopifyCustomer?.id;
        if (cid) {
          if (!acc[cid]) acc[cid] = [];
          acc[cid].push({
            shopifyOrderNumber: order.shopifyOrderNumber ?? null,
            itemName: (order.item as any)?.name ?? null,
            quantity: order.quantity,
            unitPrice: order.unitPrice,
            createdAt: order.createdAt,
          });
        }
        return acc;
      },
      {},
    );

    const data = pageResult.customers.map((c: any) => ({
      ...c,
      orders: ordersByCustomerId[c.id.split('/').pop()] ?? [],
    }));

    return {
      data,
      totalCount,
      totalPages: Math.ceil(totalCount / limit),
      page,
      limit,
    };
  }

  async refreshCustomerCache(): Promise<{ success: boolean }> {
    await this.redisService.resetByPattern('shopify-customer-*');
    return { success: true };
  }

  async getCustomerById(numericId: string) {
    const gid = `gid://shopify/Customer/${numericId}`;
    const query = `
      query GetCustomerById($id: ID!) {
        customer(id: $id) {
          id
          firstName
          lastName
          defaultEmailAddress { emailAddress }
          defaultPhoneNumber { phoneNumber }
          emailMarketingConsent { marketingState }
          defaultAddress { address1 city province country zip }
          createdAt
          updatedAt
          numberOfOrders
          amountSpent { amount currencyCode }
          tags
        }
      }
    `;

    const response = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient();
      return await client.request(query, { variables: { id: gid } });
    });

    this.handleGraphQLErrors(response);

    const customer = response.data.customer;
    if (!customer) return null;

    const orders = await this.orderService.findByShopifyCustomerIds([
      numericId,
    ]);
    const orderList = orders.map((order: any) => ({
      shopifyOrderNumber: order.shopifyOrderNumber ?? null,
      itemName: (order.item as any)?.name ?? null,
      quantity: order.quantity,
      unitPrice: order.unitPrice,
      createdAt: order.createdAt,
    }));

    return { ...customer, orders: orderList };
  }

  async getAllCollections() {
    const query = `
      query GetCollections {
        collections(first: 250) {
          edges {
            node {
              id
              title
              handle
              description
              updatedAt
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query);
      });

      this.handleGraphQLErrors(response);

      return response.data.collections.edges.map((edge: any) => edge.node);
    } catch (error) {
      this.logError('Error fetching collections', error);
      throw new HttpException(
        'Unable to fetch collections from Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getAllLocations() {
    const query = `
      query GetLocations {
        locations(first: 250) {
          edges {
            node {
              id
              name
              address {
                address1
                address2
                city
                province
                country
                zip
              }
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query);
      });

      this.handleGraphQLErrors(response);

      return response.data.locations.edges.map((edge: any) => edge.node);
    } catch (error) {
      this.logError('Error fetching locations', error);
      throw new HttpException(
        'Unable to fetch locations from Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getAllPublications() {
    const query = `
      query GetPublications {
        publications(first: 250) {
          edges {
            node {
              id
              name
              supportsFuturePublishing
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query);
      });

      this.handleGraphQLErrors(response);

      return response.data.publications.edges.map((edge: any) => edge.node);
    } catch (error) {
      this.logError('Error fetching publications', error);
      throw new HttpException(
        'Unable to fetch publications from Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async getOnlineStorePublicationId(): Promise<string | null> {
    try {
      const publications = await this.getAllPublications();
      // Online Store genellikle "Online Store" veya benzer bir isimde olur
      const onlineStore = publications.find(
        (pub: any) =>
          pub.name?.toLowerCase().includes('online store') ||
          pub.name?.toLowerCase().includes('online-store'),
      );

      if (onlineStore) {
        this.logger.log(
          `Found Online Store publication with ID: ${onlineStore.id}`,
        );
        return onlineStore.id;
      }

      this.logger.warn('Online Store publication not found');
      return null;
    } catch (error) {
      this.logError('Error getting Online Store publication ID', error);
      return null;
    }
  }

  async getAllPublicationIdsExceptPOS(): Promise<string[]> {
    try {
      const publications = await this.getAllPublications();
      // POS (Point of Sale) dışındaki tüm kanalları al
      const nonPOSPublications = publications.filter(
        (pub: any) =>
          !pub.name?.toLowerCase().includes('point of sale') &&
          !pub.name?.toLowerCase().includes('pos'),
      );

      const publicationIds = nonPOSPublications.map((pub: any) => pub.id);

      this.logger.log(
        `Found ${publicationIds.length} non-POS publications:`,
        nonPOSPublications.map((pub: any) => pub.name).join(', '),
      );

      return publicationIds;
    } catch (error) {
      this.logError('Error getting non-POS publication IDs', error);
      return [];
    }
  }

  async publishProductToOnlineStore(productId: string): Promise<boolean> {
    try {
      const publicationIds = await this.getAllPublicationIdsExceptPOS();

      if (publicationIds.length === 0) {
        this.logger.warn(
          'Cannot publish product: No publications found (excluding POS)',
        );
        return false;
      }

      const formattedProductId = this.formatShopifyId('Product', productId);

      const mutation = `
        mutation publishablePublish($id: ID!, $input: [PublicationInput!]!) {
          publishablePublish(id: $id, input: $input) {
            publishable {
              availablePublicationsCount {
                count
              }
              resourcePublicationsCount {
                count
              }
            }
            userErrors {
              field
              message
            }
          }
        }
      `;

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            id: formattedProductId,
            input: publicationIds.map((publicationId) => ({ publicationId })),
          },
        });
      });

      this.handleGraphQLErrors(response, 'data.publishablePublish.userErrors');

      this.logger.log(
        `Product ${productId} successfully published to ${publicationIds.length} channels (excluding POS)`,
      );
      return true;
    } catch (error) {
      this.logError('Error publishing product to channels', error);
      return false;
    }
  }

  async createItemProduct(
    user: User,
    item: MenuItem,
    shopifyCollectionIds?: string[],
  ) {
    try {
      const category =
        typeof item.category === 'number'
          ? await this.menuService.findCategoryById(item.category)
          : item.category;
      const { productType, vendor } = shopifyTypeForItem(
        item.name,
        category?.name,
      );
      const createShopifyProductItem = {
        title: item.name,
        descriptionHtml: item.description?.trim() || '-',
        productType,
        ...(vendor && { vendor }),
        variants: [
          {
            price: item.price.toString(),
            inventoryManagement: 'SHOPIFY',
            inventoryPolicy: 'DENY',
          },
        ],
        images: [
          ...(item.imageUrl ? [{ src: item.imageUrl }] : []),
          ...(Array.isArray(item.productImages)
            ? item.productImages.map((url) => ({ src: url }))
            : []),
        ],
      };
      const shopifyProduct = await this.createProduct(
        createShopifyProductItem,
        shopifyCollectionIds,
      );
      if (shopifyProduct) {
        const productId = shopifyProduct.id.split('/').pop();
        const variantGlobalId = shopifyProduct.variants?.edges?.[0]?.node?.id;
        const variantId = variantGlobalId?.split('/')?.pop();
        if (!variantId) {
          this.logger.warn(
            `Shopify product created (${productId}) but variant ID could not be resolved.`,
          );
        }
        const updatedItem = {
          ...item.toObject(),
          shopifyId: productId,
          ...(variantId && { shopifyVariantId: variantId }),
        };
        await this.menuService.updateItem(user, item._id, updatedItem);

        // Stok takibini shopify arayüzünden elle açmamak için burada ürünün stok takibini açarak yolluyoruz.
        if (variantGlobalId) {
          await this.enableInventoryTracking(variantGlobalId);
        }

        const onlineStocks = await this.accountingService.findOnlineStocks(
          item.matchedProduct,
        );
        if (onlineStocks.length > 0 && variantId) {
          await this.updateProductStock(
            variantId,
            NEORAMA_DEPO_LOCATION,
            sumStockQuantity(onlineStocks),
          );
        }
      }
    } catch (error) {
      this.logError('Failed to create item product', error);
      throw new HttpException(
        'Failed to process item product due to an error.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async createProduct(productInput: any, collectionIds?: string[]) {
    const mutation = `
      mutation productCreate($input: ProductInput!) {
        productCreate(input: $input) {
          product {
            id
            title
            descriptionHtml
            productType
            variants(first: 1) {
              edges {
                node {
                  id
                  price
                  sku
                }
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      // Build input without variants and images in ProductInput
      const input: any = {
        title: productInput.title,
        descriptionHtml: productInput.descriptionHtml,
        productType: productInput.productType,
        ...(productInput.vendor && { vendor: productInput.vendor }),
        status: 'DRAFT',
      };

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { input },
        });
      });

      this.handleGraphQLErrors(response, 'data.productCreate.userErrors');

      const product = response.data.productCreate.product;

      // Update variant price if provided
      if (
        productInput.variants?.[0]?.price &&
        product.variants?.edges?.[0]?.node?.id
      ) {
        const variantId = product.variants.edges[0].node.id;
        await this.updateProductPrice(
          product.id.split('/').pop(),
          variantId,
          parseFloat(productInput.variants[0].price),
        );
      }

      // Add images if provided
      if (productInput.images?.length > 0 && product.id) {
        const productId = product.id.split('/').pop();
        const imageUrls = productInput.images.map((img: any) => img.src);
        await this.createProductImages(productId, imageUrls);
      }

      // Add product to collections if provided
      if (collectionIds?.length > 0 && product.id) {
        const productId = product.id.split('/').pop();
        for (const collectionId of collectionIds) {
          await this.addProductToCollection(collectionId, productId);
        }
      }

      // Publish product to Online Store
      if (product.id) {
        const productId = product.id.split('/').pop();
        await this.publishProductToOnlineStore(productId);
      }

      return product;
    } catch (error) {
      this.logError('Error creating product', error);
      throw new HttpException(
        'Unable to create product in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async enableInventoryTracking(variantId: string): Promise<boolean> {
    // Get inventoryItemId from variant
    const variantQuery = `
      query GetVariant($id: ID!) {
        productVariant(id: $id) {
          id
          inventoryItem {
            id
            tracked
          }
        }
      }
    `;

    try {
      const variantResponse = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(variantQuery, {
          variables: {
            id: this.formatShopifyId('ProductVariant', variantId),
          },
        });
      });

      if (!variantResponse.data.productVariant) {
        this.handleGraphQLErrors(variantResponse);
      }

      const inventoryItem = variantResponse.data.productVariant.inventoryItem;

      // Skip if already tracked
      if (inventoryItem.tracked) {
        console.log('Inventory tracking is already enabled');
        return true;
      }

      // Enable tracking
      const mutation = `
        mutation inventoryItemUpdate($id: ID!, $input: InventoryItemInput!) {
          inventoryItemUpdate(id: $id, input: $input) {
            inventoryItem {
              id
              tracked
            }
            userErrors {
              field
              message
            }
          }
        }
      `;

      const updateResponse = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            id: inventoryItem.id,
            input: {
              tracked: true,
            },
          },
        });
      });

      this.handleGraphQLErrors(
        updateResponse,
        'data.inventoryItemUpdate.userErrors',
      );
      console.log('Inventory tracking enabled successfully');
      return true;
    } catch (error) {
      this.logError('Error enabling inventory tracking', error);
      return false;
    }
  }

  private async resolveInventoryContext(
    variantId: string,
    stockLocationId: number,
  ): Promise<{ inventoryItemId: string; locationId: string } | null> {
    if (!variantId) {
      this.logError('variantId is required for inventory operation', {
        variantId,
        stockLocationId,
      });
      return null;
    }

    const foundLocation = await this.locationService.findLocationById(
      stockLocationId,
    );
    if (!foundLocation?.shopifyId) {
      this.logger.log(
        `Stock Location with ID ${stockLocationId} not found or does not have shopify id`,
      );
      return null;
    }

    const variantQuery = `
      query GetVariant($id: ID!) {
        productVariant(id: $id) {
          id
          inventoryItem {
            id
          }
        }
      }
    `;

    try {
      const variantResponse = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(variantQuery, {
          variables: { id: this.formatShopifyId('ProductVariant', variantId) },
        });
      });

      if (!variantResponse.data?.productVariant) {
        this.handleGraphQLErrors(variantResponse);
        return null;
      }

      return {
        inventoryItemId: variantResponse.data.productVariant.inventoryItem.id,
        locationId: foundLocation.shopifyId,
      };
    } catch (error) {
      this.logError('Error fetching variant for inventory operation', error);
      return null;
    }
  }

  async updateProductStock(
    variantId: string,
    stockLocationId: number,
    stockCount: number,
    isInvalidateProductCache = true,
  ): Promise<boolean> {
    const ctx = await this.resolveInventoryContext(variantId, stockLocationId);
    if (!ctx) return false;

    const mutation = `
      mutation inventorySetOnHandQuantities($input: InventorySetOnHandQuantitiesInput!) {
        inventorySetOnHandQuantities(input: $input) {
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            input: {
              reason: 'correction',
              setQuantities: [
                {
                  inventoryItemId: ctx.inventoryItemId,
                  locationId: this.formatShopifyId('Location', ctx.locationId),
                  quantity: stockCount,
                },
              ],
            },
          },
        });
      });

      try {
        this.handleGraphQLErrors(
          response,
          'data.inventorySetOnHandQuantities.userErrors',
        );
      } catch (error) {
        this.logError('Failed to update stock', error);
        return false;
      }

      this.logger.log('Stock updated successfully.');
      if (isInvalidateProductCache) {
        await this.websocketGateway.emitShopifyProductStockChanged();
      }
      return true;
    } catch (error) {
      this.logError('Error updating stock', error);
      return false;
    }
  }

  // Sets "available" directly; Shopify recalculates on_hand = available + committed.
  // Use this instead of updateProductStock when syncing from internal stock changes
  // so that pending Shopify orders (committed) are not incorrectly subtracted from on_hand.
  async setProductAvailableStock(
    variantId: string,
    stockLocationId: number,
    stockCount: number,
    isInvalidateProductCache = true,
  ): Promise<boolean> {
    const ctx = await this.resolveInventoryContext(variantId, stockLocationId);
    if (!ctx) return false;

    const mutation = `
      mutation inventorySetQuantities($input: InventorySetQuantitiesInput!) {
        inventorySetQuantities(input: $input) {
          inventoryAdjustmentGroup {
            reason
            changes {
              name
              delta
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            input: {
              reason: 'correction',
              name: 'available',
              ignoreCompareQuantity: true,
              quantities: [
                {
                  inventoryItemId: ctx.inventoryItemId,
                  locationId: this.formatShopifyId('Location', ctx.locationId),
                  quantity: stockCount,
                },
              ],
            },
          },
        });
      });

      try {
        this.handleGraphQLErrors(
          response,
          'data.inventorySetQuantities.userErrors',
        );
      } catch (error) {
        this.logError('Failed to set available stock', error);
        return false;
      }

      this.logger.log('Available stock set successfully.');
      if (isInvalidateProductCache) {
        await this.websocketGateway.emitShopifyProductStockChanged();
      }
      return true;
    } catch (error) {
      this.logError('Error setting available stock', error);
      return false;
    }
  }

  async updateProductImages(itemId: number): Promise<void> {
    const item = await this.menuService.findItemById(itemId);
    if (!item) {
      throw new HttpException(
        `Menu item with ID ${itemId} not found`,
        HttpStatus.NOT_FOUND,
      );
    }
    if (!item.shopifyId) {
      throw new HttpException(
        `Menu item with ID ${itemId} does not have a Shopify ID`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const urls: string[] = [];
    if (item.imageUrl) {
      urls.push(item.imageUrl);
    }
    item.productImages?.forEach((url) => urls.push(url));

    const productId = this.formatShopifyId('Product', item.shopifyId);
    const product = await this.getProductById(productId);
    if (!product) {
      throw new HttpException(
        `Shopify product not found for ID ${item.shopifyId}`,
        HttpStatus.NOT_FOUND,
      );
    }

    try {
      await this.createProductImages(item.shopifyId, urls);
      this.logger.log(
        `Successfully updated images for product ${item.shopifyId}`,
      );
    } catch (err) {
      this.logError(`Failed to push images for product ${item.shopifyId}`, err);
      throw new HttpException(
        'Unable to upload product images.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // Menü kaleminde shopifyVariantId yoksa (eski kayıtlar, elle bağlananlar) ürünün ilk varyantını bulur ve DB'ye yazar.
  async resolveVariantId(
    productId: string,
    knownVariantId?: string,
  ): Promise<string | undefined> {
    if (knownVariantId) {
      return knownVariantId;
    }

    const product = await this.getProductById(productId);
    const variantId = product?.variants?.edges?.[0]?.node?.id?.split('/').pop();
    if (!variantId) {
      this.logger.warn(`No variant found for product ${productId}`);
      return undefined;
    }

    try {
      await this.menuService.bulkUpdateShopifyVariantIds(
        new Map([[productId, variantId]]),
      );
    } catch (error) {
      this.logError('Error saving variant ID to database', error);
    }
    return variantId;
  }

  async updateProductPrice(
    productId: string,
    variantId: string,
    newPrice: number,
  ): Promise<boolean> {
    const mutation = `
      mutation productVariantsBulkUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) {
          productVariants {
            id
            price
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const formattedProductId = this.formatShopifyId('Product', productId);
      const formattedVariantId = this.formatShopifyId(
        'ProductVariant',
        variantId,
      );

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            productId: formattedProductId,
            variants: [
              {
                id: formattedVariantId,
                price: newPrice.toString(),
              },
            ],
          },
        });
      });

      try {
        this.handleGraphQLErrors(
          response,
          'data.productVariantsBulkUpdate.userErrors',
        );
      } catch (error) {
        this.logError('Failed to update price', error);
        return false;
      }

      this.logger.log(`Shopify ${productId} price updated successfully.`);
      await this.websocketGateway.emitShopifyProductPriceChanged();
      return true;
    } catch (error) {
      this.logError('Error updating price', error);
      throw new HttpException(
        'Unable to update product price.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private chunk<T>(arr: T[], size: number): T[][] {
    const res: T[][] = [];
    for (let i = 0; i < arr.length; i += size) {
      res.push(arr.slice(i, i + size));
    }
    return res;
  }

  async bulkUpdatePricesForProducts(
    items: Array<{
      productId: string;
      variantId: string;
      price: number | string;
    }>,
  ): Promise<void> {
    // if (process.env.NODE_ENV !== 'production') return;

    if (items.length === 0) {
      this.logger.log('No products to update');
      return;
    }

    const mutation = `
      mutation productVariantsBulkUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $productId, variants: $variants) {
          productVariants {
            id
            price
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    // Group items by productId since each mutation updates variants for a single product
    const productMap = new Map<
      string,
      Array<{ variantId: string; price: number }>
    >();

    // Track variant IDs that need to be saved to DB (productId -> variantId mapping)
    const variantIdsToSave = new Map<string, string>();

    // First, get all products to fetch variant IDs if needed
    const allProducts = await this.getAllProducts();
    const productCache = new Map<string, any>();
    allProducts.forEach((product) => {
      const productId = product.id.split('/').pop();
      if (productId) {
        productCache.set(productId, product);
      }
    });

    let skippedCount = 0;
    for (const item of items) {
      if (!item.productId || item.price == null) {
        continue;
      }

      const price = Number(item.price);
      if (isNaN(price)) {
        this.logger.warn(
          `Invalid price for product ${item.productId}: ${item.price}`,
        );
        continue;
      }

      // If variantId is not provided, get the first variant from the product
      let variantId = item.variantId;
      const product = productCache.get(item.productId);

      if (!variantId) {
        if (product?.variants?.edges?.[0]?.node?.id) {
          variantId = product.variants.edges[0].node.id.split('/').pop();
          // Track this variantId to save to DB later
          variantIdsToSave.set(item.productId, variantId);
        } else {
          this.logger.warn(
            `No variant found for product ${item.productId}, skipping`,
          );
          continue;
        }
      }

      // Check if price needs to be updated by comparing with current Shopify price
      if (product?.variants?.edges) {
        const variant = product.variants.edges.find(
          (v: any) => v.node.id.split('/').pop() === variantId,
        );

        if (variant?.node?.price) {
          const currentPrice = parseFloat(variant.node.price);
          // Compare prices with small tolerance for floating point comparison
          if (Math.abs(currentPrice - price) < 0.01) {
            // Price is the same (or very close), skip update
            skippedCount++;
            this.logger.debug(
              `Price unchanged for product ${item.productId} (${currentPrice} = ${price}), skipping update`,
            );
            continue;
          }
        }
      }

      if (!productMap.has(item.productId)) {
        productMap.set(item.productId, []);
      }
      productMap.get(item.productId)!.push({
        variantId: variantId!,
        price,
      });
    }

    if (skippedCount > 0) {
      this.logger.log(`Skipped ${skippedCount} products with unchanged prices`);
    }

    // Process in batches to avoid overwhelming the API
    // Reduced batch size and added sequential processing with delays to avoid rate limiting
    const batchSize = 50;
    const productEntries = Array.from(productMap.entries());
    const batches = this.chunk(productEntries, batchSize);

    this.logger.log(
      `Updating prices for ${productEntries.length} products in ${batches.length} batches (${batchSize} per batch)`,
    );

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      const batch = batches[batchIndex];

      // Process products sequentially within each batch to avoid rate limiting
      for (let i = 0; i < batch.length; i++) {
        const [productId, variants] = batch[i];
        try {
          const formattedProductId = this.formatShopifyId('Product', productId);
          const formattedVariants = variants.map((v) => ({
            id: this.formatShopifyId('ProductVariant', v.variantId),
            price: v.price.toString(),
          }));

          const response = await this.executeGraphQLRequest(
            async () => {
              const client = await this.getGraphQLClient();
              return await client.request(mutation, {
                variables: {
                  productId: formattedProductId,
                  variants: formattedVariants,
                },
              });
            },
            3, // max retries for rate limiting
          );

          try {
            this.handleGraphQLErrors(
              response,
              'data.productVariantsBulkUpdate.userErrors',
            );
            this.logger.debug(
              `Updated price for product ${productId} with ${variants.length} variant(s)`,
            );
          } catch (error) {
            this.logError(
              `Failed to update price for product ${productId}`,
              error,
            );
          }
        } catch (error) {
          this.logError(`Error updating price for product ${productId}`, error);
        }
      }

      this.logger.log(`Batch ${batchIndex + 1}/${batches.length} completed`);
    }

    this.logger.log('Bulk price update completed');

    // Save variant IDs to DB if any were found (bulk update)
    if (variantIdsToSave.size > 0) {
      try {
        await this.menuService.bulkUpdateShopifyVariantIds(variantIdsToSave);
        this.logger.log(
          `Saved ${variantIdsToSave.size} variant IDs to database`,
        );
      } catch (error) {
        this.logError('Error saving variant IDs to database', error);
        // Don't throw, just log the error - price updates were successful
      }
    }
    await this.websocketGateway.emitShopifyProductPriceChanged();
  }

  async createProductImages(productId: string, imageArray: string[]) {
    for (let i = 0; i < imageArray.length; i++) {
      const mutation = `
        mutation productCreateMedia($productId: ID!, $media: [CreateMediaInput!]!) {
          productCreateMedia(productId: $productId, media: $media) {
            media {
              id
              ... on MediaImage {
                image {
                  url
                }
              }
            }
            userErrors {
              field
              message
            }
          }
        }
      `;

      try {
        const response = await this.executeGraphQLRequest(async () => {
          const client = await this.getGraphQLClient();
          return await client.request(mutation, {
            variables: {
              productId: this.formatShopifyId('Product', productId),
              media: [
                {
                  originalSource: imageArray[i],
                  mediaContentType: 'IMAGE',
                },
              ],
            },
          });
        });

        this.handleGraphQLErrors(
          response,
          'data.productCreateMedia.userErrors',
        );
        this.logger.log(`Image ${i + 1} uploaded successfully`);
      } catch (error) {
        this.logError(`Error uploading image ${i + 1}`, error);
        throw new HttpException(
          `Unable to upload image ${i + 1} to Shopify.`,
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }
  }

  async addProductToCollection(collectionId: string, productId: string) {
    const mutation = `
      mutation collectionAddProducts($id: ID!, $productIds: [ID!]!) {
        collectionAddProducts(id: $id, productIds: $productIds) {
          collection {
            id
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            id: this.formatShopifyId('Collection', collectionId),
            productIds: [this.formatShopifyId('Product', productId)],
          },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.collectionAddProducts.userErrors',
      );
      this.logger.log(
        `Product ${productId} added to collection ${collectionId} successfully`,
      );
    } catch (error) {
      this.logError(
        `Error adding product to collection ${collectionId}`,
        error,
      );
      throw new HttpException(
        `Unable to add product to collection ${collectionId}.`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Update order with fulfillment order ID
   * Used when the initial webhook didn't have the fulfillment order ID yet
   */
  async updateOrderWithFulfillmentOrderId(
    shopifyOrderLineItemId: string,
  ): Promise<boolean> {
    try {
      // Find the order by line item ID
      const order = await this.orderService.findByShopifyOrderLineItemId(
        shopifyOrderLineItemId,
      );

      if (!order) {
        this.logger.warn(
          `Order not found for line item ID: ${shopifyOrderLineItemId}`,
        );
        return false;
      }

      // If already has fulfillment order ID, no need to update
      if (order.shopifyFulfillmentOrderId) {
        this.logger.log(
          `Order ${order._id} already has fulfillment order ID: ${order.shopifyFulfillmentOrderId}`,
        );
        return true;
      }

      // Get fulfillment orders
      const fulfillmentOrders = await this.getFulfillmentOrdersForOrder(
        order.shopifyOrderId,
      );

      if (fulfillmentOrders.length === 0) {
        this.logger.warn(
          `No fulfillment orders found for Shopify order ${order.shopifyOrderId}`,
        );
        return false;
      }

      // Find the matching fulfillment order for this line item
      for (const fulfillmentOrder of fulfillmentOrders) {
        for (const lineItemEdge of fulfillmentOrder.lineItems?.edges || []) {
          const lineItemId = lineItemEdge.node.lineItem.id.split('/').pop();
          if (lineItemId === shopifyOrderLineItemId) {
            const fulfillmentOrderId = fulfillmentOrder.id.split('/').pop();
            // Update the order directly without triggering side effects
            await this.orderService.updateOrderByIdDirect(order._id, {
              shopifyFulfillmentOrderId: fulfillmentOrderId,
            });
            this.logger.log(
              `Updated order ${order._id} with fulfillment order ID: ${fulfillmentOrderId}`,
            );
            return true;
          }
        }
      }

      this.logger.warn(
        `No matching fulfillment order found for line item ${shopifyOrderLineItemId}`,
      );
      return false;
    } catch (error) {
      this.logError('Error updating order with fulfillment order ID', error);
      return false;
    }
  }

  /**
   * Create a fulfillment event to mark as picked up / delivered
   */
  async createFulfillmentEvent(
    fulfillmentId: string,
    status: 'DELIVERED' = 'DELIVERED',
  ): Promise<any> {
    const mutation = `
      mutation CreateFulfillmentEvent($fulfillmentEvent: FulfillmentEventInput!) {
        fulfillmentEventCreate(fulfillmentEvent: $fulfillmentEvent) {
          fulfillmentEvent {
            id
            status
            happenedAt
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const formattedFulfillmentId = fulfillmentId.includes('gid://')
        ? fulfillmentId
        : `gid://shopify/Fulfillment/${fulfillmentId}`;

      this.logger.log(
        `Creating fulfillment event (${status}) for fulfillment ${formattedFulfillmentId}`,
      );

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            fulfillmentEvent: {
              fulfillmentId: formattedFulfillmentId,
              status: status,
              happenedAt: new Date().toISOString(),
            },
          },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.fulfillmentEventCreate.userErrors',
      );

      this.logger.log(
        'Fulfillment event created successfully:',
        response.data.fulfillmentEventCreate.fulfillmentEvent,
      );

      return response.data.fulfillmentEventCreate.fulfillmentEvent;
    } catch (error) {
      this.logError('Error creating fulfillment event', error);
      throw new HttpException(
        'Unable to create fulfillment event in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Cancel an existing fulfillment to make the order fulfillable again
   */
  async cancelFulfillment(fulfillmentId: string): Promise<any> {
    const mutation = `
      mutation CancelFulfillment($id: ID!) {
        fulfillmentCancel(id: $id) {
          fulfillment {
            id
            status
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const formattedFulfillmentId = fulfillmentId.includes('gid://')
        ? fulfillmentId
        : `gid://shopify/Fulfillment/${fulfillmentId}`;

      this.logger.log(`Cancelling fulfillment ${formattedFulfillmentId}`);

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            id: formattedFulfillmentId,
          },
        });
      });

      this.handleGraphQLErrors(response, 'data.fulfillmentCancel.userErrors');

      this.logger.log(
        'Fulfillment cancelled successfully:',
        response.data.fulfillmentCancel.fulfillment,
      );

      return response.data.fulfillmentCancel.fulfillment;
    } catch (error) {
      this.logError('Error cancelling fulfillment', error);
      throw new HttpException(
        'Unable to cancel fulfillment in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Create a fulfillment for a pickup order using the Shopify Order ID
   * Automatically fetches the first fulfillment order and creates fulfillment
   * Then marks it as picked up
   */
  /**
   * Teslim alınan ürünleri fulfill eder. İlk PICK_UP paketini körlemesine
   * kapatmak yerine, kalan tüm satırları teslim alınmış paketleri kapatır.
   */
  async createFulfillmentForPickupOrder(
    shopifyOrderId: string,
    pickedLineItemIds: string[],
    notifyCustomer = false,
  ): Promise<any[]> {
    try {
      const raw = await this.getFulfillmentOrdersForOrder(shopifyOrderId);
      const plan = planPickupFulfillment(
        pickedLineItemIds,
        toPickupFulfillmentOrders(raw),
      );

      if (plan.fulfillmentOrderIds.length === 0) {
        this.logger.log(
          `No fulfillment created for Shopify order ${shopifyOrderId}: ${plan.noopReason}`,
        );
        return [];
      }

      const fulfillments: any[] = [];

      for (const fulfillmentOrderId of plan.fulfillmentOrderIds) {
        const fulfillment = await this.createFulfillmentForPickup(
          fulfillmentOrderId,
          notifyCustomer,
        );

        if (fulfillment?.id) {
          try {
            await this.createFulfillmentEvent(fulfillment.id, 'DELIVERED');
            this.logger.log(
              `Marked fulfillment ${fulfillment.id} as DELIVERED`,
            );
          } catch (eventError) {
            this.logger.error(
              'Failed to create fulfillment event, but fulfillment was created successfully',
              eventError,
            );
            // Don't throw - fulfillment was created successfully
          }
          fulfillments.push(fulfillment);
        }
      }

      return fulfillments;
    } catch (error) {
      this.logError(
        `Error creating fulfillment for pickup order ${shopifyOrderId}`,
        error,
      );
      throw error;
    }
  }

  /**
   * Belirtilen satırlar yeni bir pakete gider, orijinal id kalanları tutar.
   * Cevaptaki id'ler yanıltıcı olduğu için hiçbir şey döndürülmez; çağıran
   * taraf paketleri yeniden okuyup içeriğe göre eşleştirir.
   */
  async splitFulfillmentOrder(
    fulfillmentOrderId: string,
    fulfillmentOrderLineItems: { id: string; quantity: number }[],
  ): Promise<void> {
    // Argüman adı `fulfillmentOrderSplits` (fulfillmentOrderMerge ise
    // `fulfillmentOrderMergeInputs` alıyor). Şemadan doğrulandı.
    const mutation = `
      mutation SplitFulfillmentOrder($input: FulfillmentOrderSplitInput!) {
        fulfillmentOrderSplit(fulfillmentOrderSplits: [$input]) {
          userErrors {
            field
            message
          }
        }
      }
    `;

    const response = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient();
      return await client.request(mutation, {
        variables: {
          input: {
            fulfillmentOrderId,
            fulfillmentOrderLineItems,
          },
        },
      });
    });

    this.handleGraphQLErrors(response, 'data.fulfillmentOrderSplit.userErrors');

    this.logger.log(
      `Fulfillment order ${fulfillmentOrderId} split into two packages`,
    );
  }

  /**
   * Getirilen ürünleri "teslim alıma hazır" işaretler; gerekirse önce paketi
   * böler. Shopify bu işaretleme üzerine müşteriye mail gönderir.
   */
  async markPickupOrderReadyForPickup(
    shopifyOrderId: string,
    lines: PickupLine[],
  ): Promise<{ prepared: string[]; noopReason?: string }> {
    const mutation = `
      mutation MarkReadyForPickup($input: FulfillmentOrderLineItemsPreparedForPickupInput!) {
        fulfillmentOrderLineItemsPreparedForPickup(input: $input) {
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const raw = await this.getFulfillmentOrdersForOrder(shopifyOrderId);
      const plan = planPickupReadiness(lines, toPickupFulfillmentOrders(raw));

      if (plan.actions.length === 0) {
        this.logger.log(
          `No ready-for-pickup action for Shopify order ${shopifyOrderId}: ${plan.noopReason}`,
        );
        return { prepared: [], noopReason: plan.noopReason };
      }

      const prepared = await executePickupReadiness(plan.actions, {
        split: (fulfillmentOrderId, lineItems) =>
          this.splitFulfillmentOrder(fulfillmentOrderId, lineItems),

        reload: async () =>
          toPickupFulfillmentOrders(
            await this.getFulfillmentOrdersForOrder(shopifyOrderId),
          ),

        prepare: async (fulfillmentOrderId) => {
          const response = await this.executeGraphQLRequest(async () => {
            const client = await this.getGraphQLClient();
            return await client.request(mutation, {
              variables: {
                input: {
                  lineItemsByFulfillmentOrder: [{ fulfillmentOrderId }],
                },
              },
            });
          });

          this.handleGraphQLErrors(
            response,
            'data.fulfillmentOrderLineItemsPreparedForPickup.userErrors',
          );

          this.logger.log(
            `Fulfillment order ${fulfillmentOrderId} marked ready for pickup (Shopify order ${shopifyOrderId})`,
          );
        },
      });

      return { prepared };
    } catch (error) {
      this.logError(
        `Error marking Shopify order ${shopifyOrderId} as ready for pickup`,
        error,
      );
      throw new HttpException(
        'Unable to mark order as ready for pickup in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Create a fulfillment for a pickup order using fulfillment order ID
   * Marks the order as "fulfilled" in Shopify
   */
  async createFulfillmentForPickup(
    fulfillmentOrderId: string,
    notifyCustomer = false,
  ): Promise<any> {
    const mutation = `
      mutation FulfillPickupOrder($fulfillmentOrderId: ID!, $notifyCustomer: Boolean!) {
        fulfillmentCreate(
          fulfillment: {
            notifyCustomer: $notifyCustomer
            lineItemsByFulfillmentOrder: [
              {
                fulfillmentOrderId: $fulfillmentOrderId
              }
            ]
          }
        ) {
          fulfillment {
            id
            status
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const formattedFulfillmentOrderId = fulfillmentOrderId.includes('gid://')
        ? fulfillmentOrderId
        : `gid://shopify/FulfillmentOrder/${fulfillmentOrderId}`;

      this.logger.log(
        `Creating fulfillment for pickup order with fulfillment order ID: ${formattedFulfillmentOrderId}`,
      );

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            fulfillmentOrderId: formattedFulfillmentOrderId,
            notifyCustomer: notifyCustomer,
          },
        });
      });

      this.handleGraphQLErrors(response, 'data.fulfillmentCreate.userErrors');

      this.logger.log(
        'Fulfillment created successfully:',
        response.data.fulfillmentCreate.fulfillment,
      );

      return response.data.fulfillmentCreate.fulfillment;
    } catch (error) {
      this.logError('Error creating fulfillment', error);
      throw new HttpException(
        'Unable to create fulfillment in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /** Ön sipariş kopyası için orijinal siparişten müşteri, e-posta ve kargo adresi. */
  async getPreOrderShipmentSource(
    shopifyOrderId: string,
  ): Promise<ShipmentSource> {
    const query = `
      query GetPreOrderShipmentSource($id: ID!) {
        order(id: $id) {
          name
          email
          customer { id }
          shippingAddress {
            firstName
            lastName
            company
            address1
            address2
            city
            provinceCode
            zip
            countryCodeV2
            phone
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query, {
          variables: { id: `gid://shopify/Order/${shopifyOrderId}` },
        });
      });

      this.handleGraphQLErrors(response);

      const order = response.data.order;
      if (!order) {
        throw new HttpException(
          'Shopify order not found',
          HttpStatus.NOT_FOUND,
        );
      }
      const address = order.shippingAddress;

      return {
        orderNumber: String(order.name).replace('#', ''),
        customerId: order.customer?.id ?? undefined,
        email: order.email ?? undefined,
        shippingAddress: address
          ? {
              firstName: address.firstName ?? undefined,
              lastName: address.lastName ?? undefined,
              company: address.company ?? undefined,
              address1: address.address1 ?? undefined,
              address2: address.address2 ?? undefined,
              city: address.city ?? undefined,
              provinceCode: address.provinceCode ?? undefined,
              zip: address.zip ?? undefined,
              countryCode: address.countryCodeV2 ?? undefined,
              phone: address.phone ?? undefined,
            }
          : undefined,
      };
    } catch (error) {
      this.logError('Error fetching pre-order shipment source', error);
      throw new HttpException(
        'Unable to fetch Shopify order.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /** 0 TL kopya; müşteriye sipariş/kargo e-postası gitmez. */
  async createPreOrderShipmentOrder(
    input: PreOrderShipmentOrderInput,
  ): Promise<{ id: string; name: string }> {
    const mutation = `
      mutation CreatePreOrderShipmentOrder($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
        orderCreate(order: $order, options: $options) {
          order { id name }
          userErrors { field message }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            order: input,
            options: { sendReceipt: false, sendFulfillmentReceipt: false },
          },
        });
      });

      this.handleGraphQLErrors(response, 'data.orderCreate.userErrors');

      const order = response.data.orderCreate.order;
      return { id: String(order.id).split('/').pop(), name: order.name };
    } catch (error) {
      this.logError('Error creating pre-order shipment order', error);
      throw new HttpException(
        'Unable to create pre-order shipment order in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /** Orijinalde yalnızca verilen satırları takip numarasıyla kapatır; müşteriye bildirim yok. */
  async createFulfillmentWithTracking(
    input: ShipmentFulfillmentInput,
    tracking: ShipmentTracking,
  ): Promise<string> {
    const mutation = `
      mutation FulfillPreOrderShipment($fulfillment: FulfillmentInput!) {
        fulfillmentCreate(fulfillment: $fulfillment) {
          fulfillment { id }
          userErrors { field message }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            fulfillment: {
              notifyCustomer: false,
              trackingInfo: {
                number: tracking.number,
                ...(tracking.company ? { company: tracking.company } : {}),
              },
              lineItemsByFulfillmentOrder: [
                {
                  fulfillmentOrderId: input.fulfillmentOrderId,
                  fulfillmentOrderLineItems: input.fulfillmentOrderLineItems,
                },
              ],
            },
          },
        });
      });

      this.handleGraphQLErrors(response, 'data.fulfillmentCreate.userErrors');

      return String(response.data.fulfillmentCreate.fulfillment.id)
        .split('/')
        .pop();
    } catch (error) {
      this.logError('Error creating pre-order shipment fulfillment', error);
      throw new HttpException(
        'Unable to create fulfillment in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Get fulfillment order IDs for a given Shopify order
   */
  async getFulfillmentOrdersForOrder(orderId: string): Promise<any[]> {
    const query = `
      query GetFulfillmentOrders($orderId: ID!) {
        order(id: $orderId) {
          id
          fulfillmentOrders(first: 10) {
            edges {
              node {
                id
                status
                deliveryMethod {
                  methodType
                }
                lineItems(first: 50) {
                  edges {
                    node {
                      id
                      remainingQuantity
                      totalQuantity
                      lineItem {
                        id
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    `;

    try {
      const formattedOrderId = orderId.includes('gid://')
        ? orderId
        : `gid://shopify/Order/${orderId}`;

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query, {
          variables: { orderId: formattedOrderId },
        });
      });

      this.handleGraphQLErrors(response);

      return response.data.order.fulfillmentOrders.edges.map(
        (edge: any) => edge.node,
      );
    } catch (error) {
      this.logError('Error fetching fulfillment orders', error);
      return [];
    }
  }

  async orderCreateWebHook(data?: any) {
    const startTime = Date.now();
    this.logger.log('Processing Shopify order webhook...');
    this.logger.debug('Webhook data:', data);

    let webhookLog: any = null;
    try {
      if (!data) {
        throw new HttpException(
          'Invalid request: Missing data',
          HttpStatus.BAD_REQUEST,
        );
      }

      // Log webhook request - await to ensure it's saved before processing
      webhookLog = await this.webhookLogService.logWebhookRequest(
        WebhookSource.SHOPIFY,
        'order-create-webhook',
        data,
      );

      const lineItems = data?.line_items ?? [];
      const constantUser = await this.userService.findByIdWithoutPopulate('dv');

      if (!constantUser) {
        throw new HttpException(
          'Constant user not found',
          HttpStatus.BAD_REQUEST,
        );
      }

      if (lineItems.length === 0) {
        this.logger.log('No line items to process');
        const response = {
          success: false,
          message: 'No line items to process',
          ordersCreated: 0,
          orderIds: [],
        };

        // Update webhook log (fire-and-forget)
        if (webhookLog) {
          this.webhookLogService
            .updateWebhookResponse(
              webhookLog._id,
              response,
              HttpStatus.OK,
              WebhookStatus.ORDER_NOT_CREATED,
              'No line items to process',
              undefined,
              data?.id?.toString(),
              startTime,
            )
            .catch((error) => {
              this.logger.error('Error updating webhook log:', error);
            });
        }

        return response;
      }

      // Get fulfillment orders for this order to map line items to fulfillment orders
      // Retry a few times because Shopify creates fulfillment orders asynchronously
      let fulfillmentOrders = [];
      const maxRetries = 3;
      const retryDelay = 2000; // 2 seconds

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        fulfillmentOrders = await this.getFulfillmentOrdersForOrder(
          data?.admin_graphql_api_id || data?.id?.toString(),
        );

        if (fulfillmentOrders.length > 0) {
          this.logger.log(
            `Fetched ${
              fulfillmentOrders.length
            } fulfillment orders on attempt ${attempt + 1}`,
          );
          break;
        }

        if (attempt < maxRetries - 1) {
          this.logger.log(
            `No fulfillment orders found, retrying in ${retryDelay}ms (attempt ${
              attempt + 1
            }/${maxRetries})`,
          );
          await this.sleep(retryDelay);
        }
      }

      if (fulfillmentOrders.length === 0) {
        this.logger.warn(
          'No fulfillment orders found after retries. Order will be created without fulfillment order ID.',
        );
      }

      // Create a mapping of line item ID to fulfillment order ID
      const lineItemToFulfillmentOrderMap = new Map<string, string>();
      for (const fulfillmentOrder of fulfillmentOrders) {
        for (const lineItemEdge of fulfillmentOrder.lineItems?.edges || []) {
          const lineItemId = lineItemEdge.node.lineItem.id.split('/').pop();
          lineItemToFulfillmentOrderMap.set(
            lineItemId,
            fulfillmentOrder.id.split('/').pop(),
          );
        }
      }

      if (
        data?.financial_status !== 'paid' &&
        data?.financial_status !== 'pending'
      ) {
        this.logger.log(
          `Skipping order as financial status is not 'paid' or 'pending'`,
        );
        const response = {
          success: false,
          message: `Skipping order as financial status is not 'paid' or 'pending'`,
          ordersCreated: 0,
          orderIds: [],
        };

        // Update webhook log (fire-and-forget)
        if (webhookLog) {
          this.webhookLogService
            .updateWebhookResponse(
              webhookLog._id,
              response,
              HttpStatus.OK,
              WebhookStatus.ORDER_NOT_CREATED,
              `Financial status: ${data?.financial_status}`,
              undefined,
              data?.id?.toString(),
              startTime,
            )
            .catch((error) => {
              this.logger.error('Error updating webhook log:', error);
            });
        }

        return response;
      }

      // Get payment method once (outside the loop)
      // If order has payment_terms (e.g. "Due on receipt" / "Daha sonra ödenecek"),
      // payment_gateway_names will be empty - use 'bank_transfer' in that case.
      const hasPaymentTerms = !!data?.payment_terms;
      const foundPaymentMethod = hasPaymentTerms
        ? null
        : await this.accountingService.findPaymentMethodByShopifyId(
            data?.payment_gateway_names?.[0],
          );
      const resolvedPaymentMethod = hasPaymentTerms
        ? 'bank_transfer'
        : foundPaymentMethod?._id ?? 'kutuoyunual';

      const createdOrders: Array<{
        order: number;
        paidQuantity: number;
        amount: number;
        menuItemName?: string;
      }> = [];
      let totalAmount = 0;

      // Pre-fetch menu items in parallel (read-only, safe)
      const menuItemPromises = lineItems.map((lineItem) =>
        this.menuService.findByShopifyId(lineItem.product_id?.toString()),
      );

      const menuItems = await Promise.all(menuItemPromises);

      for (let i = 0; i < lineItems.length; i++) {
        try {
          const lineItem = lineItems[i];
          const {
            id: lineItemId,
            quantity,
            variant_id,
            product_id,
            price,
          } = lineItem;

          if (!product_id || !quantity) {
            this.logger.warn(
              `Invalid line item data: ${JSON.stringify(lineItem)}`,
            );
            continue;
          }

          const foundMenuItem = menuItems[i];
          if (!foundMenuItem?.matchedProduct) {
            this.logger.log(`Menu item not found for productId: ${product_id}`);
            continue;
          }

          // Check if this specific line item order already exists (fresh DB query)
          const foundShopifyOrder =
            await this.orderService.findByShopifyOrderLineItemId(
              lineItemId?.toString(),
            );
          if (foundShopifyOrder) {
            this.logger.log(
              `Order already exists for shopify line item id: ${lineItemId}, skipping to next item.`,
            );
            continue;
          }

          const shopifyOrderNumber = data?.order_number;
          // Get fulfillment order ID for this line item
          const fulfillmentOrderId = lineItemToFulfillmentOrderMap.get(
            lineItemId?.toString(),
          );

          let createOrderObject: CreateOrderDto = {
            item: foundMenuItem._id,
            quantity: quantity,
            note: '',
            discount: undefined,
            discountNote: '',
            isOnlinePrice: false,
            location: 4,
            unitPrice: parseFloat(price),
            paidQuantity: 0,
            status: OrderStatus.AUTOSERVED,
            stockLocation: 6, //TO-DO BURAYA 1444. SATIRDAKI BLOKTAN LOKASYON ID'SINI ALAMADIGIMIZ ICIN 6 GIRDIK, DAHA SONRA DUZELTILECEK
            createdAt: new Date(data?.created_at || new Date()),
            tableDate: new Date(),
            createdBy: constantUser?._id,
            stockNote: StockHistoryStatusEnum.SHOPIFYORDERCREATE,
            shopifyOrderId: data?.id?.toString(),
            shopifyOrderLineItemId: lineItemId?.toString(),
            paymentMethod: resolvedPaymentMethod,
            isOnlineSale: true,
            ...(shopifyOrderNumber && {
              shopifyOrderNumber: shopifyOrderNumber.toString(),
            }),
            ...(fulfillmentOrderId && {
              shopifyFulfillmentOrderId: fulfillmentOrderId,
            }),
          };

          const isPickUp = !data?.shipping_address;
          const customer = data?.customer;

          const toShopifyAddress = (address: any) =>
            address && {
              name: address?.name,
              address1: address?.address1,
              address2: address?.address2,
              city: address?.city,
              province: address?.province,
              zip: address?.zip,
              country: address?.country,
              phone: address?.phone,
              company: address?.company,
            };

          const shippingAddress = toShopifyAddress(data?.shipping_address);
          const billingAddress = toShopifyAddress(data?.billing_address);
          const isBillingAddressDifferent =
            billingAddress &&
            JSON.stringify(billingAddress) !== JSON.stringify(shippingAddress);
          const taxNumberCompanyName =
            data?.shipping_address?.company ?? data?.billing_address?.company;

          createOrderObject = {
            ...createOrderObject,
            shopifyCustomer: {
              id: customer?.id?.toString() ?? 'unknown',
              firstName: customer?.first_name ?? 'Shopify',
              lastName: customer?.last_name ?? 'Müşteri',
              email: customer?.email,
              phone: customer?.phone,
              location: 6,
            },
            ...(isPickUp && { isShopifyPickUp: true }),
            ...(foundMenuItem?.isPreOrder && { isPreOrder: true }),
            ...(shippingAddress && { shopifyShippingAddress: shippingAddress }),
            ...(isBillingAddressDifferent && {
              shopifyBillingAddress: billingAddress,
            }),
            ...(taxNumberCompanyName && { taxNumberCompanyName }),
          };

          try {
            const order = await this.orderService.createOrder(
              constantUser,
              createOrderObject,
            );
            this.logger.log('Order created:', order);

            const orderId = order?._id || order?.id;
            if (!orderId) {
              this.logger.error('Order created but _id is missing:', order);
              continue;
            }

            const itemAmount = parseFloat(price) * quantity;
            createdOrders.push({
              order: orderId,
              paidQuantity: quantity,
              amount: itemAmount,
              menuItemName: foundMenuItem.name,
            });
            totalAmount += itemAmount;
          } catch (orderError) {
            this.logError('Error creating order', orderError);
          }
        } catch (itemError) {
          this.logError('Error processing line item', itemError);
        }
      }

      // Create a single collection for all orders from this Shopify order
      if (createdOrders.length > 0) {
        const shopifyOrderNumber = data?.order_number;
        const shippingAmount = data?.total_shipping_price_set?.shop_money
          ?.amount
          ? parseFloat(data.total_shipping_price_set.shop_money.amount)
          : 0;

        const discountAmount = data?.current_total_discounts
          ? parseFloat(data.current_total_discounts)
          : 0;
        const discountApplications = Array.isArray(data?.discount_applications)
          ? data.discount_applications
          : [];
        const discountTypeValues = new Set(
          discountApplications
            .map((app: any) => app?.value_type)
            .filter(Boolean),
        );
        const discountType =
          discountTypeValues.size === 1
            ? discountTypeValues.has('percentage')
              ? 'PERCENTAGE'
              : discountTypeValues.has('fixed_amount')
              ? 'AMOUNT'
              : undefined
            : undefined;

        const createdCollection = {
          location: 4,
          paymentMethod: resolvedPaymentMethod,
          amount: totalAmount,
          status: OrderCollectionStatus.PAID,
          orders: createdOrders.map(({ order, paidQuantity }) => ({
            order,
            paidQuantity,
          })),
          createdBy: constantUser._id,
          tableDate: new Date(),
          shopifyId: data?.id?.toString(),
          ...(shopifyOrderNumber && {
            shopifyOrderNumber: shopifyOrderNumber.toString(),
          }),
          ...(shippingAmount > 0 && {
            shopifyShippingAmount: shippingAmount,
          }),
          ...(discountAmount > 0 && {
            shopifyDiscountAmount: discountAmount,
          }),
          ...(discountType && {
            shopifyDiscountType: discountType,
          }),
          ...(discountApplications.length > 0 &&
            discountApplications[0]?.description && {
              shopifyDiscountNote: discountApplications[0].description,
            }),
          ...(discountApplications.length > 0 &&
            discountApplications[0]?.code && {
              shopifyDiscountCode: discountApplications[0].code,
            }),
        };

        try {
          const collection = await this.orderService.createCollection(
            constantUser,
            createdCollection,
          );
          this.logger.log('Collection created:', collection);
          if (!data?.shipping_address) {
            const notificationEvents =
              await this.notificationService.findAllEventNotifications();

            const shopifyTakeawayEvent = notificationEvents.find(
              (notification) =>
                notification.event === NotificationEventType.SHOPIFYTAKEAWAY,
            );

            if (shopifyTakeawayEvent) {
              const orderNumber = shopifyOrderNumber || data?.name || 'N/A';

              const productNames = createdOrders.map(
                ({ menuItemName }) => menuItemName || 'Bilinmeyen Ürün',
              );

              const message = {
                key: 'ShopifyOrderReceived',
                params: {
                  orderNumber: orderNumber.toString(),
                  amount: totalAmount.toFixed(2),
                  itemCount: createdOrders.length,
                  products: productNames.join(', '),
                },
              };

              await this.notificationService.createNotification({
                type: shopifyTakeawayEvent.type,
                createdBy: shopifyTakeawayEvent.createdBy,
                selectedUsers: shopifyTakeawayEvent.selectedUsers,
                selectedRoles: shopifyTakeawayEvent.selectedRoles,
                selectedLocations: shopifyTakeawayEvent.selectedLocations,
                seenBy: [],
                event: NotificationEventType.SHOPIFYTAKEAWAY,
                message,
              });
            }
          }
        } catch (collectionError) {
          this.logError('Error creating collection', collectionError);
        }
      }

      // Update webhook log with response in background
      const orderIds = createdOrders
        .map((o) => o.order)
        .filter((id) => id != null);
      const status =
        orderIds.length > 0
          ? WebhookStatus.SUCCESS
          : WebhookStatus.ORDER_NOT_CREATED;

      this.logger.log(
        `Webhook processing completed. Created orders: ${
          createdOrders.length
        }, Order IDs: ${JSON.stringify(orderIds)}`,
      );

      const response = {
        success: orderIds.length > 0,
        ordersCreated: orderIds.length,
        totalAmount,
        orderIds,
      };

      // Update webhook log (fire-and-forget)
      if (webhookLog) {
        this.webhookLogService
          .updateWebhookResponse(
            webhookLog._id,
            response,
            HttpStatus.OK,
            status,
            orderIds.length === 0 ? 'No orders were created' : undefined,
            orderIds.length > 0 ? orderIds : undefined,
            data?.id?.toString(),
            startTime,
          )
          .catch(async (error) => {
            this.logger.error('Error updating webhook log:', error);
            // Mark as failed if update fails
            try {
              await this.webhookLogService.updateWebhookResponse(
                webhookLog._id,
                {
                  error: `Update failed: ${error?.message || 'Unknown error'}`,
                },
                500,
                WebhookStatus.FAILED,
                `Failed to update webhook log: ${
                  error?.message || 'Unknown error'
                }`,
                undefined,
                data?.id?.toString(),
                startTime,
              );
            } catch (markFailedError) {
              this.logger.error(
                'Failed to mark webhook log as failed:',
                markFailedError,
              );
            }
          });
      }

      return response;
    } catch (error) {
      this.logError('Error in orderCreateWebHook', error);

      // Update webhook log with error response (fire-and-forget)
      if (webhookLog) {
        this.webhookLogService
          .updateWebhookResponse(
            webhookLog._id,
            { error: error?.message || 'Unknown error' },
            error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
            WebhookStatus.ERROR,
            error?.message || 'Unknown error',
            undefined,
            undefined,
            startTime,
          )
          .catch(async (logError) => {
            this.logger.error('Error updating webhook log:', logError);
            // Mark as failed if update fails
            try {
              await this.webhookLogService.updateWebhookResponse(
                webhookLog._id,
                {
                  error: `Update failed: ${
                    logError?.message || 'Unknown error'
                  }`,
                },
                500,
                WebhookStatus.FAILED,
                `Failed to update webhook log: ${
                  logError?.message || 'Unknown error'
                }`,
                undefined,
                data?.id?.toString(),
                startTime,
              );
            } catch (markFailedError) {
              this.logger.error(
                'Failed to mark webhook log as failed:',
                markFailedError,
              );
            }
          });
      }

      throw new HttpException(
        `Error processing webhook: ${error?.message || 'Unknown error'}`,
        error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async orderCancelWebHook(data?: any) {
    const startTime = Date.now();
    let webhookLog: any = null;

    try {
      if (!data) {
        throw new HttpException(
          'Invalid request: Missing data',
          HttpStatus.BAD_REQUEST,
        );
      }

      // Log webhook request
      webhookLog = await this.webhookLogService.logWebhookRequest(
        WebhookSource.SHOPIFY,
        'order-cancel-webhook',
        data,
      );

      this.logger.log('Received Shopify cancel webhook data:', data);

      const actions = planRefundActions(data);

      const constantUser = await this.userService.findByIdWithoutPopulate('dv');

      if (!constantUser) {
        throw new HttpException(
          'Constant user not found',
          HttpStatus.NOT_FOUND,
        );
      }

      if (actions.length === 0) {
        this.logger.log('No refund line items to process');
        return;
      }

      // Order + collection management is handled atomically inside cancelShopifyOrder.
      let cancellationsProcessed = 0;
      let refundsProcessed = 0;
      let shippingRefundsProcessed = 0;
      const shopifyOrderId = String(data?.order_id ?? data?.id);

      for (const action of actions) {
        try {
          if (action.type === 'cancel') {
            this.logger.log(
              `Cancelling line item ${action.lineItemId} (restock: ${action.restock})`,
            );
            await this.orderService.cancelShopifyOrder(
              constantUser,
              action.lineItemId,
              action.quantity,
              action.restock,
            );
            cancellationsProcessed++;
          } else if (action.type === 'shipping_refund') {
            this.logger.log(
              `Shipping refund for order ${shopifyOrderId}: ${action.amount}`,
            );
            await this.orderService.refundShopifyShipping(
              shopifyOrderId,
              action.amount,
              action.refundId,
            );
            shippingRefundsProcessed++;
          } else {
            this.logger.log(
              `Partial refund for line item ${action.lineItemId}: ${action.refundAmount}`,
            );
            await this.orderService.refundShopifyOrderLine(
              constantUser,
              action.lineItemId,
              action.refundAmount,
              action.refundId,
            );
            refundsProcessed++;
          }
        } catch (itemError) {
          this.logError('Error processing refund line item', itemError);
        }
      }

      // Update webhook log with success response (fire-and-forget)
      const response = {
        success: true,
        cancellationsProcessed,
        refundsProcessed,
        shippingRefundsProcessed,
      };

      if (webhookLog) {
        this.webhookLogService
          .updateWebhookResponse(
            webhookLog._id,
            response,
            HttpStatus.OK,
            WebhookStatus.SUCCESS,
            undefined,
            undefined,
            data?.id?.toString(),
            startTime,
          )
          .catch(async (error) => {
            this.logger.error('Error updating webhook log:', error);
            // Mark as failed if update fails
            try {
              await this.webhookLogService.updateWebhookResponse(
                webhookLog._id,
                {
                  error: `Update failed: ${error?.message || 'Unknown error'}`,
                },
                500,
                WebhookStatus.FAILED,
                `Failed to update webhook log: ${
                  error?.message || 'Unknown error'
                }`,
                undefined,
                data?.id?.toString(),
                startTime,
              );
            } catch (markFailedError) {
              this.logger.error(
                'Failed to mark webhook log as failed:',
                markFailedError,
              );
            }
          });
      }

      return response;
    } catch (error) {
      this.logError('Error in orderCancelWebHook', error);

      // Update webhook log with error response (fire-and-forget)
      if (webhookLog) {
        this.webhookLogService
          .updateWebhookResponse(
            webhookLog._id,
            { error: error?.message || 'Unknown error' },
            error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
            WebhookStatus.ERROR,
            error?.message || 'Unknown error',
            undefined,
            undefined,
            startTime,
          )
          .catch(async (logError) => {
            this.logger.error('Error updating webhook log:', logError);
            // Mark as failed if update fails
            try {
              await this.webhookLogService.updateWebhookResponse(
                webhookLog._id,
                {
                  error: `Update failed: ${
                    logError?.message || 'Unknown error'
                  }`,
                },
                500,
                WebhookStatus.FAILED,
                `Failed to update webhook log: ${
                  logError?.message || 'Unknown error'
                }`,
                undefined,
                data?.id?.toString(),
                startTime,
              );
            } catch (markFailedError) {
              this.logger.error(
                'Failed to mark webhook log as failed:',
                markFailedError,
              );
            }
          });
      }

      throw new HttpException(
        `Error processing webhook: ${error?.message || 'Unknown error'}`,
        error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // orders/edited payload'ında sadece line item id'si geldiği için, eklenen
  // ürünün bilgisini siparişin satırlarını Shopify'dan çekerek buluyoruz.
  async getLineItemsForOrder(orderId: string): Promise<any[]> {
    const query = `
      query GetOrderLineItems($orderId: ID!) {
        order(id: $orderId) {
          id
          lineItems(first: 100) {
            edges {
              node {
                id
                quantity
                originalUnitPriceSet {
                  shopMoney {
                    amount
                  }
                }
                product {
                  legacyResourceId
                }
              }
            }
          }
        }
      }
    `;

    try {
      const formattedOrderId = orderId.includes('gid://')
        ? orderId
        : `gid://shopify/Order/${orderId}`;

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query, {
          variables: { orderId: formattedOrderId },
        });
      });

      this.handleGraphQLErrors(response);

      return response.data.order.lineItems.edges.map((edge: any) => edge.node);
    } catch (error) {
      this.logError('Error fetching order line items', error);
      return [];
    }
  }

  // Panelden senkron için satırların güncel adedi, "stoka geri ekle" bilgisi
  // ve net ödeme.
  async getOrderForSync(orderId: string): Promise<ShopifySyncOrder | null> {
    const query = `
      query GetOrderForSync($orderId: ID!) {
        order(id: $orderId) {
          netPaymentSet {
            shopMoney {
              amount
            }
          }
          lineItems(first: 100) {
            edges {
              node {
                id
                currentQuantity
              }
            }
          }
          refunds {
            refundLineItems(first: 100) {
              edges {
                node {
                  restockType
                  lineItem {
                    id
                  }
                }
              }
            }
          }
        }
      }
    `;

    const response = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient();
      return await client.request(query, {
        variables: { orderId: `gid://shopify/Order/${orderId}` },
      });
    });

    this.handleGraphQLErrors(response);

    return response.data.order;
  }

  // orders/edited webhook'u — mevcut bir siparişte düzenleme kaydedildiğinde
  // tetiklenir. Gövde: { order_edit: { order_id, line_items: { additions, removals } } }
  // Webhook kaçtığında ya da yanlış işlendiğinde panel satırlarını Shopify'daki
  // siparişe eşitler. Tahsilat satırlarla birlikte güncellenir; Shopify net
  // ödemesiyle tutmuyorsa sadece bildirilir.
  async syncShopifyOrder(user: User, shopifyOrderId: string) {
    const shopifyOrder = await this.getOrderForSync(shopifyOrderId);
    if (!shopifyOrder) {
      throw new HttpException('Shopify order not found', HttpStatus.NOT_FOUND);
    }

    const toLineItemId = (gid: string) => gid.split('/').pop();
    const restockedLineItemIds = new Set(
      shopifyOrder.refunds
        .flatMap((refund) => refund.refundLineItems.edges)
        .filter((edge) => edge.node.restockType !== 'NO_RESTOCK')
        .map((edge) => toLineItemId(edge.node.lineItem.id)),
    );
    const shopifyLines = shopifyOrder.lineItems.edges.map((edge) => {
      const lineItemId = toLineItemId(edge.node.id);
      return {
        lineItemId,
        currentQuantity: edge.node.currentQuantity,
        isRestocked: restockedLineItemIds.has(lineItemId),
      };
    });

    const plan = planOrderSync(
      shopifyLines,
      await this.orderService.findByShopifyOrderId(shopifyOrderId),
    );

    for (const cancel of plan.cancels) {
      await this.orderService.cancelShopifyOrder(
        user,
        cancel.lineItemId,
        cancel.quantity,
        cancel.restock,
      );
    }
    const { createdOrders } = await this.addShopifyLineItems(
      shopifyOrderId,
      plan.additions,
    );

    const collections = await this.orderService.findActiveShopifyCollections(
      shopifyOrderId,
    );
    const panelAmount = collections.reduce(
      (sum, collection) =>
        sum +
        collection.amount -
        (collection.shopifyDiscountAmount ?? 0) +
        (collection.shopifyShippingAmount ?? 0),
      0,
    );
    const shopifyNetPayment = Number(
      shopifyOrder.netPaymentSet.shopMoney.amount,
    );

    return {
      cancelledCount: plan.cancels.length,
      addedCount: createdOrders.length,
      panelAmount,
      shopifyNetPayment,
      isAmountMatched: Math.abs(panelAmount - shopifyNetPayment) < 0.01,
    };
  }

  // orders/edited webhook'u ve panelden senkron, Shopify'da eklenen satırları
  // panelde sipariş oluşturma webhook'undaki gibi açar.
  private async addShopifyLineItems(
    shopifyOrderId: string,
    additions: { lineItemId?: string; quantity?: number }[],
  ) {
    const createdOrders: Array<{ order: number; paidQuantity: number }> = [];
    let addedAmount = 0;
    let collectionId: number | null = null;

    const constantUser = await this.userService.findByIdWithoutPopulate('dv');
    if (!constantUser) {
      throw new HttpException(
        'Constant user not found',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Müşteri/adres bilgisi payload'da yok; aynı siparişin mevcut satırından alıyoruz.
    const siblingOrder = await this.orderService.findShopifyOrderWithCustomer(
      shopifyOrderId,
    );

    if (!siblingOrder?.shopifyCustomer) {
      this.logger.warn(
        `No existing order row with shopifyCustomer for shopifyOrderId ${shopifyOrderId}, skipping additions`,
      );
    } else {
      const lineItemNodes = await this.getLineItemsForOrder(shopifyOrderId);
      const lineItemsById = new Map<string, any>(
        lineItemNodes.map((node: any) => [node?.id?.split('/').pop(), node]),
      );

      for (const addition of additions) {
        try {
          const lineItemId = addition.lineItemId;
          if (!lineItemId) {
            continue;
          }

          const node = lineItemsById.get(lineItemId);
          if (!node) {
            this.logger.warn(
              `Line item ${lineItemId} not found on Shopify order ${shopifyOrderId}`,
            );
            continue;
          }

          // Mükerrer webhook koruması.
          const existing = await this.orderService.findByShopifyOrderLineItemId(
            lineItemId,
          );
          if (existing) {
            this.logger.log(
              `Order already exists for shopify line item id: ${lineItemId}, skipping to next item.`,
            );
            continue;
          }

          const productId = node?.product?.legacyResourceId?.toString();
          const foundMenuItem = productId
            ? await this.menuService.findByShopifyId(productId)
            : null;
          if (!foundMenuItem?.matchedProduct) {
            this.logger.log(`Menu item not found for productId: ${productId}`);
            continue;
          }

          const unitPrice = parseFloat(
            node?.originalUnitPriceSet?.shopMoney?.amount ?? '0',
          );
          const quantity = addition.quantity ?? node?.quantity ?? 1;

          const createOrderObject: CreateOrderDto = {
            item: foundMenuItem._id,
            quantity,
            note: '',
            discount: undefined,
            discountNote: '',
            isOnlinePrice: false,
            location: 4,
            unitPrice,
            paidQuantity: quantity,
            status: OrderStatus.AUTOSERVED,
            stockLocation: 6,
            createdAt: new Date(),
            tableDate: new Date(),
            createdBy: constantUser?._id,
            stockNote: StockHistoryStatusEnum.SHOPIFYORDERCREATE,
            shopifyOrderId,
            shopifyOrderLineItemId: lineItemId,
            paymentMethod: siblingOrder.paymentMethod,
            isOnlineSale: true,
            // Sipariş seviyesindeki alanlar payload'da gelmiyor; satırlar
            // orderCreateWebHook'unkiyle aynı olsun diye kopyalanıyor.
            shopifyCustomer: siblingOrder.shopifyCustomer,
            ...(siblingOrder.shopifyOrderNumber && {
              shopifyOrderNumber: siblingOrder.shopifyOrderNumber,
            }),
            ...(siblingOrder.isShopifyPickUp && { isShopifyPickUp: true }),
            ...(foundMenuItem?.isPreOrder && { isPreOrder: true }),
            ...(siblingOrder.shopifyShippingAddress && {
              shopifyShippingAddress: siblingOrder.shopifyShippingAddress,
            }),
            ...(siblingOrder.shopifyBillingAddress && {
              shopifyBillingAddress: siblingOrder.shopifyBillingAddress,
            }),
            ...(siblingOrder.taxNumberCompanyName && {
              taxNumberCompanyName: siblingOrder.taxNumberCompanyName,
            }),
          };

          const order = await this.orderService.createOrder(
            constantUser,
            createOrderObject,
          );
          const orderId = order?._id;
          if (orderId) {
            createdOrders.push({ order: orderId, paidQuantity: quantity });
            addedAmount += unitPrice * quantity;
          }
        } catch (itemError) {
          this.logError('Error processing order-edit addition', itemError);
        }
      }

      // Mevcut tahsilata ekle.
      if (createdOrders.length > 0) {
        const collection = await this.orderService.addOrdersToShopifyCollection(
          shopifyOrderId,
          createdOrders,
          addedAmount,
        );
        collectionId = collection?._id ?? null;
      }
    }

    return { createdOrders, addedAmount, collectionId };
  }

  async orderEditWebHook(data?: any) {
    const startTime = Date.now();
    let webhookLog: any = null;

    // Sipariş id'si root'ta değil, order_edit içinde geliyor.
    const shopifyOrderId = data?.order_edit?.order_id?.toString();

    try {
      if (!data) {
        throw new HttpException(
          'Invalid request: Missing data',
          HttpStatus.BAD_REQUEST,
        );
      }

      webhookLog = await this.webhookLogService.logWebhookRequest(
        WebhookSource.SHOPIFY,
        'order-edit-webhook',
        data,
      );

      const additions = data?.order_edit?.line_items?.additions ?? [];
      const removals = data?.order_edit?.line_items?.removals ?? [];

      this.logger.log(
        `Received Shopify order-edit webhook — orderId: ${
          shopifyOrderId ?? 'unknown'
        }, additions: ${additions.length}, removals: ${removals.length}`,
      );

      let createdOrders: Array<{ order: number; paidQuantity: number }> = [];
      let addedAmount = 0;
      let collectionId: number | null = null;

      // Ürün çıkarma order-cancel-webhook tarafından işleniyor, burada sadece eklemeler.
      if (shopifyOrderId && additions.length > 0) {
        ({ createdOrders, addedAmount, collectionId } =
          await this.addShopifyLineItems(
            shopifyOrderId,
            additions.map((addition: any) => ({
              lineItemId: addition?.id?.toString(),
              quantity: addition?.delta,
            })),
          ));
      }

      const orderIds = createdOrders.map((createdOrder) => createdOrder.order);
      const status =
        orderIds.length > 0
          ? WebhookStatus.SUCCESS
          : WebhookStatus.ORDER_NOT_CREATED;

      const response = {
        success: orderIds.length > 0,
        ordersCreated: orderIds.length,
        addedAmount,
        orderIds,
        collectionId,
        removalCount: removals.length,
      };

      // Update webhook log (fire-and-forget)
      if (webhookLog) {
        this.webhookLogService
          .updateWebhookResponse(
            webhookLog._id,
            response,
            HttpStatus.OK,
            status,
            orderIds.length === 0 ? 'No orders were created' : undefined,
            orderIds.length > 0 ? orderIds : undefined,
            shopifyOrderId,
            startTime,
          )
          .catch((error) => {
            this.logger.error('Error updating webhook log:', error);
          });
      }

      return response;
    } catch (error) {
      this.logError('Error in orderEditWebHook', error);

      // Update webhook log with error response (fire-and-forget)
      if (webhookLog) {
        this.webhookLogService
          .updateWebhookResponse(
            webhookLog._id,
            { error: error?.message || 'Unknown error' },
            error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
            WebhookStatus.ERROR,
            error?.message || 'Unknown error',
            undefined,
            shopifyOrderId,
            startTime,
          )
          .catch(async (logError) => {
            this.logger.error('Error updating webhook log:', logError);
            // Mark as failed if update fails
            try {
              await this.webhookLogService.updateWebhookResponse(
                webhookLog._id,
                {
                  error: `Update failed: ${
                    logError?.message || 'Unknown error'
                  }`,
                },
                500,
                WebhookStatus.FAILED,
                `Failed to update webhook log: ${
                  logError?.message || 'Unknown error'
                }`,
                undefined,
                shopifyOrderId,
                startTime,
              );
            } catch (markFailedError) {
              this.logger.error(
                'Failed to mark webhook log as failed:',
                markFailedError,
              );
            }
          });
      }

      throw new HttpException(
        `Error processing webhook: ${error?.message || 'Unknown error'}`,
        error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * fulfillments/create webhook'u — Shopify'da bir sipariş kargolandığında
   * tetiklenir. Fulfillment'a dahil olan her line item için bizim Order
   * kaydını shopifyOrderLineItemId üzerinden bulup isShipped:true set eder.
   * isPreOrder:true olan ürünler bu otomatik işaretlemenin dışında tutulur;
   * onlar manuel olarak (panelden) kargolandı işaretlenir.
   */
  async orderFulfilledWebHook(data?: any) {
    const startTime = Date.now();
    let webhookLog: any = null;

    try {
      if (!data) {
        throw new HttpException(
          'Invalid request: Missing data',
          HttpStatus.BAD_REQUEST,
        );
      }

      webhookLog = await this.webhookLogService.logWebhookRequest(
        WebhookSource.SHOPIFY,
        'order-fulfilled-webhook',
        data,
      );

      this.logger.log('Received Shopify fulfillment webhook data:', data);

      // 0 TL ön sipariş kopyası kargolandıysa orijinaldeki ilgili satırlar kapanır.
      // Kopya değilse undefined döner; aşağıdaki akış değişmez.
      const preOrderShipment =
        await this.preOrderShipmentService.handleShipmentFulfilled(data);

      const lineItems: any[] = data?.line_items ?? [];
      // orders/fulfilled payload'ı bir Order objesidir (data.id = sipariş id'si,
      // gerçek fulfillment id'si data.fulfillments[] içinde yer alır).
      // fulfillments/create payload'ı ise doğrudan bir Fulfillment objesidir
      // (data.id = fulfillment id'sinin kendisi).
      const shopifyFulfillmentId =
        Array.isArray(data?.fulfillments) && data.fulfillments.length > 0
          ? data.fulfillments[data.fulfillments.length - 1]?.id?.toString()
          : data?.id?.toString();

      let shippedCount = 0;
      let skippedPreOrderCount = 0;

      for (const lineItem of lineItems) {
        try {
          const shopifyOrderLineItemId = lineItem?.id?.toString();
          if (!shopifyOrderLineItemId) {
            continue;
          }

          const order = await this.orderService.findByShopifyOrderLineItemId(
            shopifyOrderLineItemId,
          );
          if (!order) {
            this.logger.warn(
              `No matching order found for shopifyOrderLineItemId ${shopifyOrderLineItemId}`,
            );
            continue;
          }

          const menuItem = await this.menuService.findItemById(order.item);
          if (menuItem?.isPreOrder) {
            skippedPreOrderCount++;
            continue;
          }

          await this.orderService.updateOrderByIdDirect(order._id, {
            isShipped: true,
            ...(shopifyFulfillmentId ? { shopifyFulfillmentId } : {}),
          });
          this.accountingService.invalidateReservedStocks();
          shippedCount++;
        } catch (itemError) {
          this.logError('Error processing fulfillment line item', itemError);
        }
      }

      const response = {
        success: true,
        shippedCount,
        skippedPreOrderCount,
        ...(preOrderShipment ? { preOrderShipment } : {}),
      };

      if (webhookLog) {
        this.webhookLogService
          .updateWebhookResponse(
            webhookLog._id,
            response,
            HttpStatus.OK,
            WebhookStatus.SUCCESS,
            undefined,
            undefined,
            data?.id?.toString(),
            startTime,
          )
          .catch((error) => {
            this.logger.error('Error updating webhook log:', error);
          });
      }

      return response;
    } catch (error) {
      this.logError('Error in orderFulfilledWebHook', error);

      if (webhookLog) {
        this.webhookLogService
          .updateWebhookResponse(
            webhookLog._id,
            { error: error?.message || 'Unknown error' },
            error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
            WebhookStatus.ERROR,
            error?.message || 'Unknown error',
            undefined,
            undefined,
            startTime,
          )
          .catch((logError) => {
            this.logger.error('Error updating webhook log:', logError);
          });
      }

      throw new HttpException(
        `Error processing webhook: ${error?.message || 'Unknown error'}`,
        error?.status || HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateAllProductStocks() {
    try {
      const shopifyItems = await this.menuService.getAllShopifyItems();
      this.logger.log('Fetched Shopify Items:', shopifyItems);
      const shopifyProducts = await this.getAllProducts();
      this.logger.log('Fetched Shopify Products:', shopifyProducts);
      const locations = await this.locationService.findAllLocations();
      this.logger.log('Fetched Stock Locations:', locations);

      for (const item of shopifyItems) {
        try {
          const productStocks = await this.accountingService.findProductStock(
            item.matchedProduct,
          );
          this.logger.log(
            `Fetched product stocks for ${item.shopifyId}:`,
            productStocks,
          );
          // Online satış depolarının toplamı Shopify'da Neorama Depo'ya yazılır
          const isOnlineStock = (stock: { location: number }) =>
            ONLINE_STOCK_LOCATIONS.includes(stock.location);
          const onlineStocks = productStocks.filter(isOnlineStock);
          const stocksToSend: { location: number; quantity: number }[] =
            productStocks.filter((stock) => !isOnlineStock(stock));
          if (onlineStocks.length > 0) {
            stocksToSend.push({
              location: NEORAMA_DEPO_LOCATION,
              quantity: sumStockQuantity(onlineStocks),
            });
          }
          for (const stock of stocksToSend) {
            try {
              if (!item.shopifyId) {
                this.logger.warn(
                  `Product ${item.matchedProduct} does not have a Shopify ID`,
                );
                continue;
              }

              const productId = this.formatShopifyId('Product', item.shopifyId);
              const foundShopifyProduct = shopifyProducts.find(
                (product) => product.id === productId,
              );
              if (!foundShopifyProduct) {
                this.logger.warn(
                  `Product ${item.shopifyId} not found in Shopify`,
                );
                continue;
              }

              const foundLocation = locations?.find(
                (location) => location._id === stock.location,
              );
              if (!foundLocation?.shopifyId) {
                this.logger.warn(
                  `Location ${stock.location} does not have a Shopify ID`,
                );
                continue;
              }

              const variantId =
                foundShopifyProduct.variants?.edges?.[0]?.node?.id;
              console.log('variantId', variantId);
              const currentInventoryQuantity =
                foundShopifyProduct?.variants?.edges?.[0]?.node
                  ?.inventoryQuantity;
              console.log('currentInventoryQuantity', currentInventoryQuantity);
              console.log('stock.quantity', stock.quantity);
              console.log(foundShopifyProduct.variants);
              if (variantId) {
                // Skip update if quantities are already equal
                if (currentInventoryQuantity === stock.quantity) {
                  this.logger.log(
                    `Stock already up to date for product ${item.shopifyId}, location ${stock.location} (${stock.quantity})`,
                  );
                  continue;
                }

                // Set "available" directly so Shopify recalculates on_hand = available + committed.
                // This ensures pending Shopify orders (committed) don't cause on_hand to be understated.
                await this.setProductAvailableStock(
                  variantId,
                  stock.location,
                  stock.quantity,
                  false,
                );
                this.logger.log(
                  `Available stock set for product ${item.shopifyId}, location ${stock.location}`,
                );
              }
            } catch (stockError) {
              this.logError(
                `Error updating stock for product ${item.shopifyId}, location ${stock.location}`,
                stockError,
              );
            }
          }
        } catch (productStockError) {
          this.logError(
            `Error fetching product stocks for ${item.shopifyId}`,
            productStockError,
          );
        }
      }
      this.websocketGateway.emitShopifyProductStockChanged();
    } catch (shopifyItemsError) {
      this.logError('Error fetching Shopify items', shopifyItemsError);
    }
  }

  async getAllWebhooks() {
    const query = `
      query GetWebhooks {
        webhookSubscriptions(first: 250) {
          edges {
            node {
              id
              callbackUrl
              format
              topic
              createdAt
              updatedAt
              
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query);
      });

      this.handleGraphQLErrors(response);

      return response.data.webhookSubscriptions.edges.map(
        (edge: any) => edge.node,
      );
    } catch (error) {
      this.logError('Error fetching webhooks', error);
      throw new HttpException(
        'Unable to fetch webhooks from Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async createWebhook(callbackUrl: string, topic: string) {
    const mutation = `
      mutation webhookSubscriptionCreate($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
        webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) {
          webhookSubscription {
            id
            callbackUrl
            format
            topic
            createdAt
            updatedAt
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            topic: topic,
            webhookSubscription: {
              callbackUrl: callbackUrl,
            },
          },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.webhookSubscriptionCreate.userErrors',
      );

      return response.data.webhookSubscriptionCreate.webhookSubscription;
    } catch (error) {
      this.logError('Error creating webhook', error);
      throw new HttpException(
        'Unable to create webhook in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // we are cancelling it at our side first, then this function cancels it at shopify side(we need to call it at orderservice though)
  async cancelShopifyOrderAtShopify(
    orderId: string,
    notifyCustomer = true,
    restock = true,
    reason: OrderCancelReason = OrderCancelReason.CUSTOMER,
    staffNote?: string,
  ) {
    const mutation = `
      mutation OrderCancel($orderId: ID!, $notifyCustomer: Boolean, $refundMethod: OrderCancelRefundMethodInput!, $restock: Boolean!, $reason: OrderCancelReason!, $staffNote: String) {
        orderCancel(orderId: $orderId, notifyCustomer: $notifyCustomer, refundMethod: $refundMethod, restock: $restock, reason: $reason, staffNote: $staffNote) {
          job {
            id
            done
          }
          orderCancelUserErrors {
            field
            message
            code
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      // Format the orderId to GID format
      const formattedOrderId = orderId.includes('gid://')
        ? orderId
        : `gid://shopify/Order/${orderId}`;

      this.logger.log(
        'Cancelling Shopify order with formatted ID:',
        formattedOrderId,
      );

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            orderId: formattedOrderId,
            notifyCustomer: notifyCustomer,
            refundMethod: {
              originalPaymentMethodsRefund: true,
            },
            restock: restock,
            reason: reason,
            staffNote: staffNote,
          },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.orderCancel.orderCancelUserErrors',
      );

      return response.data.orderCancel;
    } catch (error) {
      this.logError('Error cancelling order', error);
      throw new HttpException(
        'Unable to cancel order in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Partially refund a Shopify order by refunding specific line items with quantities
   * This is used for partial cancellations since orderCancel mutation cancels entire orders
   */
  async partialRefundShopifyOrder(
    orderId: string,
    lineItemRefunds: Array<{
      lineItemId: string;
      quantity: number;
      restockType?: 'RETURN' | 'CANCEL' | 'LEGACY_RESTOCK' | 'NO_RESTOCK';
      locationId?: string; // Shopify location ID for restocking
    }>,
    notifyCustomer = true,
    note?: string,
  ) {
    const mutation = `
      mutation refundCreate($input: RefundInput!) {
        refundCreate(input: $input) {
          refund {
            id
            createdAt
            order {
              id
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      // Format the orderId to GID format
      const formattedOrderId = orderId.includes('gid://')
        ? orderId
        : `gid://shopify/Order/${orderId}`;

      this.logger.log(
        'Creating partial refund for Shopify order with formatted ID:',
        formattedOrderId,
      );
      this.logger.log('Refund line items:', lineItemRefunds);

      // Build refund line items with location for restocking
      const refundLineItems = lineItemRefunds.map((item) => {
        const refundItem: any = {
          lineItemId: item.lineItemId.includes('gid://')
            ? item.lineItemId
            : `gid://shopify/LineItem/${item.lineItemId}`,
          quantity: item.quantity,
          restockType: item.restockType || 'CANCEL',
        };

        // Add locationId if restocking and location is provided
        if (item.restockType !== 'NO_RESTOCK' && item.locationId) {
          refundItem.locationId = item.locationId.includes('gid://')
            ? item.locationId
            : `gid://shopify/Location/${item.locationId}`;
        }

        return refundItem;
      });

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: {
            input: {
              orderId: formattedOrderId,
              note: note,
              notify: notifyCustomer,
              refundLineItems: refundLineItems,
            },
          },
        });
      });

      this.handleGraphQLErrors(response, 'data.refundCreate.userErrors');

      return response.data.refundCreate.refund;
    } catch (error) {
      this.logError('Error creating partial refund', error);
      throw new HttpException(
        'Unable to create partial refund in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private buildDiscountInput(
    dto: CreateOrderDiscountDto | UpdateOrderDiscountDto,
  ) {
    const input: any = {};

    if ('title' in dto && dto.title) input.title = dto.title;
    if ('code' in dto && dto.code) input.code = dto.code;
    if ('startsAt' in dto && dto.startsAt) input.startsAt = dto.startsAt;
    if ('endsAt' in dto) input.endsAt = dto.endsAt ?? null;
    if ('usageLimit' in dto) input.usageLimit = dto.usageLimit ?? null;
    if ('appliesOncePerCustomer' in dto)
      input.appliesOncePerCustomer = dto.appliesOncePerCustomer ?? false;

    if (dto.valueType && dto.value != null) {
      if (dto.valueType === DiscountValueType.PERCENTAGE) {
        input.customerGets = {
          value: { percentage: dto.value / 100 },
          items: { all: true },
        };
      } else if (dto.valueType === DiscountValueType.FIXED_AMOUNT) {
        input.customerGets = {
          value: {
            discountAmount: {
              amount: dto.value.toString(),
              appliesOnEachItem: false,
            },
          },
          items: { all: true },
        };
      }
    }

    if (
      dto.minimumRequirementType &&
      dto.minimumRequirementType !== DiscountMinimumRequirementType.NONE
    ) {
      if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.SUBTOTAL
      ) {
        input.minimumRequirement = {
          subtotal: {
            greaterThanOrEqualToSubtotal:
              dto.minimumRequirementValue?.toString() ?? '0',
          },
        };
      } else if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.QUANTITY
      ) {
        input.minimumRequirement = {
          quantity: {
            greaterThanOrEqualToQuantity: String(
              dto.minimumRequirementValue ?? 0,
            ),
          },
        };
      }
    }

    input.combinesWith = {
      productDiscounts: dto.combinesWithProductDiscounts ?? false,
      orderDiscounts: dto.combinesWithOrderDiscounts ?? false,
      shippingDiscounts: dto.combinesWithShippingDiscounts ?? false,
    };

    input.customerSelection = { all: true };

    return input;
  }

  async createOrderDiscount(dto: CreateOrderDiscountDto, createdBy?: string) {
    const mutation = `
      mutation discountCodeBasicCreate($basicCodeDiscount: DiscountCodeBasicInput!) {
        discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
          codeDiscountNode {
            id
            codeDiscount {
              ... on DiscountCodeBasic {
                title
                startsAt
                endsAt
                codes(first: 1) {
                  edges {
                    node {
                      code
                    }
                  }
                }
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const input = this.buildDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { basicCodeDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountCodeBasicCreate.userErrors',
      );

      const node = response.data.discountCodeBasicCreate.codeDiscountNode;
      const shopifyId = node.id;
      const codeDiscount = node.codeDiscount;

      await this.shopifyDiscountModel.create({
        shopifyId,
        title: dto.title,
        code: dto.code.toUpperCase(),
        valueType:
          dto.valueType === DiscountValueType.PERCENTAGE
            ? ShopifyDiscountValueType.PERCENTAGE
            : ShopifyDiscountValueType.FIXED_AMOUNT,
        value: dto.value,
        startsAt: new Date(dto.startsAt),
        endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
        minimumRequirementType:
          (dto.minimumRequirementType as unknown as ShopifyDiscountMinimumRequirementType) ??
          ShopifyDiscountMinimumRequirementType.NONE,
        minimumRequirementValue: dto.minimumRequirementValue,
        usageLimit: dto.usageLimit,
        appliesOncePerCustomer: dto.appliesOncePerCustomer ?? false,
        combinesWithProductDiscounts: dto.combinesWithProductDiscounts ?? false,
        combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts ?? false,
        combinesWithShippingDiscounts:
          dto.combinesWithShippingDiscounts ?? false,
        createdAt: new Date(),
        createdBy,
      });

      await this.redisService.resetByPattern('shopify-discount-*');

      return { shopifyId, codeDiscount };
    } catch (error) {
      this.logError('Error creating order discount', error);
      throw new HttpException(
        error?.message || 'Unable to create discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private async fetchDiscountsPage(
    cursor: string | null,
    limit: number,
    query?: string,
  ): Promise<{ nodes: any[]; endCursor: string | null; hasNextPage: boolean }> {
    const gql = `
      query GetDiscountsPaginated($cursor: String, $limit: Int!, $query: String) {
        codeDiscountNodes(
          first: $limit
          after: $cursor
          sortKey: CREATED_AT
          reverse: true
          query: $query
        ) {
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            id
            codeDiscount {
              ... on DiscountCodeBasic {
                title
                summary
                status
                startsAt
                endsAt
                usageLimit
                appliesOncePerCustomer
                codes(first: 1) {
                  edges { node { code asyncUsageCount } }
                }
                customerGets {
                  value {
                    ... on DiscountPercentage { percentage }
                    ... on DiscountAmount { amount { amount } }
                  }
                  items {
                    ... on AllDiscountItems { allItems }
                    ... on DiscountProducts { products(first: 50) { nodes { id title } } }
                    ... on DiscountCollections { collections(first: 50) { nodes { id title } } }
                  }
                }
                minimumRequirement {
                  ... on DiscountMinimumSubtotal {
                    greaterThanOrEqualToSubtotal { amount currencyCode }
                  }
                  ... on DiscountMinimumQuantity {
                    greaterThanOrEqualToQuantity
                  }
                }
                combinesWith { productDiscounts orderDiscounts shippingDiscounts }
              }
              ... on DiscountCodeBxgy {
                title summary status startsAt endsAt usageLimit appliesOncePerCustomer
                codes(first: 1) { edges { node { code asyncUsageCount } } }
                combinesWith { productDiscounts orderDiscounts shippingDiscounts }
                customerBuys {
                  value {
                    ... on DiscountQuantity { quantity }
                    ... on DiscountPurchaseAmount { amount }
                  }
                  items {
                    ... on AllDiscountItems { allItems }
                    ... on DiscountProducts { products(first: 50) { nodes { id title } } }
                    ... on DiscountCollections { collections(first: 50) { nodes { id title } } }
                  }
                }
                customerGets {
                  value {
                    ... on DiscountOnQuantity {
                      quantity { quantity }
                      effect {
                        ... on DiscountPercentage { percentage }
                        ... on DiscountAmount { amount { amount currencyCode } }
                      }
                    }
                  }
                  items {
                    ... on AllDiscountItems { allItems }
                    ... on DiscountProducts { products(first: 50) { nodes { id title } } }
                    ... on DiscountCollections { collections(first: 50) { nodes { id title } } }
                  }
                }
              }
              ... on DiscountCodeFreeShipping {
                title summary status startsAt endsAt usageLimit appliesOncePerCustomer
                codes(first: 1) { edges { node { code asyncUsageCount } } }
                minimumRequirement {
                  ... on DiscountMinimumSubtotal {
                    greaterThanOrEqualToSubtotal { amount currencyCode }
                  }
                  ... on DiscountMinimumQuantity {
                    greaterThanOrEqualToQuantity
                  }
                }
                combinesWith { productDiscounts orderDiscounts shippingDiscounts }
              }
            }
          }
        }
      }
    `;

    const response = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient();
      return await client.request(gql, {
        variables: { cursor: cursor || null, limit, query: query || null },
      });
    });

    this.handleGraphQLErrors(response);

    return {
      nodes: response.data.codeDiscountNodes.nodes,
      endCursor: response.data.codeDiscountNodes.pageInfo.endCursor || null,
      hasNextPage: response.data.codeDiscountNodes.pageInfo.hasNextPage,
    };
  }

  private async fetchDiscountsCount(query?: string): Promise<number> {
    const gql = `
      query GetDiscountsCount($query: String) {
        discountCodesCount(query: $query) {
          count
        }
      }
    `;

    const response = await this.executeGraphQLRequest(async () => {
      const client = await this.getGraphQLClient();
      return await client.request(gql, {
        variables: { query: query || null },
      });
    });

    this.handleGraphQLErrors(response);
    return response.data.discountCodesCount.count;
  }

  private async fetchAutomaticBxgyDiscounts(
    search?: string,
    status?: string,
  ): Promise<any[]> {
    const queryParts: string[] = [];
    if (search) queryParts.push(search);
    if (status) queryParts.push(`status:${status.toLowerCase()}`);
    const shopifyQuery = queryParts.length > 0 ? queryParts.join(' ') : null;

    const gql = `
      query GetAutomaticBxgyDiscounts($query: String) {
        automaticDiscountNodes(first: 50, query: $query) {
          nodes {
            id
            automaticDiscount {
              ... on DiscountAutomaticBxgy {
                title
                status
                startsAt
                endsAt
                combinesWith { productDiscounts orderDiscounts shippingDiscounts }
                customerBuys {
                  value {
                    ... on DiscountQuantity { quantity }
                    ... on DiscountPurchaseAmount { amount }
                  }
                  items {
                    ... on AllDiscountItems { allItems }
                    ... on DiscountProducts { products(first: 50) { nodes { id title } } }
                    ... on DiscountCollections { collections(first: 50) { nodes { id title } } }
                  }
                }
                customerGets {
                  value {
                    ... on DiscountOnQuantity {
                      quantity { quantity }
                      effect {
                        ... on DiscountPercentage { percentage }
                        ... on DiscountAmount { amount { amount currencyCode } }
                      }
                    }
                  }
                  items {
                    ... on AllDiscountItems { allItems }
                    ... on DiscountProducts { products(first: 50) { nodes { id title } } }
                    ... on DiscountCollections { collections(first: 50) { nodes { id title } } }
                  }
                }
              }
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(gql, {
          variables: { query: shopifyQuery },
        });
      });

      // Filter out non-BXGY automatic discounts (empty automaticDiscount objects)
      return response.data.automaticDiscountNodes.nodes
        .filter((n: any) => n.automaticDiscount && n.automaticDiscount.title)
        .map((n: any) => ({
          id: n.id,
          codeDiscount: n.automaticDiscount, // alias for unified frontend handling
        }));
    } catch {
      return [];
    }
  }

  private async fetchAutomaticOrderDiscounts(
    search?: string,
    status?: string,
  ): Promise<any[]> {
    const queryParts: string[] = [];
    if (search) queryParts.push(search);
    if (status) queryParts.push(`status:${status.toLowerCase()}`);
    const shopifyQuery = queryParts.length > 0 ? queryParts.join(' ') : null;

    const gql = `
      query GetAutomaticOrderDiscounts($query: String) {
        automaticDiscountNodes(first: 50, query: $query) {
          nodes {
            id
            automaticDiscount {
              ... on DiscountAutomaticBasic {
                title
                status
                startsAt
                endsAt
                combinesWith { productDiscounts orderDiscounts shippingDiscounts }
                customerGets {
                  value {
                    ... on DiscountPercentage { percentage }
                    ... on DiscountAmount { amount { amount } }
                  }
                  items {
                    ... on AllDiscountItems { allItems }
                  }
                }
                minimumRequirement {
                  ... on DiscountMinimumSubtotal {
                    greaterThanOrEqualToSubtotal { amount currencyCode }
                  }
                  ... on DiscountMinimumQuantity {
                    greaterThanOrEqualToQuantity
                  }
                }
              }
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(gql, {
          variables: { query: shopifyQuery },
        });
      });

      return response.data.automaticDiscountNodes.nodes
        .filter(
          (n: any) =>
            n.automaticDiscount &&
            n.automaticDiscount.title &&
            'customerGets' in n.automaticDiscount &&
            !('customerBuys' in n.automaticDiscount),
        )
        .map((n: any) => ({
          id: n.id,
          codeDiscount: n.automaticDiscount,
        }));
    } catch {
      return [];
    }
  }

  private async fetchAutomaticProductDiscounts(
    search?: string,
    status?: string,
  ): Promise<any[]> {
    const queryParts: string[] = [];
    if (search) queryParts.push(search);
    if (status) queryParts.push(`status:${status.toLowerCase()}`);
    const shopifyQuery = queryParts.length > 0 ? queryParts.join(' ') : null;

    const gql = `
      query GetAutomaticProductDiscounts($query: String) {
        automaticDiscountNodes(first: 50, query: $query) {
          nodes {
            id
            automaticDiscount {
              ... on DiscountAutomaticBasic {
                title
                status
                startsAt
                endsAt
                combinesWith { productDiscounts orderDiscounts shippingDiscounts }
                customerGets {
                  value {
                    ... on DiscountPercentage { percentage }
                    ... on DiscountAmount { amount { amount } }
                  }
                  items {
                    ... on AllDiscountItems { allItems }
                    ... on DiscountProducts { products(first: 50) { nodes { id title } } }
                    ... on DiscountCollections { collections(first: 50) { nodes { id title } } }
                  }
                }
                minimumRequirement {
                  ... on DiscountMinimumSubtotal {
                    greaterThanOrEqualToSubtotal { amount currencyCode }
                  }
                  ... on DiscountMinimumQuantity {
                    greaterThanOrEqualToQuantity
                  }
                }
              }
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(gql, {
          variables: { query: shopifyQuery },
        });
      });

      return response.data.automaticDiscountNodes.nodes
        .filter((n: any) => {
          const ad = n.automaticDiscount;
          if (
            !ad ||
            !ad.title ||
            !('customerGets' in ad) ||
            'customerBuys' in ad
          )
            return false;
          const items = ad.customerGets?.items;
          return items && !('allItems' in items);
        })
        .map((n: any) => ({
          id: n.id,
          codeDiscount: n.automaticDiscount,
        }));
    } catch {
      return [];
    }
  }

  private async fetchAutomaticFreeShippingDiscounts(
    search?: string,
    status?: string,
  ): Promise<any[]> {
    const queryParts: string[] = [];
    if (search) queryParts.push(search);
    if (status) queryParts.push(`status:${status.toLowerCase()}`);
    const shopifyQuery = queryParts.length > 0 ? queryParts.join(' ') : null;

    const gql = `
      query GetAutomaticFreeShippingDiscounts($query: String) {
        automaticDiscountNodes(first: 50, query: $query) {
          nodes {
            id
            automaticDiscount {
              ... on DiscountAutomaticFreeShipping {
                title
                status
                startsAt
                endsAt
                combinesWith { productDiscounts orderDiscounts shippingDiscounts }
                minimumRequirement {
                  ... on DiscountMinimumSubtotal {
                    greaterThanOrEqualToSubtotal { amount currencyCode }
                  }
                  ... on DiscountMinimumQuantity {
                    greaterThanOrEqualToQuantity
                  }
                }
              }
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(gql, {
          variables: { query: shopifyQuery },
        });
      });

      return response.data.automaticDiscountNodes.nodes
        .filter(
          (n: any) =>
            n.automaticDiscount &&
            n.automaticDiscount.title &&
            !('customerGets' in n.automaticDiscount) &&
            !('customerBuys' in n.automaticDiscount),
        )
        .map((n: any) => ({
          id: n.id,
          codeDiscount: n.automaticDiscount,
        }));
    } catch {
      return [];
    }
  }

  private async fetchAllDiscountsAndCache(
    search?: string,
    status?: string,
  ): Promise<any[]> {
    const queryParts: string[] = [];
    if (search) queryParts.push(search);
    if (status) queryParts.push(`status:${status.toLowerCase()}`);
    const shopifyQuery =
      queryParts.length > 0 ? queryParts.join(' ') : undefined;

    const searchKey = encodeURIComponent(shopifyQuery || '');
    const cacheKey = `${RedisKeys.ShopifyDiscountAllCache}:${searchKey}`;

    const cached: any[] | null = await this.redisService.get(cacheKey);
    if (cached) return cached;

    // Collect all code discounts by looping through Shopify cursor pages
    const allCodeNodes: any[] = [];
    let cursor: string | null = null;
    let hasNextPage = true;
    while (hasNextPage) {
      const result = await this.fetchDiscountsPage(cursor, 250, shopifyQuery);
      allCodeNodes.push(...result.nodes);
      hasNextPage = result.hasNextPage;
      cursor = result.endCursor;
    }

    // Collect all automatic discounts in parallel
    const [bxgy, order, freeShipping, product] = await Promise.all([
      this.fetchAutomaticBxgyDiscounts(search, status),
      this.fetchAutomaticOrderDiscounts(search, status),
      this.fetchAutomaticFreeShippingDiscounts(search, status),
      this.fetchAutomaticProductDiscounts(search, status),
    ]);

    const all = [
      ...bxgy,
      ...order,
      ...freeShipping,
      ...product,
      ...allCodeNodes,
    ];
    await this.redisService.set(cacheKey, all, 1800);
    return all;
  }

  async refreshDiscountCache(): Promise<{ success: boolean }> {
    await this.redisService.resetByPattern('shopify-discount-*');
    return { success: true };
  }

  async getDiscountsPaginated(
    page: number,
    limit: number,
    search?: string,
    status?: string,
  ) {
    const all = await this.fetchAllDiscountsAndCache(search, status);
    const totalCount = all.length;
    const totalPages = Math.ceil(totalCount / limit);
    const start = (page - 1) * limit;
    const data = all.slice(start, start + limit);

    return { data, totalCount, totalPages, page, limit };
  }

  async getDiscounts() {
    const query = `
      query {
        codeDiscountNodes(first: 100) {
          nodes {
            id
            codeDiscount {
              ... on DiscountCodeBasic {
                title
                summary
                status
                startsAt
                endsAt
                usageLimit
                appliesOncePerCustomer
                codes(first: 1) {
                  edges {
                    node {
                      code
                      asyncUsageCount
                    }
                  }
                }
                customerGets {
                  value {
                    ... on DiscountPercentage {
                      percentage
                    }
                    ... on DiscountAmount {
                      amount {
                        amount
                      }
                    }
                  }
                }
                minimumRequirement {
                  ... on DiscountMinimumSubtotal {
                    greaterThanOrEqualToSubtotal {
                      amount
                      currencyCode
                    }
                  }
                  ... on DiscountMinimumQuantity {
                    greaterThanOrEqualToQuantity
                  }
                }
                combinesWith {
                  productDiscounts
                  orderDiscounts
                  shippingDiscounts
                }
              }
              ... on DiscountCodeBxgy {
                title
                summary
                status
                startsAt
                endsAt
                usageLimit
                appliesOncePerCustomer
                codes(first: 1) {
                  edges {
                    node {
                      code
                      asyncUsageCount
                    }
                  }
                }
                combinesWith {
                  productDiscounts
                  orderDiscounts
                  shippingDiscounts
                }
              }
              ... on DiscountCodeFreeShipping {
                title
                summary
                status
                startsAt
                endsAt
                usageLimit
                appliesOncePerCustomer
                codes(first: 1) {
                  edges {
                    node {
                      code
                      asyncUsageCount
                    }
                  }
                }
                combinesWith {
                  productDiscounts
                  orderDiscounts
                  shippingDiscounts
                }
              }
            }
          }
        }
      }
    `;

    try {
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(query);
      });

      this.handleGraphQLErrors(response);

      return response.data.codeDiscountNodes.nodes;
    } catch (error) {
      this.logError('Error fetching discounts', error);
      throw new HttpException(
        'Unable to fetch discounts from Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateOrderDiscount(dto: UpdateOrderDiscountDto) {
    const mutation = `
      mutation discountCodeBasicUpdate($id: ID!, $basicCodeDiscount: DiscountCodeBasicInput!) {
        discountCodeBasicUpdate(id: $id, basicCodeDiscount: $basicCodeDiscount) {
          codeDiscountNode {
            id
            codeDiscount {
              ... on DiscountCodeBasic {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const shopifyGid = dto.id.includes('gid://')
        ? dto.id
        : `gid://shopify/DiscountCodeNode/${dto.id}`;

      const input = this.buildDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { id: shopifyGid, basicCodeDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountCodeBasicUpdate.userErrors',
      );

      await this.shopifyDiscountModel.findOneAndUpdate(
        { shopifyId: shopifyGid },
        {
          ...(dto.title && { title: dto.title }),
          ...(dto.code && { code: dto.code.toUpperCase() }),
          ...(dto.valueType && { valueType: dto.valueType }),
          ...(dto.value != null && { value: dto.value }),
          ...(dto.startsAt && { startsAt: new Date(dto.startsAt) }),
          ...('endsAt' in dto && {
            endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          }),
          ...(dto.minimumRequirementType && {
            minimumRequirementType: dto.minimumRequirementType,
          }),
          ...(dto.minimumRequirementValue != null && {
            minimumRequirementValue: dto.minimumRequirementValue,
          }),
          ...(dto.usageLimit != null && { usageLimit: dto.usageLimit }),
          ...(dto.appliesOncePerCustomer != null && {
            appliesOncePerCustomer: dto.appliesOncePerCustomer,
          }),
          ...(dto.combinesWithProductDiscounts != null && {
            combinesWithProductDiscounts: dto.combinesWithProductDiscounts,
          }),
          ...(dto.combinesWithOrderDiscounts != null && {
            combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts,
          }),
          ...(dto.combinesWithShippingDiscounts != null && {
            combinesWithShippingDiscounts: dto.combinesWithShippingDiscounts,
          }),
        },
      );

      await this.redisService.resetByPattern('shopify-discount-*');

      return response.data.discountCodeBasicUpdate.codeDiscountNode;
    } catch (error) {
      this.logError('Error updating order discount', error);
      throw new HttpException(
        error?.message || 'Unable to update discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private buildAutomaticOrderDiscountInput(
    dto: CreateAutomaticOrderDiscountDto | UpdateAutomaticOrderDiscountDto,
  ) {
    const input: any = {};

    if (dto.title) input.title = dto.title;
    if ('startsAt' in dto && dto.startsAt) input.startsAt = dto.startsAt;
    if ('endsAt' in dto) input.endsAt = dto.endsAt ?? null;

    if (dto.valueType && dto.value != null) {
      if (dto.valueType === DiscountValueType.PERCENTAGE) {
        input.customerGets = {
          value: { percentage: dto.value / 100 },
          items: { all: true },
        };
      } else {
        input.customerGets = {
          value: {
            discountAmount: {
              amount: dto.value.toString(),
              appliesOnEachItem: false,
            },
          },
          items: { all: true },
        };
      }
    }

    const minimumRequirement: any = {};
    if (
      dto.minimumRequirementType === DiscountMinimumRequirementType.SUBTOTAL &&
      dto.minimumRequirementValue != null
    ) {
      minimumRequirement.subtotal = {
        greaterThanOrEqualToSubtotal: dto.minimumRequirementValue.toString(),
      };
    } else if (
      dto.minimumRequirementType === DiscountMinimumRequirementType.QUANTITY &&
      dto.minimumRequirementValue != null
    ) {
      minimumRequirement.quantity = {
        greaterThanOrEqualToQuantity: String(dto.minimumRequirementValue),
      };
    }
    if (Object.keys(minimumRequirement).length > 0) {
      input.minimumRequirement = minimumRequirement;
    }

    input.combinesWith = {
      productDiscounts: dto.combinesWithProductDiscounts ?? false,
      orderDiscounts: dto.combinesWithOrderDiscounts ?? false,
      shippingDiscounts: dto.combinesWithShippingDiscounts ?? false,
    };

    return input;
  }

  async createAutomaticOrderDiscount(dto: CreateAutomaticOrderDiscountDto) {
    const mutation = `
      mutation discountAutomaticBasicCreate($automaticBasicDiscount: DiscountAutomaticBasicInput!) {
        discountAutomaticBasicCreate(automaticBasicDiscount: $automaticBasicDiscount) {
          automaticDiscountNode {
            id
            automaticDiscount {
              ... on DiscountAutomaticBasic {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const input = this.buildAutomaticOrderDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { automaticBasicDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountAutomaticBasicCreate.userErrors',
      );

      const node =
        response.data.discountAutomaticBasicCreate.automaticDiscountNode;
      const shopifyId = node.id;

      await this.shopifyDiscountModel.create({
        shopifyId,
        title: dto.title,
        discountKind: ShopifyDiscountKind.ORDER_DISCOUNT_AUTOMATIC,
        valueType:
          dto.valueType === DiscountValueType.PERCENTAGE
            ? ShopifyDiscountValueType.PERCENTAGE
            : ShopifyDiscountValueType.FIXED_AMOUNT,
        value: dto.value,
        startsAt: new Date(dto.startsAt),
        endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
        minimumRequirementType:
          (dto.minimumRequirementType as unknown as ShopifyDiscountMinimumRequirementType) ??
          ShopifyDiscountMinimumRequirementType.NONE,
        minimumRequirementValue: dto.minimumRequirementValue,
        combinesWithProductDiscounts: dto.combinesWithProductDiscounts ?? false,
        combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts ?? false,
        combinesWithShippingDiscounts:
          dto.combinesWithShippingDiscounts ?? false,
        createdAt: new Date(),
      });

      await this.redisService.resetByPattern('shopify-discount-*');

      return { shopifyId };
    } catch (error) {
      this.logError('Error creating automatic order discount', error);
      throw new HttpException(
        'Unable to create automatic order discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateAutomaticOrderDiscount(dto: UpdateAutomaticOrderDiscountDto) {
    const mutation = `
      mutation discountAutomaticBasicUpdate($id: ID!, $automaticBasicDiscount: DiscountAutomaticBasicInput!) {
        discountAutomaticBasicUpdate(id: $id, automaticBasicDiscount: $automaticBasicDiscount) {
          automaticDiscountNode {
            id
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const shopifyGid = dto.id.includes('gid://')
        ? dto.id
        : `gid://shopify/DiscountAutomaticNode/${dto.id}`;

      const input = this.buildAutomaticOrderDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { id: shopifyGid, automaticBasicDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountAutomaticBasicUpdate.userErrors',
      );

      await this.shopifyDiscountModel.findOneAndUpdate(
        { shopifyId: shopifyGid },
        {
          ...(dto.title && { title: dto.title }),
          ...(dto.valueType && { valueType: dto.valueType }),
          ...(dto.value != null && { value: dto.value }),
          ...(dto.startsAt && { startsAt: new Date(dto.startsAt) }),
          ...('endsAt' in dto && {
            endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          }),
          ...(dto.minimumRequirementType && {
            minimumRequirementType: dto.minimumRequirementType,
          }),
          ...(dto.minimumRequirementValue != null && {
            minimumRequirementValue: dto.minimumRequirementValue,
          }),
          ...(dto.combinesWithProductDiscounts != null && {
            combinesWithProductDiscounts: dto.combinesWithProductDiscounts,
          }),
          ...(dto.combinesWithOrderDiscounts != null && {
            combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts,
          }),
          ...(dto.combinesWithShippingDiscounts != null && {
            combinesWithShippingDiscounts: dto.combinesWithShippingDiscounts,
          }),
        },
      );

      await this.redisService.resetByPattern('shopify-discount-*');

      return response.data.discountAutomaticBasicUpdate.automaticDiscountNode;
    } catch (error) {
      this.logError('Error updating automatic order discount', error);
      throw new HttpException(
        error?.message ||
          'Unable to update automatic order discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private buildProductDiscountInput(
    dto: CreateProductDiscountDto | UpdateProductDiscountDto,
  ) {
    const input: any = {};

    if ('title' in dto && dto.title) input.title = dto.title;
    if ('code' in dto && dto.code) input.code = dto.code;
    if ('startsAt' in dto && dto.startsAt) input.startsAt = dto.startsAt;
    if ('endsAt' in dto) input.endsAt = dto.endsAt ?? null;
    if ('usageLimit' in dto) input.usageLimit = dto.usageLimit ?? null;
    if ('appliesOncePerCustomer' in dto)
      input.appliesOncePerCustomer = dto.appliesOncePerCustomer ?? false;

    if (dto.valueType && dto.value != null) {
      const appliesTo = dto.appliesTo ?? ProductDiscountAppliesTo.ALL;
      const toProductGid = (id: string) =>
        id.startsWith('gid://') ? id : `gid://shopify/Product/${id}`;
      const toCollectionGid = (id: string) =>
        id.startsWith('gid://') ? id : `gid://shopify/Collection/${id}`;

      let items: any;
      if (
        appliesTo === ProductDiscountAppliesTo.PRODUCTS &&
        dto.productIds?.length
      ) {
        items = {
          products: { productsToAdd: dto.productIds.map(toProductGid) },
        };
      } else if (
        appliesTo === ProductDiscountAppliesTo.COLLECTIONS &&
        dto.collectionIds?.length
      ) {
        items = {
          collections: { add: dto.collectionIds.map(toCollectionGid) },
        };
      } else {
        items = { all: true };
      }

      if (dto.valueType === DiscountValueType.PERCENTAGE) {
        input.customerGets = { value: { percentage: dto.value / 100 }, items };
      } else if (dto.valueType === DiscountValueType.FIXED_AMOUNT) {
        input.customerGets = {
          value: {
            discountAmount: {
              amount: dto.value.toString(),
              appliesOnEachItem: false,
            },
          },
          items,
        };
      }
    }

    if (
      dto.minimumRequirementType &&
      dto.minimumRequirementType !== DiscountMinimumRequirementType.NONE
    ) {
      if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.SUBTOTAL
      ) {
        input.minimumRequirement = {
          subtotal: {
            greaterThanOrEqualToSubtotal:
              dto.minimumRequirementValue?.toString() ?? '0',
          },
        };
      } else if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.QUANTITY
      ) {
        input.minimumRequirement = {
          quantity: {
            greaterThanOrEqualToQuantity: String(
              dto.minimumRequirementValue ?? 0,
            ),
          },
        };
      }
    }

    input.combinesWith = {
      productDiscounts: dto.combinesWithProductDiscounts ?? false,
      orderDiscounts: dto.combinesWithOrderDiscounts ?? false,
      shippingDiscounts: dto.combinesWithShippingDiscounts ?? false,
    };

    input.customerSelection = { all: true };

    return input;
  }

  async createProductDiscount(
    dto: CreateProductDiscountDto,
    createdBy?: string,
  ) {
    const mutation = `
      mutation discountCodeBasicCreate($basicCodeDiscount: DiscountCodeBasicInput!) {
        discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
          codeDiscountNode {
            id
            codeDiscount {
              ... on DiscountCodeBasic {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const input = this.buildProductDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { basicCodeDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountCodeBasicCreate.userErrors',
      );

      const node = response.data.discountCodeBasicCreate.codeDiscountNode;
      const shopifyId = node.id;

      await this.shopifyDiscountModel.create({
        shopifyId,
        title: dto.title,
        code: dto.code.toUpperCase(),
        discountKind: ShopifyDiscountKind.PRODUCT_DISCOUNT,
        valueType:
          dto.valueType === DiscountValueType.PERCENTAGE
            ? ShopifyDiscountValueType.PERCENTAGE
            : ShopifyDiscountValueType.FIXED_AMOUNT,
        value: dto.value,
        appliesTo: dto.appliesTo,
        productIds: dto.productIds,
        collectionIds: dto.collectionIds,
        startsAt: new Date(dto.startsAt),
        endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
        minimumRequirementType:
          (dto.minimumRequirementType as unknown as ShopifyDiscountMinimumRequirementType) ??
          ShopifyDiscountMinimumRequirementType.NONE,
        minimumRequirementValue: dto.minimumRequirementValue,
        usageLimit: dto.usageLimit,
        appliesOncePerCustomer: dto.appliesOncePerCustomer ?? false,
        combinesWithProductDiscounts: dto.combinesWithProductDiscounts ?? false,
        combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts ?? false,
        combinesWithShippingDiscounts:
          dto.combinesWithShippingDiscounts ?? false,
        createdAt: new Date(),
        createdBy,
      });

      await this.redisService.resetByPattern('shopify-discount-*');

      return { shopifyId, codeDiscount: node.codeDiscount };
    } catch (error) {
      this.logError('Error creating product discount', error);
      throw new HttpException(
        'Unable to create product discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateProductDiscount(dto: UpdateProductDiscountDto) {
    const mutation = `
      mutation discountCodeBasicUpdate($id: ID!, $basicCodeDiscount: DiscountCodeBasicInput!) {
        discountCodeBasicUpdate(id: $id, basicCodeDiscount: $basicCodeDiscount) {
          codeDiscountNode {
            id
            codeDiscount {
              ... on DiscountCodeBasic {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const shopifyGid = dto.id.includes('gid://')
        ? dto.id
        : `gid://shopify/DiscountCodeNode/${dto.id}`;

      const input = this.buildProductDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { id: shopifyGid, basicCodeDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountCodeBasicUpdate.userErrors',
      );

      await this.shopifyDiscountModel.findOneAndUpdate(
        { shopifyId: shopifyGid },
        {
          ...(dto.title && { title: dto.title }),
          ...(dto.code && { code: dto.code.toUpperCase() }),
          ...(dto.valueType && { valueType: dto.valueType }),
          ...(dto.value != null && { value: dto.value }),
          ...(dto.appliesTo && { appliesTo: dto.appliesTo }),
          ...(dto.productIds && { productIds: dto.productIds }),
          ...(dto.collectionIds && { collectionIds: dto.collectionIds }),
          ...(dto.startsAt && { startsAt: new Date(dto.startsAt) }),
          ...('endsAt' in dto && {
            endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          }),
          ...(dto.minimumRequirementType && {
            minimumRequirementType: dto.minimumRequirementType,
          }),
          ...(dto.minimumRequirementValue != null && {
            minimumRequirementValue: dto.minimumRequirementValue,
          }),
          ...(dto.usageLimit != null && { usageLimit: dto.usageLimit }),
          ...(dto.appliesOncePerCustomer != null && {
            appliesOncePerCustomer: dto.appliesOncePerCustomer,
          }),
          ...(dto.combinesWithProductDiscounts != null && {
            combinesWithProductDiscounts: dto.combinesWithProductDiscounts,
          }),
          ...(dto.combinesWithOrderDiscounts != null && {
            combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts,
          }),
          ...(dto.combinesWithShippingDiscounts != null && {
            combinesWithShippingDiscounts: dto.combinesWithShippingDiscounts,
          }),
        },
      );

      await this.redisService.resetByPattern('shopify-discount-*');

      return response.data.discountCodeBasicUpdate.codeDiscountNode;
    } catch (error) {
      this.logError('Error updating product discount', error);
      throw new HttpException(
        error?.message || 'Unable to update product discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private buildAutomaticProductDiscountInput(
    dto: CreateAutomaticProductDiscountDto | UpdateAutomaticProductDiscountDto,
  ) {
    const toProductGid = (id: string) =>
      id.startsWith('gid://') ? id : `gid://shopify/Product/${id}`;
    const toCollectionGid = (id: string) =>
      id.startsWith('gid://') ? id : `gid://shopify/Collection/${id}`;

    const input: any = {};

    if ('title' in dto && dto.title) input.title = dto.title;
    if ('startsAt' in dto && dto.startsAt) input.startsAt = dto.startsAt;
    if ('endsAt' in dto) input.endsAt = dto.endsAt ?? null;

    if (dto.valueType && dto.value != null) {
      const appliesTo = dto.appliesTo ?? ProductDiscountAppliesTo.ALL;

      let items: any;
      if (
        appliesTo === ProductDiscountAppliesTo.PRODUCTS &&
        dto.productIds?.length
      ) {
        items = {
          products: { productsToAdd: dto.productIds.map(toProductGid) },
        };
      } else if (
        appliesTo === ProductDiscountAppliesTo.COLLECTIONS &&
        dto.collectionIds?.length
      ) {
        items = {
          collections: { add: dto.collectionIds.map(toCollectionGid) },
        };
      } else {
        items = { all: true };
      }

      if (dto.valueType === DiscountValueType.PERCENTAGE) {
        input.customerGets = { value: { percentage: dto.value / 100 }, items };
      } else {
        input.customerGets = {
          value: {
            discountAmount: {
              amount: dto.value.toString(),
              appliesOnEachItem: false,
            },
          },
          items,
        };
      }
    }

    if (
      dto.minimumRequirementType &&
      dto.minimumRequirementType !== DiscountMinimumRequirementType.NONE
    ) {
      if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.SUBTOTAL
      ) {
        input.minimumRequirement = {
          subtotal: {
            greaterThanOrEqualToSubtotal:
              dto.minimumRequirementValue?.toString() ?? '0',
          },
        };
      } else if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.QUANTITY
      ) {
        input.minimumRequirement = {
          quantity: {
            greaterThanOrEqualToQuantity: String(
              dto.minimumRequirementValue ?? 0,
            ),
          },
        };
      }
    }

    input.combinesWith = {
      productDiscounts: dto.combinesWithProductDiscounts ?? false,
      orderDiscounts: dto.combinesWithOrderDiscounts ?? false,
      shippingDiscounts: dto.combinesWithShippingDiscounts ?? false,
    };

    return input;
  }

  async createAutomaticProductDiscount(dto: CreateAutomaticProductDiscountDto) {
    const mutation = `
      mutation discountAutomaticBasicCreate($automaticBasicDiscount: DiscountAutomaticBasicInput!) {
        discountAutomaticBasicCreate(automaticBasicDiscount: $automaticBasicDiscount) {
          automaticDiscountNode {
            id
            automaticDiscount {
              ... on DiscountAutomaticBasic {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const input = this.buildAutomaticProductDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { automaticBasicDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountAutomaticBasicCreate.userErrors',
      );

      const node =
        response.data.discountAutomaticBasicCreate.automaticDiscountNode;
      const shopifyId = node.id;

      await this.shopifyDiscountModel.create({
        shopifyId,
        title: dto.title,
        discountKind: ShopifyDiscountKind.PRODUCT_DISCOUNT_AUTOMATIC,
        valueType:
          dto.valueType === DiscountValueType.PERCENTAGE
            ? ShopifyDiscountValueType.PERCENTAGE
            : ShopifyDiscountValueType.FIXED_AMOUNT,
        value: dto.value,
        appliesTo: dto.appliesTo,
        productIds: dto.productIds,
        collectionIds: dto.collectionIds,
        startsAt: new Date(dto.startsAt),
        endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
        minimumRequirementType:
          (dto.minimumRequirementType as unknown as ShopifyDiscountMinimumRequirementType) ??
          ShopifyDiscountMinimumRequirementType.NONE,
        minimumRequirementValue: dto.minimumRequirementValue,
        combinesWithProductDiscounts: dto.combinesWithProductDiscounts ?? false,
        combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts ?? false,
        combinesWithShippingDiscounts:
          dto.combinesWithShippingDiscounts ?? false,
        createdAt: new Date(),
      });

      await this.redisService.resetByPattern('shopify-discount-*');

      return { shopifyId, automaticDiscount: node.automaticDiscount };
    } catch (error) {
      this.logError('Error creating automatic product discount', error);
      throw new HttpException(
        'Unable to create automatic product discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateAutomaticProductDiscount(dto: UpdateAutomaticProductDiscountDto) {
    const mutation = `
      mutation discountAutomaticBasicUpdate($id: ID!, $automaticBasicDiscount: DiscountAutomaticBasicInput!) {
        discountAutomaticBasicUpdate(id: $id, automaticBasicDiscount: $automaticBasicDiscount) {
          automaticDiscountNode {
            id
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const shopifyGid = dto.id.includes('gid://')
        ? dto.id
        : `gid://shopify/DiscountAutomaticNode/${dto.id}`;

      const input = this.buildAutomaticProductDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { id: shopifyGid, automaticBasicDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountAutomaticBasicUpdate.userErrors',
      );

      await this.shopifyDiscountModel.findOneAndUpdate(
        { shopifyId: shopifyGid },
        {
          ...(dto.title && { title: dto.title }),
          ...(dto.valueType && { valueType: dto.valueType }),
          ...(dto.value != null && { value: dto.value }),
          ...(dto.appliesTo && { appliesTo: dto.appliesTo }),
          ...(dto.productIds && { productIds: dto.productIds }),
          ...(dto.collectionIds && { collectionIds: dto.collectionIds }),
          ...(dto.startsAt && { startsAt: new Date(dto.startsAt) }),
          ...('endsAt' in dto && {
            endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          }),
          ...(dto.minimumRequirementType && {
            minimumRequirementType: dto.minimumRequirementType,
          }),
          ...(dto.minimumRequirementValue != null && {
            minimumRequirementValue: dto.minimumRequirementValue,
          }),
          ...(dto.combinesWithProductDiscounts != null && {
            combinesWithProductDiscounts: dto.combinesWithProductDiscounts,
          }),
          ...(dto.combinesWithOrderDiscounts != null && {
            combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts,
          }),
          ...(dto.combinesWithShippingDiscounts != null && {
            combinesWithShippingDiscounts: dto.combinesWithShippingDiscounts,
          }),
        },
      );

      await this.redisService.resetByPattern('shopify-discount-*');

      return response.data.discountAutomaticBasicUpdate.automaticDiscountNode;
    } catch (error) {
      this.logError('Error updating automatic product discount', error);
      throw new HttpException(
        error?.message ||
          'Unable to update automatic product discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private buildBxgyDiscountInput(
    dto: CreateBxgyDiscountDto | UpdateBxgyDiscountDto,
  ) {
    const toProductGid = (id: string) =>
      id.startsWith('gid://') ? id : `gid://shopify/Product/${id}`;
    const toCollectionGid = (id: string) =>
      id.startsWith('gid://') ? id : `gid://shopify/Collection/${id}`;

    const buildItems = (
      scope: string | undefined,
      productIds?: string[],
      collectionIds?: string[],
    ) => {
      if (scope === 'PRODUCTS' && productIds?.length) {
        return { products: { productsToAdd: productIds.map(toProductGid) } };
      } else if (scope === 'COLLECTIONS' && collectionIds?.length) {
        return { collections: { add: collectionIds.map(toCollectionGid) } };
      }
      return { all: true };
    };

    const input: any = {};

    if ('title' in dto && dto.title) input.title = dto.title;
    if ('code' in dto && dto.code) input.code = dto.code;
    if ('startsAt' in dto && dto.startsAt) input.startsAt = dto.startsAt;
    if ('endsAt' in dto) input.endsAt = dto.endsAt ?? null;
    if ('usageLimit' in dto) input.usageLimit = dto.usageLimit ?? null;
    if ('appliesOncePerCustomer' in dto)
      input.appliesOncePerCustomer = dto.appliesOncePerCustomer ?? false;

    if (dto.buyQuantityOrAmount != null) {
      const buyItems = buildItems(
        dto.buyProductScope,
        dto.buyProductIds,
        dto.buyCollectionIds,
      );
      if (dto.buyRequirementType === BxgyBuyRequirementType.AMOUNT) {
        input.customerBuys = {
          value: { amount: String(dto.buyQuantityOrAmount) },
          items: buyItems,
        };
      } else {
        input.customerBuys = {
          value: { quantity: String(dto.buyQuantityOrAmount) },
          items: buyItems,
        };
      }
    }

    if (dto.getQuantity != null && dto.bxgyDiscountType) {
      const getItems = buildItems(
        dto.getProductScope,
        dto.getProductIds,
        dto.getCollectionIds,
      );
      let effect: any;
      if (dto.bxgyDiscountType === BxgyDiscountType.FREE) {
        effect = { percentage: 1.0 };
      } else if (
        dto.bxgyDiscountType === BxgyDiscountType.PERCENTAGE &&
        dto.bxgyDiscountValue != null
      ) {
        effect = { percentage: dto.bxgyDiscountValue / 100 };
      } else if (
        dto.bxgyDiscountType === BxgyDiscountType.AMOUNT &&
        dto.bxgyDiscountValue != null
      ) {
        effect = {
          discountAmount: {
            amount: String(dto.bxgyDiscountValue),
            appliesOnEachItem: true,
          },
        };
      } else {
        effect = { percentage: 1.0 };
      }
      input.customerGets = {
        value: {
          discountOnQuantity: {
            quantity: String(dto.getQuantity),
            effect,
          },
        },
        items: getItems,
      };
    }

    input.combinesWith = {
      productDiscounts: dto.combinesWithProductDiscounts ?? false,
      orderDiscounts: dto.combinesWithOrderDiscounts ?? false,
      shippingDiscounts: dto.combinesWithShippingDiscounts ?? false,
    };

    input.customerSelection = { all: true };

    return input;
  }

  async createBxgyDiscount(dto: CreateBxgyDiscountDto, createdBy?: string) {
    const mutation = `
      mutation discountCodeBxgyCreate($bxgyCodeDiscount: DiscountCodeBxgyInput!) {
        discountCodeBxgyCreate(bxgyCodeDiscount: $bxgyCodeDiscount) {
          codeDiscountNode {
            id
            codeDiscount {
              ... on DiscountCodeBxgy {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const input = this.buildBxgyDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { bxgyCodeDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountCodeBxgyCreate.userErrors',
      );

      const node = response.data.discountCodeBxgyCreate.codeDiscountNode;
      const shopifyId = node.id;

      await this.shopifyDiscountModel.create({
        shopifyId,
        title: dto.title,
        code: dto.code.toUpperCase(),
        discountKind: ShopifyDiscountKind.BXGY,
        buyRequirementType: dto.buyRequirementType,
        buyQuantityOrAmount: dto.buyQuantityOrAmount,
        buyProductScope: dto.buyProductScope,
        buyProductIds: dto.buyProductIds,
        buyCollectionIds: dto.buyCollectionIds,
        getQuantity: dto.getQuantity,
        getProductScope: dto.getProductScope,
        getProductIds: dto.getProductIds,
        getCollectionIds: dto.getCollectionIds,
        bxgyDiscountType: dto.bxgyDiscountType,
        bxgyDiscountValue: dto.bxgyDiscountValue,
        startsAt: new Date(dto.startsAt),
        endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
        usageLimit: dto.usageLimit,
        appliesOncePerCustomer: dto.appliesOncePerCustomer ?? false,
        combinesWithProductDiscounts: dto.combinesWithProductDiscounts ?? false,
        combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts ?? false,
        combinesWithShippingDiscounts:
          dto.combinesWithShippingDiscounts ?? false,
        createdAt: new Date(),
        createdBy,
      });

      await this.redisService.resetByPattern('shopify-discount-*');

      return { shopifyId, codeDiscount: node.codeDiscount };
    } catch (error) {
      this.logError('Error creating BXGY discount', error);
      throw new HttpException(
        error?.message || 'Unable to create BXGY discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateBxgyDiscount(dto: UpdateBxgyDiscountDto) {
    const mutation = `
      mutation discountCodeBxgyUpdate($id: ID!, $bxgyCodeDiscount: DiscountCodeBxgyInput!) {
        discountCodeBxgyUpdate(id: $id, bxgyCodeDiscount: $bxgyCodeDiscount) {
          codeDiscountNode {
            id
            codeDiscount {
              ... on DiscountCodeBxgy {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const shopifyGid = dto.id.includes('gid://')
        ? dto.id
        : `gid://shopify/DiscountCodeNode/${dto.id}`;

      const input = this.buildBxgyDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { id: shopifyGid, bxgyCodeDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountCodeBxgyUpdate.userErrors',
      );

      await this.shopifyDiscountModel.findOneAndUpdate(
        { shopifyId: shopifyGid },
        {
          ...(dto.title && { title: dto.title }),
          ...(dto.code && { code: dto.code.toUpperCase() }),
          ...(dto.buyRequirementType && {
            buyRequirementType: dto.buyRequirementType,
          }),
          ...(dto.buyQuantityOrAmount != null && {
            buyQuantityOrAmount: dto.buyQuantityOrAmount,
          }),
          ...(dto.buyProductScope && { buyProductScope: dto.buyProductScope }),
          ...(dto.buyProductIds && { buyProductIds: dto.buyProductIds }),
          ...(dto.buyCollectionIds && {
            buyCollectionIds: dto.buyCollectionIds,
          }),
          ...(dto.getQuantity != null && { getQuantity: dto.getQuantity }),
          ...(dto.getProductScope && { getProductScope: dto.getProductScope }),
          ...(dto.getProductIds && { getProductIds: dto.getProductIds }),
          ...(dto.getCollectionIds && {
            getCollectionIds: dto.getCollectionIds,
          }),
          ...(dto.bxgyDiscountType && {
            bxgyDiscountType: dto.bxgyDiscountType,
          }),
          ...(dto.bxgyDiscountValue != null && {
            bxgyDiscountValue: dto.bxgyDiscountValue,
          }),
          ...(dto.startsAt && { startsAt: new Date(dto.startsAt) }),
          ...('endsAt' in dto && {
            endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          }),
          ...(dto.usageLimit != null && { usageLimit: dto.usageLimit }),
          ...(dto.appliesOncePerCustomer != null && {
            appliesOncePerCustomer: dto.appliesOncePerCustomer,
          }),
          ...(dto.combinesWithProductDiscounts != null && {
            combinesWithProductDiscounts: dto.combinesWithProductDiscounts,
          }),
          ...(dto.combinesWithOrderDiscounts != null && {
            combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts,
          }),
          ...(dto.combinesWithShippingDiscounts != null && {
            combinesWithShippingDiscounts: dto.combinesWithShippingDiscounts,
          }),
        },
      );

      await this.redisService.resetByPattern('shopify-discount-*');

      return response.data.discountCodeBxgyUpdate.codeDiscountNode;
    } catch (error) {
      this.logError('Error updating BXGY discount', error);
      throw new HttpException(
        error?.message || 'Unable to update BXGY discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private buildAutomaticBxgyDiscountInput(
    dto: CreateAutomaticBxgyDiscountDto | UpdateAutomaticBxgyDiscountDto,
  ) {
    const toProductGid = (id: string) =>
      id.startsWith('gid://') ? id : `gid://shopify/Product/${id}`;
    const toCollectionGid = (id: string) =>
      id.startsWith('gid://') ? id : `gid://shopify/Collection/${id}`;

    const buildItems = (
      scope: string | undefined,
      productIds?: string[],
      collectionIds?: string[],
    ) => {
      if (scope === 'PRODUCTS' && productIds?.length) {
        return { products: { productsToAdd: productIds.map(toProductGid) } };
      } else if (scope === 'COLLECTIONS' && collectionIds?.length) {
        return { collections: { add: collectionIds.map(toCollectionGid) } };
      }
      return { all: true };
    };

    const input: any = {};

    if ('title' in dto && dto.title) input.title = dto.title;
    if ('startsAt' in dto && dto.startsAt) input.startsAt = dto.startsAt;
    if ('endsAt' in dto) input.endsAt = dto.endsAt ?? null;

    if (dto.buyQuantityOrAmount != null) {
      const buyItems = buildItems(
        dto.buyProductScope,
        dto.buyProductIds,
        dto.buyCollectionIds,
      );
      if (dto.buyRequirementType === BxgyBuyRequirementType.AMOUNT) {
        input.customerBuys = {
          value: { amount: String(dto.buyQuantityOrAmount) },
          items: buyItems,
        };
      } else {
        input.customerBuys = {
          value: { quantity: String(dto.buyQuantityOrAmount) },
          items: buyItems,
        };
      }
    }

    if (dto.getQuantity != null && dto.bxgyDiscountType) {
      const getItems = buildItems(
        dto.getProductScope,
        dto.getProductIds,
        dto.getCollectionIds,
      );
      let effect: any;
      if (dto.bxgyDiscountType === BxgyDiscountType.FREE) {
        effect = { percentage: 1.0 };
      } else if (
        dto.bxgyDiscountType === BxgyDiscountType.PERCENTAGE &&
        dto.bxgyDiscountValue != null
      ) {
        effect = { percentage: dto.bxgyDiscountValue / 100 };
      } else if (
        dto.bxgyDiscountType === BxgyDiscountType.AMOUNT &&
        dto.bxgyDiscountValue != null
      ) {
        effect = {
          discountAmount: {
            amount: String(dto.bxgyDiscountValue),
            appliesOnEachItem: true,
          },
        };
      } else {
        effect = { percentage: 1.0 };
      }
      input.customerGets = {
        value: {
          discountOnQuantity: {
            quantity: String(dto.getQuantity),
            effect,
          },
        },
        items: getItems,
      };
    }

    input.combinesWith = {
      productDiscounts: dto.combinesWithProductDiscounts ?? false,
      orderDiscounts: dto.combinesWithOrderDiscounts ?? false,
      shippingDiscounts: dto.combinesWithShippingDiscounts ?? false,
    };

    return input;
  }

  async createAutomaticBxgyDiscount(
    dto: CreateAutomaticBxgyDiscountDto,
    createdBy?: string,
  ) {
    const mutation = `
      mutation discountAutomaticBxgyCreate($automaticBxgyDiscount: DiscountAutomaticBxgyInput!) {
        discountAutomaticBxgyCreate(automaticBxgyDiscount: $automaticBxgyDiscount) {
          automaticDiscountNode {
            id
            automaticDiscount {
              ... on DiscountAutomaticBxgy {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const input = this.buildAutomaticBxgyDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { automaticBxgyDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountAutomaticBxgyCreate.userErrors',
      );

      const node =
        response.data.discountAutomaticBxgyCreate.automaticDiscountNode;
      const shopifyId = node.id;

      await this.shopifyDiscountModel.create({
        shopifyId,
        title: dto.title,
        discountKind: ShopifyDiscountKind.BXGY_AUTOMATIC,
        buyRequirementType: dto.buyRequirementType,
        buyQuantityOrAmount: dto.buyQuantityOrAmount,
        buyProductScope: dto.buyProductScope,
        buyProductIds: dto.buyProductIds,
        buyCollectionIds: dto.buyCollectionIds,
        getQuantity: dto.getQuantity,
        getProductScope: dto.getProductScope,
        getProductIds: dto.getProductIds,
        getCollectionIds: dto.getCollectionIds,
        bxgyDiscountType: dto.bxgyDiscountType,
        bxgyDiscountValue: dto.bxgyDiscountValue,
        startsAt: new Date(dto.startsAt),
        endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
        combinesWithProductDiscounts: dto.combinesWithProductDiscounts ?? false,
        combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts ?? false,
        combinesWithShippingDiscounts:
          dto.combinesWithShippingDiscounts ?? false,
        createdAt: new Date(),
        createdBy,
      });

      await this.redisService.resetByPattern('shopify-discount-*');

      return { shopifyId, automaticDiscount: node.automaticDiscount };
    } catch (error) {
      this.logError('Error creating automatic BXGY discount', error);
      throw new HttpException(
        'Unable to create automatic BXGY discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async updateAutomaticBxgyDiscount(dto: UpdateAutomaticBxgyDiscountDto) {
    const mutation = `
      mutation discountAutomaticBxgyUpdate($id: ID!, $automaticBxgyDiscount: DiscountAutomaticBxgyInput!) {
        discountAutomaticBxgyUpdate(id: $id, automaticBxgyDiscount: $automaticBxgyDiscount) {
          automaticDiscountNode {
            id
            automaticDiscount {
              ... on DiscountAutomaticBxgy {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    try {
      const shopifyGid = dto.id.includes('gid://')
        ? dto.id
        : `gid://shopify/DiscountAutomaticNode/${dto.id}`;

      const input = this.buildAutomaticBxgyDiscountInput(dto);
      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { id: shopifyGid, automaticBxgyDiscount: input },
        });
      });

      this.handleGraphQLErrors(
        response,
        'data.discountAutomaticBxgyUpdate.userErrors',
      );

      await this.shopifyDiscountModel.findOneAndUpdate(
        { shopifyId: shopifyGid },
        {
          ...(dto.title && { title: dto.title }),
          ...(dto.buyRequirementType && {
            buyRequirementType: dto.buyRequirementType,
          }),
          ...(dto.buyQuantityOrAmount != null && {
            buyQuantityOrAmount: dto.buyQuantityOrAmount,
          }),
          ...(dto.buyProductScope && { buyProductScope: dto.buyProductScope }),
          ...(dto.buyProductIds && { buyProductIds: dto.buyProductIds }),
          ...(dto.buyCollectionIds && {
            buyCollectionIds: dto.buyCollectionIds,
          }),
          ...(dto.getQuantity != null && { getQuantity: dto.getQuantity }),
          ...(dto.getProductScope && { getProductScope: dto.getProductScope }),
          ...(dto.getProductIds && { getProductIds: dto.getProductIds }),
          ...(dto.getCollectionIds && {
            getCollectionIds: dto.getCollectionIds,
          }),
          ...(dto.bxgyDiscountType && {
            bxgyDiscountType: dto.bxgyDiscountType,
          }),
          ...(dto.bxgyDiscountValue != null && {
            bxgyDiscountValue: dto.bxgyDiscountValue,
          }),
          ...(dto.startsAt && { startsAt: new Date(dto.startsAt) }),
          ...('endsAt' in dto && {
            endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          }),
          ...(dto.combinesWithProductDiscounts != null && {
            combinesWithProductDiscounts: dto.combinesWithProductDiscounts,
          }),
          ...(dto.combinesWithOrderDiscounts != null && {
            combinesWithOrderDiscounts: dto.combinesWithOrderDiscounts,
          }),
          ...(dto.combinesWithShippingDiscounts != null && {
            combinesWithShippingDiscounts: dto.combinesWithShippingDiscounts,
          }),
        },
      );

      await this.redisService.resetByPattern('shopify-discount-*');

      return response.data.discountAutomaticBxgyUpdate.automaticDiscountNode;
    } catch (error) {
      this.logError('Error updating automatic BXGY discount', error);
      throw new HttpException(
        error?.message ||
          'Unable to update automatic BXGY discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async createFreeShippingDiscount(
    dto: CreateFreeShippingDiscountDto,
    createdBy?: string,
  ) {
    const isCode = dto.method === FreeShippingMethod.CODE;

    const minimumRequirement: any = {};
    if (
      dto.minimumRequirementType &&
      dto.minimumRequirementType !== DiscountMinimumRequirementType.NONE
    ) {
      if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.SUBTOTAL
      ) {
        minimumRequirement.subtotal = {
          greaterThanOrEqualToSubtotal:
            dto.minimumRequirementValue?.toString() ?? '0',
        };
      } else if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.QUANTITY
      ) {
        minimumRequirement.quantity = {
          greaterThanOrEqualToQuantity: String(
            dto.minimumRequirementValue ?? 0,
          ),
        };
      }
    }

    if (isCode) {
      const mutation = `
        mutation discountCodeFreeShippingCreate($freeShippingCodeDiscount: DiscountCodeFreeShippingInput!) {
          discountCodeFreeShippingCreate(freeShippingCodeDiscount: $freeShippingCodeDiscount) {
            codeDiscountNode {
              id
              codeDiscount {
                ... on DiscountCodeFreeShipping {
                  title
                  startsAt
                  endsAt
                  codes(first: 1) {
                    edges { node { code } }
                  }
                }
              }
            }
            userErrors {
              field
              message
            }
          }
        }
      `;

      const input: any = {
        title: dto.title,
        code: dto.code?.toUpperCase(),
        startsAt: dto.startsAt,
        endsAt: dto.endsAt ?? null,
        usageLimit: dto.usageLimit ?? null,
        appliesOncePerCustomer: dto.appliesOncePerCustomer ?? false,
        customerSelection: { all: true },
        destination: { all: true },
        combinesWith: {
          productDiscounts: false,
          orderDiscounts: false,
          shippingDiscounts: false,
        },
      };

      if (Object.keys(minimumRequirement).length > 0) {
        input.minimumRequirement = minimumRequirement;
      }

      try {
        const response = await this.executeGraphQLRequest(async () => {
          const client = await this.getGraphQLClient();
          return await client.request(mutation, {
            variables: { freeShippingCodeDiscount: input },
          });
        });

        this.handleGraphQLErrors(
          response,
          'data.discountCodeFreeShippingCreate.userErrors',
        );

        const node =
          response.data.discountCodeFreeShippingCreate.codeDiscountNode;

        await this.shopifyDiscountModel.create({
          shopifyId: node.id,
          title: dto.title,
          code: dto.code?.toUpperCase(),
          discountKind: ShopifyDiscountKind.FREE_SHIPPING_CODE,
          startsAt: new Date(dto.startsAt),
          endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
          minimumRequirementType:
            (dto.minimumRequirementType as unknown as ShopifyDiscountMinimumRequirementType) ??
            ShopifyDiscountMinimumRequirementType.NONE,
          minimumRequirementValue: dto.minimumRequirementValue,
          usageLimit: dto.usageLimit,
          appliesOncePerCustomer: dto.appliesOncePerCustomer ?? false,
          createdAt: new Date(),
          createdBy,
        });

        await this.redisService.resetByPattern('shopify-discount-*');

        return { shopifyId: node.id, codeDiscount: node.codeDiscount };
      } catch (error) {
        this.logError('Error creating free shipping code discount', error);
        throw new HttpException(
          'Unable to create free shipping discount in Shopify.',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    } else {
      // Automatic free shipping
      const mutation = `
        mutation discountAutomaticFreeShippingCreate($freeShippingAutomaticDiscount: DiscountAutomaticFreeShippingInput!) {
          discountAutomaticFreeShippingCreate(freeShippingAutomaticDiscount: $freeShippingAutomaticDiscount) {
            automaticDiscountNode {
              id
              automaticDiscount {
                ... on DiscountAutomaticFreeShipping {
                  title
                  startsAt
                  endsAt
                }
              }
            }
            userErrors {
              field
              message
            }
          }
        }
      `;

      const input: any = {
        title: dto.title,
        startsAt: dto.startsAt,
        endsAt: dto.endsAt ?? null,
        destination: { all: true },
        combinesWith: {
          productDiscounts: false,
          orderDiscounts: false,
          shippingDiscounts: false,
        },
      };

      if (Object.keys(minimumRequirement).length > 0) {
        input.minimumRequirement = minimumRequirement;
      }

      try {
        const response = await this.executeGraphQLRequest(async () => {
          const client = await this.getGraphQLClient();
          return await client.request(mutation, {
            variables: { freeShippingAutomaticDiscount: input },
          });
        });

        this.handleGraphQLErrors(
          response,
          'data.discountAutomaticFreeShippingCreate.userErrors',
        );

        const node =
          response.data.discountAutomaticFreeShippingCreate
            .automaticDiscountNode;

        await this.shopifyDiscountModel.create({
          shopifyId: node.id,
          title: dto.title,
          discountKind: ShopifyDiscountKind.FREE_SHIPPING_AUTOMATIC,
          startsAt: new Date(dto.startsAt),
          endsAt: dto.endsAt ? new Date(dto.endsAt) : undefined,
          minimumRequirementType:
            (dto.minimumRequirementType as unknown as ShopifyDiscountMinimumRequirementType) ??
            ShopifyDiscountMinimumRequirementType.NONE,
          minimumRequirementValue: dto.minimumRequirementValue,
          createdAt: new Date(),
          createdBy,
        });

        await this.redisService.resetByPattern('shopify-discount-*');

        return {
          shopifyId: node.id,
          automaticDiscount: node.automaticDiscount,
        };
      } catch (error) {
        this.logError('Error creating automatic free shipping discount', error);
        throw new HttpException(
          'Unable to create automatic free shipping discount in Shopify.',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    }
  }

  async updateFreeShippingDiscount(dto: UpdateFreeShippingDiscountDto) {
    const codeMutation = `
      mutation discountCodeFreeShippingUpdate($id: ID!, $freeShippingCodeDiscount: DiscountCodeFreeShippingInput!) {
        discountCodeFreeShippingUpdate(id: $id, freeShippingCodeDiscount: $freeShippingCodeDiscount) {
          codeDiscountNode {
            id
            codeDiscount {
              ... on DiscountCodeFreeShipping {
                title
                startsAt
                endsAt
                codes(first: 1) {
                  edges { node { code } }
                }
              }
            }
          }
          userErrors { field message }
        }
      }
    `;

    const automaticMutation = `
      mutation discountAutomaticFreeShippingUpdate($id: ID!, $freeShippingAutomaticDiscount: DiscountAutomaticFreeShippingInput!) {
        discountAutomaticFreeShippingUpdate(id: $id, freeShippingAutomaticDiscount: $freeShippingAutomaticDiscount) {
          automaticDiscountNode {
            id
            automaticDiscount {
              ... on DiscountAutomaticFreeShipping {
                title
                startsAt
                endsAt
              }
            }
          }
          userErrors { field message }
        }
      }
    `;

    const shopifyGid = dto.id.includes('gid://')
      ? dto.id
      : `gid://shopify/DiscountCodeNode/${dto.id}`;
    const isAutomatic = shopifyGid.includes('DiscountAutomaticNode');
    const numericId = shopifyGid.split('/').pop() ?? dto.id;

    const buildMinimumRequirement = () => {
      if (
        dto.minimumRequirementType &&
        dto.minimumRequirementType !== DiscountMinimumRequirementType.NONE
      ) {
        if (
          dto.minimumRequirementType === DiscountMinimumRequirementType.SUBTOTAL
        ) {
          return {
            subtotal: {
              greaterThanOrEqualToSubtotal:
                dto.minimumRequirementValue?.toString() ?? '0',
            },
          };
        } else if (
          dto.minimumRequirementType === DiscountMinimumRequirementType.QUANTITY
        ) {
          return {
            quantity: {
              greaterThanOrEqualToQuantity: String(
                dto.minimumRequirementValue ?? 0,
              ),
            },
          };
        }
      } else if (
        dto.minimumRequirementType === DiscountMinimumRequirementType.NONE
      ) {
        return {
          subtotal: { greaterThanOrEqualToSubtotal: null },
          quantity: { greaterThanOrEqualToQuantity: null },
        };
      }
      return undefined;
    };

    try {
      if (isAutomatic) {
        const shopifyAutomaticGid = shopifyGid;
        const input: any = {
          destination: { all: true },
          combinesWith: {
            productDiscounts: false,
            orderDiscounts: false,
            shippingDiscounts: false,
          },
        };
        if (dto.title) input.title = dto.title;
        if (dto.startsAt) input.startsAt = dto.startsAt;
        input.endsAt = dto.endsAt ?? null;
        const minReq = buildMinimumRequirement();
        if (minReq) input.minimumRequirement = minReq;

        const response = await this.executeGraphQLRequest(async () => {
          const client = await this.getGraphQLClient();
          return await client.request(automaticMutation, {
            variables: {
              id: shopifyAutomaticGid,
              freeShippingAutomaticDiscount: input,
            },
          });
        });

        this.handleGraphQLErrors(
          response,
          'data.discountAutomaticFreeShippingUpdate.userErrors',
        );

        await this.shopifyDiscountModel.findOneAndUpdate(
          { shopifyId: shopifyGid },
          {
            ...(dto.title && { title: dto.title }),
            ...(dto.startsAt && { startsAt: new Date(dto.startsAt) }),
            ...('endsAt' in dto && {
              endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
            }),
            minimumRequirementType:
              dto.minimumRequirementType ??
              ShopifyDiscountMinimumRequirementType.NONE,
            minimumRequirementValue: dto.minimumRequirementValue,
          },
        );

        await this.redisService.resetByPattern('shopify-discount-*');
        return response.data.discountAutomaticFreeShippingUpdate
          .automaticDiscountNode;
      } else {
        const shopifyCodeGid = `gid://shopify/DiscountCodeFreeShipping/${numericId}`;
        const shopifyNodeGid = `gid://shopify/DiscountCodeNode/${numericId}`;
        const input: any = {
          customerSelection: { all: true },
          destination: { all: true },
          combinesWith: {
            productDiscounts: false,
            orderDiscounts: false,
            shippingDiscounts: false,
          },
        };
        if (dto.title) input.title = dto.title;
        if (dto.code) input.code = dto.code.toUpperCase();
        if (dto.startsAt) input.startsAt = dto.startsAt;
        input.endsAt = dto.endsAt ?? null;
        input.usageLimit = dto.usageLimit ?? null;
        input.appliesOncePerCustomer = dto.appliesOncePerCustomer ?? false;
        const minReq = buildMinimumRequirement();
        if (minReq) input.minimumRequirement = minReq;

        const response = await this.executeGraphQLRequest(async () => {
          const client = await this.getGraphQLClient();
          return await client.request(codeMutation, {
            variables: { id: shopifyCodeGid, freeShippingCodeDiscount: input },
          });
        });

        this.handleGraphQLErrors(
          response,
          'data.discountCodeFreeShippingUpdate.userErrors',
        );

        await this.shopifyDiscountModel.findOneAndUpdate(
          { shopifyId: shopifyNodeGid },
          {
            ...(dto.title && { title: dto.title }),
            ...(dto.code && { code: dto.code.toUpperCase() }),
            ...(dto.startsAt && { startsAt: new Date(dto.startsAt) }),
            ...('endsAt' in dto && {
              endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
            }),
            minimumRequirementType:
              dto.minimumRequirementType ??
              ShopifyDiscountMinimumRequirementType.NONE,
            minimumRequirementValue: dto.minimumRequirementValue,
            usageLimit: dto.usageLimit,
            appliesOncePerCustomer: dto.appliesOncePerCustomer ?? false,
          },
        );

        await this.redisService.resetByPattern('shopify-discount-*');
        return response.data.discountCodeFreeShippingUpdate.codeDiscountNode;
      }
    } catch (error) {
      this.logError('Error updating free shipping discount', error);
      throw new HttpException(
        error?.message || 'Unable to update free shipping discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async deleteDiscount(id: string) {
    const codeMutation = `
      mutation discountCodeDelete($id: ID!) {
        discountCodeDelete(id: $id) {
          deletedCodeDiscountId
          userErrors { field message }
        }
      }
    `;
    const automaticMutation = `
      mutation discountAutomaticDelete($id: ID!) {
        discountAutomaticDelete(id: $id) {
          deletedAutomaticDiscountId
          userErrors { field message }
        }
      }
    `;

    try {
      // id is either a full Shopify GID or a numeric/shopifyId from DB
      let shopifyGid: string;

      if (id.startsWith('gid://')) {
        shopifyGid = id;
      } else {
        const numericId = parseInt(id, 10);
        const dbRecord = !isNaN(numericId)
          ? await this.shopifyDiscountModel.findOne({ _id: numericId })
          : await this.shopifyDiscountModel.findOne({ shopifyId: id });
        if (!dbRecord) {
          throw new Error(`Discount not found: ${id}`);
        }
        shopifyGid = dbRecord.shopifyId;
      }

      const isAutomatic = shopifyGid.includes('DiscountAutomaticNode');
      const mutation = isAutomatic ? automaticMutation : codeMutation;
      const errPath = isAutomatic
        ? 'data.discountAutomaticDelete.userErrors'
        : 'data.discountCodeDelete.userErrors';

      const response = await this.executeGraphQLRequest(async () => {
        const client = await this.getGraphQLClient();
        return await client.request(mutation, {
          variables: { id: shopifyGid },
        });
      });

      this.handleGraphQLErrors(response, errPath);

      await this.shopifyDiscountModel.findOneAndDelete({
        shopifyId: shopifyGid,
      });
      await this.redisService.resetByPattern('shopify-discount-*');

      return { deleted: true, id: shopifyGid };
    } catch (error) {
      this.logError('Error deleting discount', error);
      throw new HttpException(
        error?.message || 'Unable to delete discount in Shopify.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
