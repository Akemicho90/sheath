import crypto from 'node:crypto';
import { config } from '../config';
import { getSupabaseAdmin } from '../lib/supabase';

export function normalizeNigerianPhone(phone: string): string {
  const cleaned = phone.replace(/[\s\-()]/g, '');
  if (cleaned.startsWith('+2340') && cleaned.length >= 14) {
    return `234${cleaned.slice(5)}`;
  }
  if (cleaned.startsWith('+234')) {
    return cleaned.slice(1);
  }
  if (cleaned.startsWith('2340') && cleaned.length >= 13) {
    return `234${cleaned.slice(4)}`;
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

async function postTermiiSms(params: {
  to: string;
  from: string;
  sms: string;
  channel: string;
}): Promise<{ ok: boolean; messageId: string | null; errorMessage?: string }> {
  const response = await fetch(`${config.termii.baseUrl}/api/sms/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: params.to,
      from: params.from,
      sms: params.sms,
      type: 'plain',
      channel: params.channel,
      api_key: config.termii.apiKey,
    }),
  });

  const rawText = await response.text();
  let data: { message_id?: string; message?: string; code?: string } = {};
  try {
    data = rawText ? (JSON.parse(rawText) as typeof data) : {};
  } catch {
    data = { message: rawText.slice(0, 180) || response.statusText };
  }

  if (response.ok && data.message_id) {
    return { ok: true, messageId: data.message_id };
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

  let provider: 'termii' | 'sandbox' = 'sandbox';
  let status = 'sandbox_logged';
  let providerMessageId: string | null = `SBX-SMS-${id.slice(0, 8)}`;

  if (config.termii.apiKey) {
    provider = 'termii';
    try {
      const attempts: Array<{ from: string; channel: string }> = [
        { from: config.termii.senderId, channel: config.termii.channel },
      ];

      // Fall back to Termii's shared system sender if custom Sender ID is not yet approved
      if (config.termii.senderId.toLowerCase() !== 'n-alert') {
        attempts.push({ from: 'N-Alert', channel: config.termii.channel });
        if (config.termii.channel !== 'generic') {
          attempts.push({ from: 'N-Alert', channel: 'generic' });
        }
      }

      let lastError = 'Termii SMS dispatch failed';
      for (const attempt of attempts) {
        const res = await postTermiiSms({
          to: normalizedPhone,
          from: attempt.from,
          sms: params.message,
          channel: attempt.channel,
        });
        if (res.ok && res.messageId) {
          status = 'sent';
          providerMessageId = res.messageId;
          lastError = '';
          break;
        }
        lastError = res.errorMessage ?? lastError;
        const senderRejected = /sender|application|not found|approved|route/i.test(lastError);
        if (!senderRejected) {
          break;
        }
      }

      if (lastError) {
        status = `error: ${lastError}`;
        providerMessageId = null;
        console.error('[Termii] SMS failed:', {
          recipientPhone: normalizedPhone,
          configuredSender: config.termii.senderId,
          channel: config.termii.channel,
          error: lastError,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'network failure';
      status = `error: ${msg}`;
      providerMessageId = null;
      console.error('[Termii] SMS exception:', msg);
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
