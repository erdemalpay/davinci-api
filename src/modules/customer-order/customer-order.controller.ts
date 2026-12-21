import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/public.decorator';
import {
  CustomerOnly,
  ReqCustomer,
} from '../customer-account/customer-account.guard';
import { CustomerAccount } from '../customer-account/customer-account.schema';
import { CreateCustomerOrderDto, TableCodeDto } from './customer-order.dto';
import { CustomerOrderService } from './customer-order.service';

// Mobil uygulamadan müşterinin masasına verdiği siparişler.
@ApiTags('Customer Order')
@Controller('/customer-order')
export class CustomerOrderController {
  constructor(private readonly orderService: CustomerOrderService) {}

  @Public()
  @Get('/status')
  async getStatus() {
    return { isOpen: await this.orderService.isOpen() };
  }

  @CustomerOnly()
  @Post('/table')
  @HttpCode(200)
  getTable(
    @ReqCustomer() customer: CustomerAccount,
    @Body() dto: TableCodeDto,
  ) {
    return this.orderService.findTable(customer, dto.code);
  }

  @CustomerOnly()
  @Get('/today')
  getToday(@ReqCustomer() customer: CustomerAccount) {
    return this.orderService.findToday(customer._id);
  }

  @CustomerOnly()
  @Post()
  create(
    @ReqCustomer() customer: CustomerAccount,
    @Body() dto: CreateCustomerOrderDto,
  ) {
    return this.orderService.create(customer, dto);
  }
}
