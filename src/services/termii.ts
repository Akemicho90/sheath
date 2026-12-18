import crypto from 'node:crypto';
import { config } from '../config';
import { getSupabaseAdmin } from '../lib/supabase';

export function normalizeNigerianPhone(phone: string): string {
  const cleaned = phone.replace(/[\s\-()]/g, '');
  if (cleaned.startsWith('+234')) {
    return cleaned.slice(1);
  }
  if (cleaned.startsWith('234') && cleaned.length >= 13) {
    return cleaned;
  }
  if (cleaned.startsWith('0') && cleaned.length === 11) {
    return `234${cleaned.slice(1)}`;
  }
  return cleaned.replace(/^\+/, '');
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '••••';
  return `${digits.slice(0, 4)}••••${digits.slice(-3)}`;
}

export interface SmsDispatchResult {
  id: string;
  provider: 'termii' | 'sandbox';
  status: string;
  providerMessageId: string | null;
  recipientPhone: string;
  message: string;
}

export async function sendSms(params: {
  orderId?: string | null;
  recipientPhone: string;
  recipientType: 'customer' | 'rider' | 'admin';
  message: string;
}): Promise<SmsDispatchResult> {
  const normalizedPhone = normalizeNigerianPhone(params.recipientPhone);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  let provider: 'termii' | 'sandbox' = 'sandbox';
  let status = 'sandbox_logged';
  let providerMessageId: string | null = `SBX-SMS-${id.slice(0, 8)}`;

  if (config.termii.apiKey) {
    provider = 'termii';
    try {
      const response = await fetch('https://api.ng.termii.com/api/sms/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: normalizedPhone,
          from: config.termii.senderId,
          sms: params.message,
          type: 'plain',
          channel: config.termii.channel,
          api_key: config.termii.apiKey,
        }),
      });
      const data = (await response.json()) as {
        message_id?: string;
        message?: string;
        code?: string;
      };
      if (response.ok && data.message_id) {
        status = 'sent';
        providerMessageId = data.message_id;
      } else {
        status = `error: ${data.message ?? response.statusText}`;
        providerMessageId = null;
      }
    } catch (err) {
      status = `error: ${err instanceof Error ? err.message : 'network failure'}`;
      providerMessageId = null;
    }
  }

  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from('sms_logs').insert({
    id,
    order_id: params.orderId ?? null,
    recipient_phone: normalizedPhone,
    recipient_type: params.recipientType,
    message: params.message,
    provider,
    status,
    provider_message_id: providerMessageId,
    created_at: createdAt,
  });

  if (error) {
    throw new Error(`Failed to persist SMS log: ${error.message}`);
  }

  return {
    id,
    provider,
    status,
    providerMessageId,
    recipientPhone: normalizedPhone,
    message: params.message,
  };
}

export async function sendCustomerTrackingSms(params: {
  orderId: string;
  orderCode: string;
  customerPhone: string;
  trackingToken: string;
  landmarkName: string;
}) {
  const trackingUrl = `${config.basePublicUrl}/t/${params.trackingToken}`;
  // Strictly discreet copy: no product descriptions or explicit terms
  const message = `Sheath Order ${params.orderCode} confirmed for ${params.landmarkName}. Plain opaque parcel queued. Track live: ${trackingUrl}`;
  return sendSms({
    orderId: params.orderId,
    recipientPhone: params.customerPhone,
    recipientType: 'customer',
    message,
  });
}

export async function sendRiderDispatchSms(params: {
  orderId: string;
  orderCode: string;
  riderPhone: string;
  riderName: string;
  customerPhone: string;
  landmarkName: string;
  landmarkNotes: string;
  deliveryFeeNgn: number;
  nightSurchargeNgn: number;
}) {
  const totalFee = params.deliveryFeeNgn + params.nightSurchargeNgn;
  const notePart = params.landmarkNotes ? ` (${params.landmarkNotes})` : '';
  const message = `SHEATH DISPATCH ${params.orderCode}: Drop at ${params.landmarkName}${notePart}. Contact: ${params.customerPhone}. Fee: NGN ${totalFee}. PLAIN OPAQUE MAILER ONLY - do not open or label contents.`;
  return sendSms({
    orderId: params.orderId,
    recipientPhone: params.riderPhone,
    recipientType: 'rider',
    message,
  });
}
