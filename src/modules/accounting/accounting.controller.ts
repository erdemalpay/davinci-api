import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { UpdateQuery } from 'mongoose';
import { Public } from '../auth/public.decorator';
import { ReqUser } from '../user/user.decorator';
import { User } from '../user/user.schema';
import {
  AddMultipleProductAndMenuItemDto,
  ConsumptStockDto,
  CreateBrandDto,
  CreateCountDto,
  CreateCountListDto,
  CreateExpenseDto,
  CreateExpenseTypeDto,
  CreateMultipleExpenseDto,
  CreatePaymentDto,
  CreatePaymentMethodDto,
  CreateProductCategoryDto,
  CreateProductDto,
  CreateProductStockHistoryDto,
  CreateServiceDto,
  CreateStockDto,
  CreateVendorDto,
  JoinProductDto,
  StockHistoryStatusEnum,
  UpdateMultipleProduct,
} from './accounting.dto';
import { AccountingService } from './accounting.service';
import { Brand } from './brand.schema';
import { Count } from './count.schema';
import { CountList } from './countList.schema';
import { Expense } from './expense.schema';
import { ExpenseType } from './expenseType.schema';
import { Payment } from './payment.schema';
import { PaymentMethod } from './paymentMethod.schema';
import { Product } from './product.schema';
import {
  assertCanSeeProductCosts,
  hideProductCosts,
  onlyCashFor,
} from './productCostVisibility';
import { ProductCategory } from './productCategory.schema';
import { Service } from './service.schema';
import { Stock } from './stock.schema';
import { Vendor } from './vendor.schema';

@Controller('/accounting')
export class AccountingController {
  constructor(private readonly accountingService: AccountingService) {}
  // Products
  @Get('/products')
  async getProducts(@ReqUser() user: User) {
    return hideProductCosts(
      await this.accountingService.findActiveProducts(),
      user,
    );
  }

  @Get('/all-products')
  async getAllProducts(@ReqUser() user: User) {
    return hideProductCosts(
      await this.accountingService.findAllProducts(user),
      user,
    );
  }

  @Post('/products')
  createCategory(
    @ReqUser() user: User,
    @Body() createProductDto: CreateProductDto,
  ) {
    return this.accountingService.createProduct(user, createProductDto);
  }
  @Post('/products/join')
  joinProduct(@ReqUser() user: User, @Body() joinProductDto: JoinProductDto) {
    return this.accountingService.joinProducts(user, joinProductDto);
  }

  @Post('/products/bulk')
  createBulkProductAndItem(
    @Body()
    addMultipleProductAndMenuItemDto: AddMultipleProductAndMenuItemDto[],
  ) {
    return this.accountingService.addMultipleProductAndMenuItem(
      addMultipleProductAndMenuItemDto,
    );
  }

  @Post('/products/bulk/validate')
  validateBulkProductAndItem(
    @Body()
    addMultipleProductAndMenuItemDto: AddMultipleProductAndMenuItemDto[],
  ) {
    return this.accountingService.validateBulkProductAndMenuItem(
      addMultipleProductAndMenuItemDto,
    );
  }

  @Post('/products/remove-unwanted-base-location')
  removeUnwantedBaseLocation() {
    return this.accountingService.removeUnwantedBaseLocations();
  }

  @Patch('/base-quantities')
  updateMultipleBaseQuantities(
    @Body() updates: { _id: string; baseQuantities: any[] }[],
  ) {
    return this.accountingService.updateMultipleBaseQuantities(updates);
  }
  @Post('/products/update-multiple')
  updateMultipleProduct(
    @Body()
    updateMultipleProductDto: UpdateMultipleProduct[],
  ) {
    return this.accountingService.updateMultipleProduct(
      updateMultipleProductDto,
    );
  }

  @Patch('/products/:id')
  updateCategory(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<Product>,
  ) {
    return this.accountingService.updateProduct(user, id, updates);
  }

  @Delete('/products/:id')
  deleteCategory(@ReqUser() user: User, @Param('id') id: string) {
    return this.accountingService.removeProduct(user, id);
  }
  // Product Categories

  @Get('/product-categories')
  getProductCategories() {
    return this.accountingService.findAllProductCategory();
  }

  @Post('/product-categories')
  createProductCategory(
    @ReqUser() user: User,
    @Body() createProductCategoryDto: CreateProductCategoryDto,
  ) {
    return this.accountingService.createProductCategory(
      user,
      createProductCategoryDto,
    );
  }

  @Patch('/product-categories/:id')
  updateProductCategory(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<ProductCategory>,
  ) {
    return this.accountingService.updateProductCategory(user, id, updates);
  }

  @Delete('/product-categories/:id')
  deleteProductCategory(@ReqUser() user: User, @Param('id') id: string) {
    return this.accountingService.removeProductCategory(user, id);
  }

  // Services
  @Get('/services')
  async getServices(@ReqUser() user: User) {
    return hideProductCosts(
      await this.accountingService.findAllServices(user),
      user,
    );
  }

  @Post('/services')
  createService(
    @ReqUser() user: User,
    @Body() createServiceDto: CreateServiceDto,
  ) {
    return this.accountingService.createService(user, createServiceDto);
  }

  @Patch('/services/:id')
  updateService(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<Service>,
  ) {
    return this.accountingService.updateService(user, id, updates);
  }

  @Delete('/services/:id')
  deleteService(@ReqUser() user: User, @Param('id') id: string) {
    return this.accountingService.removeService(user, id);
  }

  // Expense Types
  @Get('/expense-types')
  getExpenseTypes() {
    return this.accountingService.findAllExpenseTypes();
  }

  @Post('/expense-types')
  createExpenseType(
    @ReqUser() user: User,
    @Body() createExpenseTypeDto: CreateExpenseTypeDto,
  ) {
    return this.accountingService.createExpenseType(user, createExpenseTypeDto);
  }

  @Patch('/expense-types/:id')
  updateExpenseType(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<ExpenseType>,
  ) {
    return this.accountingService.updateExpenseType(user, id, updates);
  }

  @Delete('/expense-types/:id')
  deleteExpenseType(@ReqUser() user: User, @Param('id') id: string) {
    return this.accountingService.removeExpenseType(user, id);
  }

  // Brands
  @Get('/brands')
  getBrands() {
    return this.accountingService.findAllBrands();
  }

  @Post('/brands')
  createBrand(@ReqUser() user: User, @Body() createBrandDto: CreateBrandDto) {
    return this.accountingService.createBrand(user, createBrandDto);
  }
  @Post('/brands/multiple')
  createMultipleBrand(
    @ReqUser() user: User,
    @Body() createBrandDtos: CreateBrandDto[],
  ) {
    return this.accountingService.createMultipleBrand(user, createBrandDtos);
  }

  @Patch('/brands/:id')
  updateBrand(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<Brand>,
  ) {
    return this.accountingService.updateBrand(user, id, updates);
  }

  @Delete('/brands/:id')
  deleteBrand(@ReqUser() user: User, @Param('id') id: string) {
    return this.accountingService.removeBrand(user, id);
  }

  // Vendors
  @Get('/vendors')
  getVendors() {
    return this.accountingService.findAllVendors();
  }

  @Post('/vendors')
  createVendor(
    @ReqUser() user: User,
    @Body() createVendorDto: CreateVendorDto,
  ) {
    return this.accountingService.createVendor(user, createVendorDto);
  }

  @Patch('/vendors/:id')
  updateVendor(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<Vendor>,
  ) {
    return this.accountingService.updateVendor(user, id, updates);
  }

  @Delete('/vendors/:id')
  deleteVendor(@ReqUser() user: User, @Param('id') id: string) {
    return this.accountingService.removeVendor(user, id);
  }

  // payment methods
  @Get('/payment-methods')
  getPaymentMethods() {
    return this.accountingService.findAllPaymentMethods();
  }

  @Get('/payment-methods/fixPaymentMethods')
  getFixPaymentMethods() {
    return this.accountingService.createFixedPaymentMethods();
  }

  @Post('/payment-methods')
  createPaymentMethod(
    @ReqUser() user: User,
    @Body() createPaymentMethodDto: CreatePaymentMethodDto,
  ) {
    return this.accountingService.createPaymentMethod(
      user,
      createPaymentMethodDto,
    );
  }

  @Patch('/payment-methods/:id')
  updatePaymentMethod(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<PaymentMethod>,
  ) {
    return this.accountingService.updatePaymentMethod(user, id, updates);
  }

  @Delete('/payment-methods/:id')
  deletePaymentMethod(@ReqUser() user: User, @Param('id') id: string) {
    return this.accountingService.removePaymentMethod(user, id);
  }
  // payments
  @Get('/payments')
  async getPayments(@ReqUser() user: User) {
    return onlyCashFor(await this.accountingService.findAllPayments(), user);
  }

  @Get('/payments/query')
  async findQueryPayments(
    @ReqUser() user: User,
    @Query('after') after?: string,
    @Query('before') before?: string,
    @Query('date') date?: string,
  ) {
    return onlyCashFor(
      await this.accountingService.findQueryPayments({
        after,
        before,
        date,
      }),
      user,
    );
  }

  @Post('/payments')
  createPayment(
    @ReqUser() user: User,
    @Body() createPaymentDto: CreatePaymentDto,
  ) {
    return this.accountingService.createPayment(user, createPaymentDto);
  }

  @Patch('/payments/:id')
  updatePayment(
    @Param('id') id: string,
    @Body() updates: UpdateQuery<Payment>,
  ) {
    return this.accountingService.updatePayment(id, updates);
  }

  @Delete('/payments/:id')
  deletePayment(@Param('id') id: string) {
    return this.accountingService.removePayment(id);
  }
  @Post('/expenses/create-multiple')
  createMultipleExpense(
    @ReqUser() user: User,
    @Body() createExpenseDto: CreateMultipleExpenseDto[],
  ) {
    return this.accountingService.createMultipleExpense(user, createExpenseDto);
  }

  @Post('/stocks/create-all-product')
  createStockForAllLocations(@ReqUser() user: User) {
    return this.accountingService.createStockForAllLocations(user);
  }

  @Post('/base-quantity-to-min-quantity')
  updateProductBaseQuantitytoMinQuantity() {
    return this.accountingService.updateProductBaseQuantitytoMinQuantity();
  }
  @Get('/expenses')
  findAllExpenseWithPagination(
    @ReqUser() user: User,
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Query('product') product?: string,
    @Query('service') service?: string,
    @Query('type') type?: string,
    @Query('expenseType') expenseType?: string,
    @Query('paymentMethod') paymentMethod?: string,
    @Query('location') location?: string,
    @Query('brand') brand?: string,
    @Query('vendor') vendor?: string,
    @Query('before') before?: string,
    @Query('after') after?: string,
    @Query('sort') sort?: string,
    @Query('asc') asc?: number,
    @Query('date') date?: string,
    @Query('search') search?: string,
    @Query('includeAllRecords') includeAllRecords?: string,
  ) {
    return this.accountingService.findAllExpenseWithPagination(
      page,
      limit,
      {
        product,
        service,
        type,
        expenseType,
        paymentMethod,
        location,
        brand,
        vendor,
        before,
        after,
        sort,
        asc,
        date,
        search,
        includeAllRecords,
      },
      user,
    );
  }
  @Get('/expenses-without-pagination')
  findAllExpenseWithoutPagination(
    @ReqUser() user: User,
    @Query('product') product?: string,
    @Query('service') service?: string,
    @Query('type') type?: string,
    @Query('expenseType') expenseType?: string,
    @Query('paymentMethod') paymentMethod?: string,
    @Query('location') location?: string,
    @Query('brand') brand?: string,
    @Query('vendor') vendor?: string,
    @Query('before') before?: string,
    @Query('after') after?: string,
    @Query('sort') sort?: string,
    @Query('asc') asc?: number,
    @Query('date') date?: string,
  ) {
    return this.accountingService.findAllExpenseWithoutPaginationForCheckoutControl(
      {
        product,
        service,
        type,
        expenseType,
        paymentMethod,
        location,
        brand,
        vendor,
        before,
        after,
        sort,
        asc,
        date,
      },
      user,
    );
  }

  @Post('/expenses')
  createExpense(
    @ReqUser() user: User,
    @Body() createExpenseDto: CreateExpenseDto,
  ) {
    return this.accountingService.createExpense(
      user,
      createExpenseDto,
      StockHistoryStatusEnum.EXPENSEENTRY,
    );
  }
  @Patch('/expenses/simple/:id')
  simpleUpdateExpense(
    @ReqUser() user: User,
    @Param('id') id: number,
    @Body() updates: UpdateQuery<Expense>,
  ) {
    return this.accountingService.simpleUpdateExpense(user, id, updates);
  }

  @Patch('/expenses/:id')
  updateExpense(
    @ReqUser() user: User,
    @Param('id') id: number,
    @Body() updates: UpdateQuery<Expense>,
  ) {
    return this.accountingService.updateExpense(user, id, updates);
  }

  @Delete('/expenses/:id')
  deleteExpense(@ReqUser() user: User, @Param('id') id: number) {
    return this.accountingService.removeExpense(
      user,
      id,
      StockHistoryStatusEnum.EXPENSEDELETE,
    );
  }

  @Get('/product_expense')
  async findProductExpenses(
    @ReqUser() user: User,
    @Query('product') product: string,
  ) {
    return onlyCashFor(
      await this.accountingService.findProductExpenses(product),
      user,
    );
  }

  @Get('/game-batches')
  getGameBatches(@ReqUser() user: User, @Query('location') location?: string) {
    assertCanSeeProductCosts(user);
    return this.accountingService.getGameBatchesWithFIFO(location);
  }

  // Stocks
  @Get('/stocks')
  getStock() {
    return this.accountingService.findAllStocks();
  }
  @Get('/stocks/summary/query')
  findQueryStocksTotalValue(
    @ReqUser() user: User,
    @Query('after') after?: string,
    @Query('before') before?: string,
    @Query('location') location?: string,
  ) {
    assertCanSeeProductCosts(user);
    return this.accountingService.findQueryStocksTotalValue({
      after,
      before,
      location,
    });
  }
  @Get('/stocks/query')
  findQueryStocks(
    @ReqUser() user: User,
    @Query('after') after?: string,
    @Query('location') location?: string,
  ) {
    return this.accountingService.findQueryStocks(user, {
      after: after,
      location: location,
    });
  }

  @Post('/stocks')
  createStock(@ReqUser() user: User, @Body() createStockDto: CreateStockDto) {
    return this.accountingService.createStock(user, createStockDto);
  }

  @Post('/stock_transfer')
  stockTransfer(
    @ReqUser() user: User,
    @Body()
    payload: {
      currentStockLocation: number;
      transferredStockLocation: number;
      product: string;
      quantity: number;
    },
  ) {
    return this.accountingService.stockTransfer(
      user,
      payload.currentStockLocation,
      payload.transferredStockLocation,
      payload.product,
      Number(payload.quantity),
    );
  }

  @Delete('/stocks/:id')
  deleteStock(@ReqUser() user: User, @Param('id') id: string) {
    return this.accountingService.removeStock(
      user,
      id,
      StockHistoryStatusEnum.STOCKDELETE,
    );
  }

  @Patch('/stocks/:id')
  updateStock(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<Stock>,
  ) {
    return this.accountingService.updateStock(user, id, updates);
  }

  @Get('/fix-stocks')
  fixStocks() {
    return this.accountingService.fixStockIds();
  }

  @Post('/stocks/consumpt')
  consumptStock(
    @ReqUser() user: User,
    @Body() consumptStockDto: ConsumptStockDto,
  ) {
    return consumptStockDto.inventory
      ? this.accountingService.consumptStockWithInventory(
          user,
          consumptStockDto,
        )
      : this.accountingService.consumptStock(user, consumptStockDto);
  }

  @Post('/stocks/notify-back-in-stock')
  notifyBackInStockSubscribers(@Body() payload: { menuItemId: number }) {
    return this.accountingService.notifyBackInStockSubscribers(
      payload.menuItemId,
    );
  }

  @Post('/stocks/notify-back-in-stock-bulk')
  notifyBackInStockSubscribersBulk(@Body() payload: { menuItemIds: number[] }) {
    return this.accountingService.notifyBackInStockSubscribersBulk(
      payload.menuItemIds,
    );
  }

  // Product Stock History
  @Get('/product-stock-histories')
  getProductStockHistories(
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Query('product') product?: string[],
    @Query('expenseType') expenseType?: string,
    @Query('category') category?: string[],
    @Query('location') location?: string,
    @Query('status') status?: string,
    @Query('date') date?: string,
    @Query('before') before?: string,
    @Query('after') after?: string,
    @Query('sort') sort?: string,
    @Query('asc') asc?: number,
    @Query('vendor') vendor?: string,
    @Query('brand') brand?: string,
    @Query('search') search?: string,
  ) {
    return this.accountingService.findAllProductStockHistories(page, limit, {
      product,
      expenseType,
      category,
      location,
      status,
      date,
      before,
      after,
      sort,
      asc,
      vendor,
      brand,
      search,
    });
  }

  @Get('/product-stock-histories/aggregated')
  getAggregatedProductStockHistory(
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Query('product') product?: string[],
    @Query('expenseType') expenseType?: string,
    @Query('category') category?: string[],
    @Query('location') location?: string,
    @Query('status') status?: string,
    @Query('date') date?: string,
    @Query('before') before?: string,
    @Query('after') after?: string,
    @Query('sort') sort?: string,
    @Query('asc') asc?: number,
    @Query('vendor') vendor?: string,
    @Query('brand') brand?: string,
    @Query('search') search?: string,
  ) {
    return this.accountingService.findAggregatedProductStockHistory(
      page,
      limit,
      {
        product,
        expenseType,
        category,
        location,
        status,
        date,
        before,
        after,
        sort,
        asc,
        vendor,
        brand,
        search,
      },
    );
  }

  @Post('/product-stock-histories')
  createProductStockHistory(
    @ReqUser() user: User,
    @Body() createProductStockHistoryDto: CreateProductStockHistoryDto,
  ) {
    return this.accountingService.createProductStockHistory(
      user,
      createProductStockHistoryDto,
    );
  }

  @Patch('/product-stock-histories/:id')
  updateProductStockHistory(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<Product>,
  ) {
    return this.accountingService.updateProductStockHistory(user, id, updates);
  }

  // count list
  @Get('/count-list')
  getCountList(@ReqUser() user: User) {
    return this.accountingService.findAllCountLists(user);
  }

  @Post('/count-list')
  createCountList(@Body() createCountListDto: CreateCountListDto) {
    return this.accountingService.createCountList(createCountListDto);
  }

  @Patch('/count-list/:id')
  updateCountList(
    @Param('id') id: string,
    @Body() updates: UpdateQuery<CountList>,
  ) {
    return this.accountingService.updateCountList(id, updates);
  }

  @Delete('/count-list/:id')
  deleteCountList(@Param('id') id: string) {
    return this.accountingService.removeCountList(id);
  }

  // count
  @Get('/counts')
  getCounts(@ReqUser() user: User) {
    return this.accountingService.findAllCounts(user);
  }

  @Get('/counts/active')
  getActiveCount(
    @Query('location') location: string,
    @Query('countList') countList: string,
  ) {
    return this.accountingService.findActiveCount(Number(location), countList);
  }

  @Get('/counts/query')
  findQueryCounts(
    @ReqUser() user: User,
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Query('createdBy') createdBy?: string,
    @Query('countList') countList?: string,
    @Query('location') location?: number | string,
    @Query('date') date?: string,
    @Query('after') after?: string,
    @Query('before') before?: string,
    @Query('sort') sort?: string,
    @Query('search') search?: string,
    @Query('asc') asc?: number | '1' | '0' | '-1',
  ) {
    return this.accountingService.findQueryCounts(user, {
      page,
      limit,
      createdBy,
      countList,
      location,
      date,
      after,
      before,
      sort,
      search,
      asc: typeof asc === 'string' ? Number(asc) : asc,
    });
  }

  @Post('/counts')
  createCount(@Body() createCountDto: CreateCountDto) {
    return this.accountingService.createCount(createCountDto);
  }
  @Patch('/stock_equalize')
  updateStockForStockCount(
    @ReqUser() user: User,
    @Body()
    payload: {
      product: string;
      location: number;
      quantity: number;
      currentCountId: number;
    },
  ) {
    return this.accountingService.updateStockForStockCount(
      user,
      payload.product,
      payload.location,
      payload.quantity,
      payload.currentCountId,
    );
  }
  @Patch('/stock_equalize_bulk')
  updateStockForStockCountBulk(
    @ReqUser() user: User,
    @Body()
    payload: {
      currentCountId: number;
    },
  ) {
    return this.accountingService.updateStockForStockCountBulk(
      user,
      payload.currentCountId,
    );
  }
  @Patch('/counts/:id/product')
  updateCountProduct(
    @Param('id') id: string,
    @Body()
    payload: {
      product: string;
      countQuantity: number;
      stockQuantity: number;
      productDeleteRequest?: string;
    },
  ) {
    return this.accountingService.updateCountProduct(id, payload);
  }

  @Patch('/counts/:id')
  updateCount(
    @ReqUser() user: User,
    @Param('id') id: string,
    @Body() updates: UpdateQuery<Count>,
  ) {
    return this.accountingService.updateCount(user, id, updates);
  }

  @Delete('/counts/:id')
  deleteCount(@Param('id') id: string) {
    return this.accountingService.removeCount(id);
  }

  @Get('/counts/:id')
  findCountById(@Param('id') id: string) {
    return this.accountingService.findCountById(id);
  }

  @Get('/match-products')
  matchProducts() {
    return this.accountingService.matchProducts();
  }

  @Public()
  @Get('/sync-product-count-lists')
  syncProductCountLists() {
    return this.accountingService.syncProductCountLists();
  }
}
