import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { clientIp } from 'src/lib/clientIp';
import { Public } from '../auth/public.decorator';
import {
  CompleteLoginDto,
  RequestLoginCodeDto,
  UpdateCustomerAccountDto,
  VerifyLoginCodeDto,
} from './customer-account.dto';
import {
  CustomerOnly,
  ReqCustomer,
  ReqCustomerToken,
} from './customer-account.guard';
import { CustomerAccount } from './customer-account.schema';
import { CustomerAccountService } from './customer-account.service';

// Mobil uygulamanın müşteri girişi.
@ApiTags('Customer Account')
@Controller('/customer-account')
export class CustomerAccountController {
  constructor(private readonly accountService: CustomerAccountService) {}

  @Public()
  @Post('/login/code')
  @HttpCode(200)
  requestCode(@Body() dto: RequestLoginCodeDto, @Req() req: Request) {
    return this.accountService.requestCode(dto.phone, clientIp(req));
  }

  @Public()
  @Post('/login/verify')
  @HttpCode(200)
  verifyCode(@Body() dto: VerifyLoginCodeDto) {
    return this.accountService.verifyCode(dto.phone, dto.code);
  }

  @Public()
  @Post('/login/complete')
  @HttpCode(200)
  completeLogin(@Body() dto: CompleteLoginDto) {
    return this.accountService.completeLogin(dto);
  }

  @CustomerOnly()
  @Get('/me')
  getMe(@ReqCustomer() customer: CustomerAccount) {
    return this.accountService.view(customer);
  }

  @CustomerOnly()
  @Patch('/me')
  updateMe(
    @ReqCustomer() customer: CustomerAccount,
    @Body() dto: UpdateCustomerAccountDto,
  ) {
    return this.accountService.update(customer._id, dto);
  }

  @CustomerOnly()
  @Delete('/me')
  @HttpCode(204)
  deleteMe(@ReqCustomer() customer: CustomerAccount) {
    return this.accountService.delete(customer._id);
  }

  @CustomerOnly()
  @Post('/logout')
  @HttpCode(204)
  logOut(@ReqCustomerToken() token: string) {
    return this.accountService.logOut(token);
  }

  @CustomerOnly()
  @Post('/logout-everywhere')
  @HttpCode(204)
  logOutEverywhere(@ReqCustomer() customer: CustomerAccount) {
    return this.accountService.logOutEverywhere(customer._id);
  }
}
