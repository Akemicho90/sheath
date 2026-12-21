import crypto from 'node:crypto';
import { config } from '../config';
import { getSupabaseAdmin } from '../lib/supabase';

export function normalizeNigerianPhone(phone: string): string {
  const cleaned = phone.replace(/[\s\-()]/g, '');
  if (cleaned.startsWith('+2340') && cleaned.length >= 14) {
    return `+234${cleaned.slice(5)}`;
  }
  if (cleaned.startsWith('+234')) {
    return cleaned;
  }
  if (cleaned.startsWith('2340') && cleaned.length >= 13) {
    return `+234${cleaned.slice(4)}`;
  }
  if (cleaned.startsWith('234') && cleaned.length >= 13) {
    return `+${cleaned}`;
  }
  if (cleaned.startsWith('0') && cleaned.length === 11) {
    return `+234${cleaned.slice(1)}`;
  }
  if (cleaned.startsWith('+')) {
    return cleaned;
  }
  return `+${cleaned}`;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '••••';
  return `${digits.slice(0, 4)}••••${digits.slice(-3)}`;
}

export function isTwilioConfigured(): boolean {
  return Boolean(
    config.twilio.accountSid &&
      config.twilio.authToken &&
      (config.twilio.fromNumber || config.twilio.messagingServiceSid)
  );
}

export interface SmsDispatchResult {
  id: string;
  provider: 'twilio' | 'sandbox';
  status: string;
  providerMessageId: string | null;
  recipientPhone: string;
  message: string;
}

async function postTwilioSms(params: {
  to: string;
  body: string;
}): Promise<{ ok: boolean; messageId: string | null; errorMessage?: string }> {
  const { accountSid, authToken, fromNumber, messagingServiceSid } = config.twilio;
  const authHeader = Buffer.from(`${accountSid}:${authToken}`, 'utf8').toString('base64');

  const form = new URLSearchParams();
  form.set('To', params.to);
  form.set('Body', params.body);
  if (messagingServiceSid) {
    form.set('MessagingServiceSid', messagingServiceSid);
  } else if (fromNumber) {
    form.set('From', fromNumber);
  }

  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    }
  );

  const rawText = await response.text();
  let data: { sid?: string; status?: string; message?: string; code?: number } = {};
  try {
    data = rawText ? (JSON.parse(rawText) as typeof data) : {};
  } catch {
    data = { message: rawText.slice(0, 180) || response.statusText };
  }

  if (response.ok && data.sid) {
    return { ok: true, messageId: data.sid };
  }

  return {
    ok: false,
    messageId: null,
    errorMessage: data.message || `${response.status} ${response.statusText}`,
  };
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

  let provider: 'twilio' | 'sandbox' = 'sandbox';
  let status = 'sandbox_logged';
  let providerMessageId: string | null = `SBX-SMS-${id.slice(0, 8)}`;

  if (isTwilioConfigured()) {
    provider = 'twilio';
    try {
      const res = await postTwilioSms({
        to: normalizedPhone,
        body: params.message,
      });

      if (res.ok && res.messageId) {
        status = 'sent';
        providerMessageId = res.messageId;
      } else {
        const errText = res.errorMessage ?? 'Twilio SMS dispatch failed';
        status = `error: ${errText}`;
        providerMessageId = null;
        console.error('[Twilio] SMS failed:', {
          recipientPhone: normalizedPhone,
          error: errText,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'network failure';
      status = `error: ${msg}`;
      providerMessageId = null;
      console.error('[Twilio] SMS exception:', msg);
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
