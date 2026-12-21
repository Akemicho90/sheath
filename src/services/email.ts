import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { config } from '../config';
import { getSupabaseAdmin } from '../lib/supabase';

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '••••';
  return `${digits.slice(0, 4)}••••${digits.slice(-3)}`;
}

export function maskEmail(email: string): string {
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 1) return '••••';
  return `${trimmed.slice(0, 2)}••••${trimmed.slice(atIdx)}`;
}

function isResendConfigured(): boolean {
  return Boolean(config.email.resendApiKey);
}

function isSmtpConfigured(): boolean {
  return Boolean(config.email.smtpHost && config.email.smtpUser && config.email.smtpPass);
}

export function isEmailConfigured(): boolean {
  return isResendConfigured() || isSmtpConfigured();
}

export interface EmailDispatchResult {
  id: string;
  provider: 'resend' | 'smtp' | 'sandbox';
  status: string;
  providerMessageId: string | null;
  recipientEmail: string;
  subject: string;
  message: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildDiscreetHtmlEmail(subject: string, lines: string[], ctaUrl?: string): string {
  const paragraphs = lines
    .map((line) => `<p style="margin:0 0 12px;line-height:1.55;color:#273244;font-size:14px;">${escapeHtml(line)}</p>`)
    .join('');

  const ctaBlock = ctaUrl
    ? `<p style="margin:20px 0 8px;"><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#111822;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:12px 22px;border-radius:999px;">Track Order Live</a></p>`
    : '';

  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#F5F5F3;padding:28px 16px;">
      <div style="max-width:480px;margin:0 auto;background:#FFFFFF;border-radius:20px;padding:24px;border:1px solid #E6E8EC;">
        <p style="margin:0 0 8px;font-size:11px;font-weight:800;letter-spacing:1.4px;color:#965F33;text-transform:uppercase;">SHEATH WELLNESS</p>
        <h2 style="margin:0 0 16px;font-size:18px;color:#111822;">${escapeHtml(subject)}</h2>
        ${paragraphs}
        ${ctaBlock}
        <p style="margin:18px 0 0;padding-top:14px;border-top:1px solid #ECEEF2;font-size:11px;color:#6E7787;">
          Discreet dispatch: plain opaque mailer with neutral labeling and zero product names.
        </p>
      </div>
    </div>
  `;
}

async function sendViaResend(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<{ ok: boolean; messageId: string | null; errorMessage?: string }> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.email.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.email.from,
      to: [params.to],
      subject: params.subject,
      text: params.text,
      html: params.html,
    }),
  });

  const rawText = await response.text();
  let data: { id?: string; message?: string; name?: string } = {};
  try {
    data = rawText ? (JSON.parse(rawText) as typeof data) : {};
  } catch {
    data = { message: rawText.slice(0, 180) || response.statusText };
  }

  if (response.ok && data.id) {
    return { ok: true, messageId: data.id };
  }

  return {
    ok: false,
    messageId: null,
    errorMessage: data.message || `${response.status} ${response.statusText}`,
  };
}

async function sendViaSmtp(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<{ ok: boolean; messageId: string | null; errorMessage?: string }> {
  const transporter = nodemailer.createTransport({
    host: config.email.smtpHost,
    port: config.email.smtpPort,
    secure: config.email.smtpSecure,
    auth: {
      user: config.email.smtpUser,
      pass: config.email.smtpPass,
    },
  });

  const info = await transporter.sendMail({
    from: config.email.from || config.email.smtpUser,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });

  return {
    ok: true,
    messageId: info.messageId || null,
  };
}

export async function sendEmail(params: {
  orderId?: string | null;
  recipientEmail: string;
  recipientType: 'customer' | 'rider' | 'admin';
  subject: string;
  message: string;
  html?: string;
}): Promise<EmailDispatchResult> {
  const recipientEmail = params.recipientEmail.trim().toLowerCase();
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  let provider: 'resend' | 'smtp' | 'sandbox' = 'sandbox';
  let status = 'sandbox_logged';
  let providerMessageId: string | null = `SBX-EMAIL-${id.slice(0, 8)}`;

  const html = params.html ?? buildDiscreetHtmlEmail(params.subject, [params.message]);

  if (recipientEmail && isResendConfigured()) {
    provider = 'resend';
    try {
      const res = await sendViaResend({
        to: recipientEmail,
        subject: params.subject,
        text: params.message,
        html,
      });
      if (res.ok) {
        status = 'sent';
        providerMessageId = res.messageId;
      } else {
        const errText = res.errorMessage ?? 'Resend email dispatch failed';
        status = `error: ${errText}`;
        providerMessageId = null;
        console.error('[Email/Resend] Failed:', { recipientEmail, error: errText });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'network failure';
      status = `error: ${msg}`;
      providerMessageId = null;
      console.error('[Email/Resend] Exception:', msg);
    }
  } else if (recipientEmail && isSmtpConfigured()) {
    provider = 'smtp';
    try {
      const res = await sendViaSmtp({
        to: recipientEmail,
        subject: params.subject,
        text: params.message,
        html,
      });
      status = res.ok ? 'sent' : `error: ${res.errorMessage ?? 'SMTP send failed'}`;
      providerMessageId = res.messageId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SMTP failure';
      status = `error: ${msg}`;
      providerMessageId = null;
      console.error('[Email/SMTP] Exception:', msg);
    }
  }

  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from('email_logs').insert({
    id,
    order_id: params.orderId ?? null,
    recipient_email: recipientEmail || 'missing@sheathwellness.com',
    recipient_type: params.recipientType,
    subject: params.subject,
    message: params.message,
    provider,
    status,
    provider_message_id: providerMessageId,
    created_at: createdAt,
  });

  if (error) {
    throw new Error(`Failed to persist email log: ${error.message}`);
  }

  return {
    id,
    provider,
    status,
    providerMessageId,
    recipientEmail,
    subject: params.subject,
    message: params.message,
  };
}

export async function sendCustomerTrackingEmail(params: {
  orderId: string;
  orderCode: string;
  customerEmail: string;
  trackingToken: string;
  landmarkName: string;
}) {
  const trackingUrl = `${config.basePublicUrl}/t/${params.trackingToken}`;
  const subject = `Sheath Order ${params.orderCode} Confirmed`;
  // Strictly discreet copy: no product descriptions or explicit terms
  const message = `Sheath Order ${params.orderCode} confirmed for ${params.landmarkName}. Plain opaque parcel queued. Track live: ${trackingUrl}`;
  const html = buildDiscreetHtmlEmail(
    subject,
    [
      `Your order ${params.orderCode} for ${params.landmarkName} is confirmed and queued for dispatch.`,
      'Every parcel ships in a plain opaque mailer with neutral labeling.',
    ],
    trackingUrl
  );

  return sendEmail({
    orderId: params.orderId,
    recipientEmail: params.customerEmail,
    recipientType: 'customer',
    subject,
    message,
    html,
  });
}

export async function sendRiderDispatchEmail(params: {
  orderId: string;
  orderCode: string;
  riderEmail: string;
  riderName: string;
  customerPhone: string;
  landmarkName: string;
  landmarkNotes: string;
  deliveryFeeNgn: number;
  nightSurchargeNgn: number;
}) {
  const totalFee = params.deliveryFeeNgn + params.nightSurchargeNgn;
  const notePart = params.landmarkNotes ? ` (${params.landmarkNotes})` : '';
  const subject = `SHEATH DISPATCH ${params.orderCode} — ${params.landmarkName}`;
  const message = `SHEATH DISPATCH ${params.orderCode}: Drop at ${params.landmarkName}${notePart}. Rider: ${params.riderName}. Customer Contact: ${params.customerPhone}. Fee: NGN ${totalFee}. PLAIN OPAQUE MAILER ONLY - do not open or label contents.`;
  const html = buildDiscreetHtmlEmail(subject, [
    `Drop-off Landmark: ${params.landmarkName}${notePart}`,
    `Assigned Rider: ${params.riderName}`,
    `Customer Contact: ${params.customerPhone}`,
    `Delivery Fee: ₦${totalFee.toLocaleString('en-NG')}`,
    'Protocol: PLAIN OPAQUE MAILER ONLY — do not open or label contents.',
  ]);

  return sendEmail({
    orderId: params.orderId,
    recipientEmail: params.riderEmail,
    recipientType: 'rider',
    subject,
    message,
    html,
  });
}
