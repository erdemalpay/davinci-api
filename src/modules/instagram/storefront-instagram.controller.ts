import {
  Controller,
  DefaultValuePipe,
  Get,
  Header,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { ShopifyAppProxy } from '../shopify/shopify-app-proxy.guard';
import { InstagramService } from './instagram.service';

// kutuoyunual.com/apps/dv/instagram-posts → our Instagram posts that name
// the product, for the row on the product page.
@Controller('storefront/instagram-posts')
export class StorefrontInstagramController {
  constructor(private readonly instagramService: InstagramService) {}

  @ShopifyAppProxy()
  @Get()
  @Header('Content-Type', 'application/json')
  @Header('Cache-Control', 'public, max-age=600')
  getProductPosts(
    @Query('title') title: string,
    @Query('limit', new DefaultValuePipe(12), ParseIntPipe) limit: number,
  ) {
    return this.instagramService.getProductPosts(title ?? '', limit);
  }
}
