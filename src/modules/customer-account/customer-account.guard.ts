import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { Public } from '../auth/public.decorator';
import { CustomerAccount } from './customer-account.schema';
import { CustomerAccountService } from './customer-account.service';

interface CustomerRequest extends Request {
  customer: CustomerAccount;
  customerToken: string;
}

@Injectable()
export class CustomerGuard implements CanActivate {
  constructor(private readonly accountService: CustomerAccountService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<CustomerRequest>();
    const token = /^Bearer (\S+)$/.exec(req.header('authorization') ?? '')?.[1];
    const customer = token && (await this.accountService.findBySession(token));
    if (!customer) {
      throw new UnauthorizedException('Oturumun kapandı. Tekrar giriş yap.');
    }
    req.customer = customer;
    req.customerToken = token;
    return true;
  }
}

// Panel kullanıcılarının JWT'si yerine müşteri oturumu ister.
export const CustomerOnly = () =>
  applyDecorators(Public(), UseGuards(CustomerGuard));

export const ReqCustomer = createParamDecorator(
  (_data: unknown, context: ExecutionContext): CustomerAccount =>
    context.switchToHttp().getRequest<CustomerRequest>().customer,
);

export const ReqCustomerToken = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string =>
    context.switchToHttp().getRequest<CustomerRequest>().customerToken,
);
