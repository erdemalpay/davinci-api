import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'crypto';
import * as moment from 'moment-timezone';
import { Model } from 'mongoose';
import { cafeToday } from 'src/utils/cafeTime';
import { Order } from '../order/order.schema';
import { RedisKeys } from '../redis/redis.dto';
import { RedisService } from '../redis/redis.service';
import { normalizePhone } from '../storefront-account/storefront-account.service';
import {
  CompleteLoginDto,
  UpdateCustomerAccountDto,
} from './customer-account.dto';
import {
  CustomerAccount,
  CustomerLoginCode,
  CustomerSession,
} from './customer-account.schema';
import { LoginCodeSender } from './login-code-sender.service';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

export const RESEND_AFTER_MS = 60 * SECOND;
const CODE_TTL_MS = 5 * MINUTE;
const TICKET_TTL_MS = 15 * MINUTE;
const MAX_ATTEMPTS = 5;
// Uygulamayı açan müşterinin süresi her gün baştan başlar.
const SESSION_TTL_MS = 365 * DAY;
// Operatörler kapanan numarayı başkasına verebiliyor: hesap bu kadar süre
// kullanılmadıysa SMS kodu yetmez, adı da sorulur.
const DORMANT_AFTER_MS = 180 * DAY;

// Kafedeki herkes aynı IP'den bağlanır, IP sınırı bu yüzden geniş.
export const SEND_LIMITS = { phonePerDay: 5, ipPerHour: 40, totalPerDay: 500 };

export type LoginResult =
  | { status: 'loggedIn'; token: string; customer: CustomerView }
  | { status: 'nameRequired'; ticket: string; existingAccount: boolean };

export interface CustomerView {
  id: number;
  phone: string;
  name: string;
  surname: string;
}

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const hashCode = (phone: string, code: string) => sha256(`${phone}:${code}`);
const createToken = () => randomBytes(32).toString('base64url');
const later = (ms: number) => new Date(Date.now() + ms);
const isDuplicateKey = (error: unknown) =>
  (error as { code?: number })?.code === 11000;
const tooMany = (message: string) =>
  new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);

const comparableName = (value: string) =>
  value
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[^a-z]/g, '');

const toView = (account: CustomerAccount): CustomerView => ({
  id: account._id,
  phone: account.phone,
  name: account.name,
  surname: account.surname,
});

@Injectable()
export class CustomerAccountService {
  constructor(
    @InjectModel(CustomerAccount.name)
    private readonly accountModel: Model<CustomerAccount>,
    @InjectModel(CustomerSession.name)
    private readonly sessionModel: Model<CustomerSession>,
    @InjectModel(CustomerLoginCode.name)
    private readonly codeModel: Model<CustomerLoginCode>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<Order>,
    private readonly redisService: RedisService,
    private readonly codeSender: LoginCodeSender,
  ) {}

  async requestCode(phoneText: string, ip: string) {
    const phone = this.mobilePhone(phoneText);
    const code = this.codeSender.createCode(phone);
    const now = Date.now();
    try {
      // Son kod yeniyse kayıt eşleşmez, upsert de aynı _id'ye takılır.
      await this.codeModel.replaceOne(
        { _id: phone, sentAt: { $lte: new Date(now - RESEND_AFTER_MS) } },
        {
          _id: phone,
          codeHash: hashCode(phone, code),
          attempts: 0,
          sentAt: new Date(now),
          expiresAt: later(CODE_TTL_MS),
        },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      throw tooMany('Az önce kod gönderdik. Bir dakika sonra tekrar dene.');
    }

    if (this.codeSender.needsSms(phone)) {
      try {
        await this.countSend(phone, ip);
        await this.codeSender.send(phone, code);
      } catch (error) {
        await this.codeModel.deleteOne({ _id: phone });
        throw error;
      }
    }
    return { resendAfterSeconds: RESEND_AFTER_MS / SECOND };
  }

  async verifyCode(phoneText: string, code: string): Promise<LoginResult> {
    const phone = this.mobilePhone(phoneText);
    const login = await this.codeModel.findOneAndUpdate(
      {
        _id: phone,
        codeHash: { $exists: true },
        attempts: { $lt: MAX_ATTEMPTS },
        expiresAt: { $gt: new Date() },
      },
      { $inc: { attempts: 1 } },
    );
    if (!login) {
      throw new BadRequestException('Kodun süresi doldu. Yeni kod iste.');
    }
    const codeHash = hashCode(phone, code);
    if (login.codeHash !== codeHash) {
      throw new BadRequestException('Kod yanlış. Kontrol edip tekrar dene.');
    }

    const account = await this.accountModel.findOne({ phone });
    const isActive =
      account && Date.now() - account.lastSeenAt.getTime() < DORMANT_AFTER_MS;
    if (isActive) {
      const { deletedCount } = await this.codeModel.deleteOne({
        _id: phone,
        codeHash,
      });
      this.assertClaimed(deletedCount);
      return this.logIn(account);
    }

    const ticket = createToken();
    const { modifiedCount } = await this.codeModel.updateOne(
      { _id: phone, codeHash },
      {
        $set: {
          ticketHash: sha256(ticket),
          attempts: 0,
          expiresAt: later(TICKET_TTL_MS),
        },
        $unset: { codeHash: 1 },
      },
    );
    this.assertClaimed(modifiedCount);
    return { status: 'nameRequired', ticket, existingAccount: !!account };
  }

  async completeLogin(dto: CompleteLoginDto): Promise<LoginResult> {
    const phone = this.mobilePhone(dto.phone);
    const ticketHash = sha256(dto.ticket);
    const login = await this.codeModel.findOneAndUpdate(
      {
        _id: phone,
        ticketHash,
        attempts: { $lt: MAX_ATTEMPTS },
        expiresAt: { $gt: new Date() },
      },
      { $inc: { attempts: 1 } },
    );
    this.assertClaimed(login ? 1 : 0);

    const existing = await this.accountModel.findOne({ phone });
    const isOwner = existing && this.isSamePerson(existing, dto);
    if (existing && !isOwner && !dto.startFresh) {
      throw new ConflictException(
        'Yazdığın ad, bu numaradaki hesapla eşleşmiyor.',
      );
    }

    const { deletedCount } = await this.codeModel.deleteOne({
      _id: phone,
      ticketHash,
    });
    this.assertClaimed(deletedCount);

    if (isOwner) return this.logIn(existing);
    if (existing) await this.releasePhone(existing);
    const account = await this.accountModel.create({
      phone,
      name: dto.name,
      surname: dto.surname,
      lastSeenAt: new Date(),
    });
    return this.logIn(account);
  }

  // Geçerli oturumun müşterisini bulur; oturumu en çok günde bir kez uzatır.
  async findBySession(token: string): Promise<CustomerAccount | null> {
    const session = await this.sessionModel.findOne({
      tokenHash: sha256(token),
      expiresAt: { $gt: new Date() },
    });
    if (!session) return null;
    const account = await this.accountModel.findById(session.customer);
    if (account && Date.now() - session.renewedAt.getTime() > DAY) {
      const now = new Date();
      await Promise.all([
        this.sessionModel.updateOne(
          { _id: session._id },
          { renewedAt: now, expiresAt: later(SESSION_TTL_MS) },
        ),
        this.accountModel.updateOne({ _id: account._id }, { lastSeenAt: now }),
      ]);
    }
    return account;
  }

  view(account: CustomerAccount): CustomerView {
    return toView(account);
  }

  async update(id: number, dto: UpdateCustomerAccountDto) {
    const account = await this.accountModel.findByIdAndUpdate(
      id,
      { name: dto.name, surname: dto.surname },
      { new: true },
    );
    return toView(account);
  }

  async logOut(token: string) {
    await this.sessionModel.deleteOne({ tokenHash: sha256(token) });
  }

  async logOutEverywhere(id: number) {
    await this.sessionModel.deleteMany({ customer: id });
  }

  async delete(id: number) {
    await this.accountModel.deleteOne({ _id: id });
    await this.logOutEverywhere(id);
    // Siparişler kasa kaydı olarak kalır, kime ait oldukları silinir.
    await this.orderModel.updateMany(
      { customerAccount: id },
      { $unset: { customerAccount: 1, customerName: 1 } },
    );
  }

  // Etkinlikte bir kez yazılan oyuncu numarası gün boyu hatırlanır.
  todaysActivityPlayer(account: CustomerAccount): string | undefined {
    return account.activityPlayerDate === cafeToday()
      ? account.activityPlayer
      : undefined;
  }

  async rememberActivityPlayer(id: number, activityPlayer: string) {
    await this.accountModel.updateOne(
      { _id: id },
      { activityPlayer, activityPlayerDate: cafeToday() },
    );
  }

  private async logIn(account: CustomerAccount): Promise<LoginResult> {
    const token = createToken();
    const now = new Date();
    await this.sessionModel.create({
      customer: account._id,
      tokenHash: sha256(token),
      renewedAt: now,
      expiresAt: later(SESSION_TTL_MS),
    });
    await this.accountModel.updateOne(
      { _id: account._id },
      { lastSeenAt: now },
    );
    return { status: 'loggedIn', token, customer: toView(account) };
  }

  private async releasePhone(account: CustomerAccount) {
    await this.accountModel.updateOne(
      { _id: account._id },
      { $set: { previousPhone: account.phone }, $unset: { phone: 1 } },
    );
    await this.logOutEverywhere(account._id);
  }

  private isSamePerson(
    account: CustomerAccount,
    { name, surname }: UpdateCustomerAccountDto,
  ): boolean {
    return (
      comparableName(account.name + account.surname) ===
      comparableName(name + surname)
    );
  }

  // Aynı anda gelen ikinci istek kodu ya da bileti tekrar kullanamaz.
  private assertClaimed(count: number) {
    if (count === 0) {
      throw new BadRequestException('Girişin süresi doldu. Yeni kod iste.');
    }
  }

  private async countSend(phone: string, ip: string) {
    const now = moment.tz('Europe/Istanbul');
    const day = `${RedisKeys.CustomerLoginCodes}:${now.format('YYYY-MM-DD')}`;
    const daySeconds = DAY / SECOND;
    const overLimit = async (key: string, seconds: number, limit: number) =>
      (await this.redisService.increment(key, seconds)) > limit;

    // Sırayla sayılır: kendi sınırını aşan biri ortak sınırı tüketemez.
    if (
      (await overLimit(
        `${day}:ip:${now.format('HH')}:${ip}`,
        daySeconds,
        SEND_LIMITS.ipPerHour,
      )) ||
      (await overLimit(
        `${day}:phone:${phone}`,
        daySeconds,
        SEND_LIMITS.phonePerDay,
      )) ||
      (await overLimit(`${day}:total`, daySeconds, SEND_LIMITS.totalPerDay))
    ) {
      throw tooMany('Çok fazla kod istendi. Daha sonra tekrar dene.');
    }
  }

  private mobilePhone(value: string): string {
    const phone = normalizePhone(value);
    if (!phone || !/^\+905\d{9}$/.test(phone)) {
      throw new BadRequestException(
        '05 ile başlayan bir cep telefonu numarası yaz.',
      );
    }
    return phone;
  }
}
