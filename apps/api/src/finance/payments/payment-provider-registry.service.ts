import { Inject, Injectable } from '@nestjs/common';
import { PaymentProviderCode, Prisma } from '@prisma/client';
import {
  FastFlowPaymentProvider,
  FastPayPaymentProvider,
  FastPixPaymentProvider,
} from './fastdepix-payment.provider';
import { MockPaymentProvider } from './mock-payment.provider';
import { MercadoPagoPaymentProvider } from './mercado-pago-payment.provider';
import { PaymentProviderCredentialsService } from './payment-provider-credentials.service';
import type {
  CreatePixInput,
  PaymentProvider,
  PaymentProviderPix,
  PaymentProviderStatus,
  PaymentProviderTransaction,
  PixProviderCredentialAccess,
} from './payment-provider';

@Injectable()
export class PaymentProviderRegistryService implements PaymentProvider {
  constructor(
    @Inject(MockPaymentProvider) private readonly mock: MockPaymentProvider,
    @Inject(FastFlowPaymentProvider) private readonly fastFlow: FastFlowPaymentProvider,
    @Inject(FastPixPaymentProvider) private readonly fastPix: FastPixPaymentProvider,
    @Inject(FastPayPaymentProvider) private readonly fastPay: FastPayPaymentProvider,
    @Inject(PaymentProviderCredentialsService)
    private readonly credentials: PaymentProviderCredentialsService,
    @Inject(MercadoPagoPaymentProvider)
    private readonly mercadoPago: MercadoPagoPaymentProvider,
  ) {}

  async createPix(input: CreatePixInput): Promise<PaymentProviderPix> {
    if (input.credentialAccess) {
      if (input.provider !== input.credentialAccess.provider) {
        throw new Error('Provider PIX diverge da identidade reservada.');
      }
      return this.byCode(input.credentialAccess.provider).createPix(input);
    }

    if (input.provider) {
      await this.credentials.ensureEligiblePixCreationProvider(input.provider);
      return this.byCode(input.provider).createPix(input);
    }

    const provider = await this.chooseProviderForPix();
    return provider.createPix(input);
  }

  getPixStatus(
    providerTransactionId: string,
    provider: PaymentProviderCode = 'MOCK',
  ): Promise<PaymentProviderStatus> {
    return this.byCode(provider).getPixStatus(providerTransactionId);
  }

  getPixTransaction(
    providerTransactionId: string,
    provider: PaymentProviderCode = 'MOCK',
  ): Promise<PaymentProviderTransaction> {
    const selected = this.byCode(provider);
    return selected.getPixTransaction
      ? selected.getPixTransaction(providerTransactionId)
      : selected.getPixStatus(providerTransactionId).then((status) => ({
          ...status,
          amount: new Prisma.Decimal(0),
          pixCopyPaste: null,
          qrCodeData: null,
          expiresAt: null,
        }));
  }

  getPixTransactionWithAccess(
    providerTransactionId: string,
    access: PixProviderCredentialAccess,
  ): Promise<PaymentProviderTransaction> {
    const selected = this.byCode(access.provider);
    if (!selected.getPixTransactionWithAccess) {
      throw new Error('Provider nao suporta consulta com identidade de credencial selada.');
    }
    return selected.getPixTransactionWithAccess(providerTransactionId, access);
  }

  expirePix(providerTransactionId: string): Promise<PaymentProviderStatus> {
    return this.mock.expirePix(providerTransactionId);
  }

  cancelPix(
    providerTransactionId: string,
    provider: PaymentProviderCode = 'MOCK',
  ): Promise<PaymentProviderStatus> {
    const selected = this.byCode(provider);
    return selected.cancelPix
      ? selected.cancelPix(providerTransactionId)
      : selected.getPixStatus(providerTransactionId);
  }

  markPixPaid(providerTransactionId: string, paidAt?: Date): Promise<PaymentProviderStatus> {
    return this.mock.markPixPaid(providerTransactionId, paidAt);
  }

  private async chooseProviderForPix() {
    const defaultProvider = await this.credentials.getDefaultProvider();

    if (defaultProvider) {
      return this.byCode(defaultProvider);
    }

    if (await this.credentials.getActiveToken('FASTFLOW')) return this.fastFlow;
    if (await this.credentials.getActiveToken('FASTPAY')) return this.fastPay;
    return this.mock;
  }

  private byCode(provider: PaymentProviderCode): PaymentProvider {
    if (provider === 'FASTFLOW') return this.fastFlow;
    if (provider === 'FASTPIX') return this.fastPix;
    if (provider === 'FASTPAY') return this.fastPay;
    if (provider === 'MERCADO_PAGO') return this.mercadoPago;
    return this.mock;
  }
}
