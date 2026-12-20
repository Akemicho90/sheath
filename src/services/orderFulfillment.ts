import { getSupabaseAdmin } from '../lib/supabase';
import { verifyPaystackPayment } from './paystack';
import { sendCustomerTrackingSms } from './termii';

export interface OrderRecord {
  id: string;
  order_code: string;
  tracking_token: string;
  user_id: string | null;
  customer_phone: string;
  state_code: string;
  state_name: string;
  landmark_id: string;
  landmark_name: string;
  landmark_notes: string;
  subtotal_ngn: number;
  delivery_fee_ngn: number;
  night_surcharge_ngn: number;
  total_ngn: number;
  payment_status: string;
  payment_mode: string;
  payment_reference: string;
  fulfillment_status: string;
  rider_name: string;
  rider_phone: string;
  packaging_sealed: number;
  created_at: string;
  paid_at: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
}

export interface PaymentCheckResult {
  verified: boolean;
  gatewayStatus: string;
  alreadyConfirmed: boolean;
  order: OrderRecord;
  sms: Record<string, unknown> | null;
}

const TERMINAL_FAILED_GATEWAY_STATUSES = new Set(['failed', 'reversed']);

async function finalizePaidOrder(order: OrderRecord, mode: string) {
  const supabase = getSupabaseAdmin();
  const now = new Date().toISOString();
  const nextStatus =
    order.fulfillment_status === 'awaiting_payment' ? 'queued' : order.fulfillment_status;

  const { data: updatedData, error: updateErr } = await supabase
    .from('orders')
    .update({
      payment_status: 'paid',
      payment_mode: mode,
      fulfillment_status: nextStatus,
      paid_at: now,
    })
    .eq('id', order.id)
    .select('*')
    .single();

  if (updateErr || !updatedData) {
    throw new Error(updateErr?.message ?? 'Failed to mark order paid');
  }

  const { error: stockErr } = await supabase.rpc('decrement_order_stock', {
    p_order_id: order.id,
  });
  if (stockErr) {
    throw new Error(`Failed to update inventory stock: ${stockErr.message}`);
  }

  const updatedOrder = updatedData as OrderRecord;

  const sms = await sendCustomerTrackingSms({
    orderId: updatedOrder.id,
    orderCode: updatedOrder.order_code,
    customerPhone: updatedOrder.customer_phone,
    trackingToken: updatedOrder.tracking_token,
    landmarkName: updatedOrder.landmark_name,
  });

  return { order: updatedOrder, sms };
}

export async function checkOrderPaymentStatus(reference: string): Promise<PaymentCheckResult> {
  const supabase = getSupabaseAdmin();

  const { data: orderData, error: findErr } = await supabase
    .from('orders')
    .select('*')
    .eq('payment_reference', reference)
    .maybeSingle();

  if (findErr) throw new Error(findErr.message);
  const order = orderData as OrderRecord | null;
  if (!order) {
    throw new Error('Order not found for payment reference');
  }

  if (order.payment_status === 'paid') {
    const { data: existingSms } = await supabase
      .from('sms_logs')
      .select('*')
      .eq('order_id', order.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    return {
      verified: true,
      gatewayStatus: 'success',
      alreadyConfirmed: true,
      order,
      sms: (existingSms as Record<string, unknown> | null) ?? null,
    };
  }

  const verification = await verifyPaystackPayment(reference, order.total_ngn);
  if (!verification.verified) {
    const normalizedStatus = verification.gatewayStatus.toLowerCase();
    if (TERMINAL_FAILED_GATEWAY_STATUSES.has(normalizedStatus)) {
      await supabase.from('orders').update({ payment_status: 'failed' }).eq('id', order.id);
    }
    return {
      verified: false,
      gatewayStatus: verification.gatewayStatus,
      alreadyConfirmed: false,
      order,
      sms: null,
    };
  }

  const finalized = await finalizePaidOrder(order, verification.mode);
  return {
    verified: true,
    gatewayStatus: verification.gatewayStatus,
    alreadyConfirmed: false,
    order: finalized.order,
    sms: finalized.sms as unknown as Record<string, unknown> | null,
  };
}

export async function confirmPaidOrderByReference(reference: string) {
  const result = await checkOrderPaymentStatus(reference);
  if (!result.verified) {
    throw new Error(`Payment not verified (gateway status: ${result.gatewayStatus})`);
  }
  return {
    order: result.order,
    alreadyConfirmed: result.alreadyConfirmed,
    sms: result.sms,
  };
}
