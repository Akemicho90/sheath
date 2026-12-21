import crypto from 'node:crypto';
import { config } from '../config';

export interface PaystackInitInput {
  orderId: string;
  orderCode: string;
  amountNgn: number;
  customerPhone: string;
  customerEmail?: string;
  reference: string;
  callbackUrl: string;
}

export interface PaystackInitResult {
  mode: 'live' | 'sandbox';
  reference: string;
  authorizationUrl: string;
  accessCode: string;
  amountKobo: number;
  currency: 'NGN';
  channels: string[];
  settlementAccountLock: {
    bankName: string;
    bankCode: string;
    accountNumber: string;
    accountName: string;
  };
}

export interface PaystackVerifyResult {
  verified: boolean;
  mode: 'live' | 'sandbox';
  reference: string;
  amountNgn: number;
  gatewayStatus: string;
}

export interface PaystackRefundResult {
  success: boolean;
  mode: 'live' | 'sandbox';
  reference: string;
  message: string;
}

export function isPaystackLiveConfigured(): boolean {
  return Boolean(config.paystack.secretKey);
}

export function getSettlementLock() {
  return {
    bankName: config.settlement.bankName,
    bankCode: config.settlement.bankCode,
    accountNumber: config.settlement.accountNumber,
    accountName: config.settlement.accountName,
  };
}

function phoneToGuestEmail(customerPhone: string): string {
  const digits = customerPhone.replace(/\D/g, '') || 'guest';
  const domain = (process.env.PAYSTACK_RECEIPT_EMAIL_DOMAIN || 'sheathwellness.com').trim();
  return `guest.${digits}@${domain}`;
}

export async function initializePaystackPayment(
  input: PaystackInitInput
): Promise<PaystackInitResult> {
  const settlementAccountLock = getSettlementLock();
  const amountKobo = Math.round(input.amountNgn * 100);
  const channels = config.paystack.channels.length
    ? config.paystack.channels
    : ['card', 'bank_transfer', 'ussd', 'bank'];

  if (!isPaystackLiveConfigured()) {
    return {
      mode: 'sandbox',
      reference: input.reference,
      authorizationUrl: `${config.basePublicUrl}/api/checkout/sandbox-pay?reference=${encodeURIComponent(input.reference)}`,
      accessCode: `AC_SANDBOX_${input.reference}`,
      amountKobo,
      currency: 'NGN',
      channels,
      settlementAccountLock,
    };
  }

  const response = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.paystack.secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: input.customerEmail?.trim() || phoneToGuestEmail(input.customerPhone),
      amount: amountKobo,
      currency: 'NGN',
      reference: input.reference,
      callback_url: input.callbackUrl,
      channels,
      metadata: {
        orderId: input.orderId,
        orderCode: input.orderCode,
        settlementLock: settlementAccountLock,
      },
    }),
  });

  const payload = (await response.json()) as {
    status?: boolean;
    message?: string;
    data?: {
      authorization_url?: string;
      access_code?: string;
      reference?: string;
    };
  };

  if (!response.ok || !payload.status || !payload.data?.authorization_url) {
    throw new Error(payload.message || 'Paystack transaction initialization failed');
  }

  return {
    mode: 'live',
    reference: payload.data.reference || input.reference,
    authorizationUrl: payload.data.authorization_url,
    accessCode: payload.data.access_code || '',
    amountKobo,
    currency: 'NGN',
    channels,
    settlementAccountLock,
  };
}

export async function verifyPaystackPayment(
  reference: string,
  expectedAmountNgn: number
): Promise<PaystackVerifyResult> {
  if (!isPaystackLiveConfigured()) {
    return {
      verified: true,
      mode: 'sandbox',
      reference,
      amountNgn: expectedAmountNgn,
      gatewayStatus: 'success',
    };
  }

  const response = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.paystack.secretKey}`,
        'Content-Type': 'application/json',
      },
    }
  );

  const payload = (await response.json()) as {
    status?: boolean;
    message?: string;
    data?: {
      status?: string;
      amount?: number;
      currency?: string;
    };
  };

  if (!response.ok || !payload.status || !payload.data) {
    throw new Error(payload.message || 'Paystack verification failed');
  }

  const paidNgn =
    typeof payload.data.amount === 'number'
      ? Math.round(payload.data.amount / 100)
      : expectedAmountNgn;

  const verified =
    payload.data.status === 'success' &&
    (!payload.data.currency || payload.data.currency === 'NGN') &&
    paidNgn >= expectedAmountNgn;

  return {
    verified,
    mode: 'live',
    reference,
    amountNgn: paidNgn,
    gatewayStatus: payload.data.status ?? (verified ? 'success' : 'failed'),
  };
}

export async function refundPaystackPayment(
  paymentReference: string,
  amountNgn: number,
  reason: string
): Promise<PaystackRefundResult> {
  if (!isPaystackLiveConfigured()) {
    return {
      success: true,
      mode: 'sandbox',
      reference: `PST_RFND_${Date.now()}`,
      message: `Paystack sandbox reversal queued for ${paymentReference} (₦${amountNgn.toLocaleString()})`,
    };
  }

  const response = await fetch('https://api.paystack.co/refund', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.paystack.secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      transaction: paymentReference,
      amount: Math.round(amountNgn * 100),
      currency: 'NGN',
      merchant_note: reason,
    }),
  });

  const payload = (await response.json()) as {
    status?: boolean;
    message?: string;
    data?: {
      id?: number | string;
      reference?: string;
    };
  };

  if (!response.ok || !payload.status) {
    throw new Error(payload.message || 'Paystack refund request failed');
  }

  return {
    success: true,
    mode: 'live',
    reference: String(payload.data?.reference ?? payload.data?.id ?? `PST_RFND_${Date.now()}`),
    message: payload.message || 'Paystack refund initiated',
  };
}

export function verifyPaystackWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined
): boolean {
  const secret = config.paystack.webhookSecret;
  if (!secret || !signatureHeader) {
    return false;
  }
  const expected = crypto
    .createHmac('sha512', secret)
    .update(rawBody)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const receivedBuf = Buffer.from(signatureHeader, 'utf8');
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}
