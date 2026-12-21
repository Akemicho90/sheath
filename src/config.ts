import dotenv from 'dotenv';

dotenv.config();

function parseNumberEnv(raw: string | undefined, fallback: number, min = 0): number {
  if (!raw || !raw.trim()) return fallback;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n >= min ? n : fallback;
}

const DEFAULT_LIVE_PUBLIC_URL = 'https://sheath.onrender.com';

function resolveBasePublicUrl(): string {
  const explicit = process.env.BASE_PUBLIC_URL?.trim();
  const renderUrl = process.env.RENDER_EXTERNAL_URL?.trim();

  if (explicit && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(explicit)) {
    return explicit.replace(/\/+$/, '');
  }
  if (renderUrl) {
    return renderUrl.replace(/\/+$/, '');
  }
  return DEFAULT_LIVE_PUBLIC_URL;
}

export const config = {
  port: parseNumberEnv(process.env.PORT, 4000, 1),
  basePublicUrl: resolveBasePublicUrl(),
  supabase: {
    url: (process.env.SUPABASE_URL ?? '').replace(/\/+$/, ''),
    anonKey: process.env.SUPABASE_ANON_KEY ?? '',
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',
    adminEmails: (process.env.SUPABASE_ADMIN_EMAILS ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  },
  maxGuestOrderNgn: parseNumberEnv(process.env.MAX_GUEST_ORDER_NGN, 50000, 1),
  nightSurchargeNgn: parseNumberEnv(process.env.NIGHT_SURCHARGE_NGN, 400, 0),
  nightSurchargeStartHour: parseNumberEnv(process.env.NIGHT_SURCHARGE_START_HOUR, 20, 0),
  nightSurchargeEndHour: parseNumberEnv(process.env.NIGHT_SURCHARGE_END_HOUR, 6, 0),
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
  email: {
    from: (process.env.EMAIL_FROM || 'Sheath <onboarding@resend.dev>').trim(),
    resendApiKey: (process.env.RESEND_API_KEY ?? '').trim(),
    smtpHost: (process.env.SMTP_HOST ?? '').trim(),
    smtpPort: parseNumberEnv(process.env.SMTP_PORT, 587, 1),
    smtpSecure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
    smtpUser: (process.env.SMTP_USER ?? '').trim(),
    smtpPass: (process.env.SMTP_PASS ?? '').trim(),
  },
};

export function isNightWindow(date = new Date()): boolean {
  const hour = date.getHours();
  if (config.nightSurchargeStartHour > config.nightSurchargeEndHour) {
    return hour >= config.nightSurchargeStartHour || hour < config.nightSurchargeEndHour;
  }
  return hour >= config.nightSurchargeStartHour && hour < config.nightSurchargeEndHour;
}
