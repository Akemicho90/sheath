import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: Number(process.env.PORT ?? 4000),
  basePublicUrl: (process.env.BASE_PUBLIC_URL ?? 'http://localhost:4000').replace(/\/+$/, ''),
  supabase: {
    url: (process.env.SUPABASE_URL ?? '').replace(/\/+$/, ''),
    anonKey: process.env.SUPABASE_ANON_KEY ?? '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',
    adminEmails: (process.env.SUPABASE_ADMIN_EMAILS ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  },
  maxGuestOrderNgn: Number(process.env.MAX_GUEST_ORDER_NGN ?? 50000),
  nightSurchargeNgn: Number(process.env.NIGHT_SURCHARGE_NGN ?? 400),
  nightSurchargeStartHour: Number(process.env.NIGHT_SURCHARGE_START_HOUR ?? 20),
  nightSurchargeEndHour: Number(process.env.NIGHT_SURCHARGE_END_HOUR ?? 6),
  paystack: {
    secretKey: process.env.PAYSTACK_SECRET_KEY ?? '',
    publicKey: process.env.PAYSTACK_PUBLIC_KEY ?? '',
    webhookSecret:
      process.env.PAYSTACK_WEBHOOK_SECRET || process.env.PAYSTACK_SECRET_KEY || '',
    channels: (process.env.PAYSTACK_CHANNELS ?? 'card,bank_transfer,ussd,bank')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean),
  },
  settlement: {
    bankName:
      process.env.PAYSTACK_SETTLEMENT_BANK_NAME ??
      process.env.SETTLEMENT_BANK_NAME ??
      'GTBank',
    bankCode:
      process.env.PAYSTACK_SETTLEMENT_BANK_CODE ??
      process.env.SETTLEMENT_BANK_CODE ??
      '058',
    accountNumber:
      process.env.PAYSTACK_SETTLEMENT_ACCOUNT_NUMBER ??
      process.env.SETTLEMENT_ACCOUNT_NUMBER ??
      '0123456789',
    accountName:
      process.env.PAYSTACK_SETTLEMENT_ACCOUNT_NAME ??
      process.env.SETTLEMENT_ACCOUNT_NAME ??
      'SHEATH WELLNESS VENTURES',
  },
  termii: {
    apiKey: process.env.TERMII_API_KEY ?? '',
    senderId: process.env.TERMII_SENDER_ID ?? 'Sheath',
    channel: process.env.TERMII_CHANNEL ?? 'dnd',
  },
};

export function isNightWindow(date = new Date()): boolean {
  const hour = date.getHours();
  if (config.nightSurchargeStartHour > config.nightSurchargeEndHour) {
    return hour >= config.nightSurchargeStartHour || hour < config.nightSurchargeEndHour;
  }
  return hour >= config.nightSurchargeStartHour && hour < config.nightSurchargeEndHour;
}
