import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config, isNightWindow } from '../config';
import {
  getResolvedStates,
  listLandmarks,
} from '../services/locations';
import { getSupabaseAdmin, isSupabaseConfigured } from '../lib/supabase';
import { resolveOptionalSupabaseUser } from '../services/adminAuth';
import {
  getProductWithVariants,
  listProductsWithVariants,
  ProductRow,
  ProductVariantRow,
} from '../services/catalog';
import {
  checkOrderPaymentStatus,
  confirmPaidOrderByReference,
  OrderRecord,
  PaymentCheckResult,
} from '../services/orderFulfillment';
import {
  getSettlementLock,
  initializePaystackPayment,
  isPaystackLiveConfigured,
  verifyPaystackWebhookSignature,
} from '../services/paystack';
import { isEmailConfigured, maskEmail, maskPhone } from '../services/email';

export const storefrontRouter = Router();

const checkoutSchema = z.object({
  customerPhone: z
    .string()
    .trim()
    .min(10, 'Enter a valid Nigerian phone number')
    .max(16),
  customerEmail: z
    .string()
    .trim()
    .email('Enter a valid email address for discreet tracking'),
  stateCode: z.string().trim().min(2).max(4).optional().default('EN'),
  landmarkId: z.string().trim().min(1),
  landmarkNotes: z
    .string()
    .trim()
    .min(2, 'Enter your specific lodge, hostel, or drop-off landmark')
    .max(140),
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        variantId: z.string().trim().min(1).optional(),
        quantity: z.number().int().min(1).max(10),
      })
    )
    .min(1, 'Cart cannot be empty'),
});

storefrontRouter.get('/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'sheath-api',
    database: 'supabase',
    auth: 'supabase',
    supabaseConfigured: isSupabaseConfigured(),
    paystackMode: isPaystackLiveConfigured() ? 'live' : 'sandbox',
    emailMode: isEmailConfigured() ? 'live' : 'sandbox',
    maxGuestOrderNgn: config.maxGuestOrderNgn,
    nightWindowActive: isNightWindow(),
    nightSurchargeNgn: config.nightSurchargeNgn,
  });
});

storefrontRouter.get('/products', async (req, res, next) => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

    let rows = await listProductsWithVariants(false);

    if (category && category !== 'All') {
      rows = rows.filter((p) => p.category === category);
    }
    if (search) {
      rows = rows.filter((p) => {
        const hay = `${p.name} ${p.subtitle} ${p.category} ${p.material}`.toLowerCase();
        return hay.includes(search);
      });
    }

    res.json({ products: rows });
  } catch (err) {
    next(err);
  }
});

storefrontRouter.get('/products/:id', async (req, res, next) => {
  try {
    const product = await getProductWithVariants(req.params.id);

    if (!product || !product.is_available) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    res.json({ product });
  } catch (err) {
    next(err);
  }
});

storefrontRouter.get('/landmarks', async (_req, res, next) => {
  try {
    const [states, landmarks] = await Promise.all([
      getResolvedStates(),
      listLandmarks(false),
    ]);

    res.json({
      states,
      activeStateCode: states.find((s) => s.isActive)?.code ?? 'EN',
      landmarks,
      nightWindowActive: isNightWindow(),
      nightSurchargeNgn: config.nightSurchargeNgn,
      maxGuestOrderNgn: config.maxGuestOrderNgn,
    });
  } catch (err) {
    next(err);
  }
});

storefrontRouter.post('/checkout', async (req, res, next) => {
  try {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid checkout payload' });
      return;
    }

    const { customerPhone, customerEmail, stateCode, landmarkId, landmarkNotes, items } =
      parsed.data;
    const states = await getResolvedStates();
    const state = states.find((s) => s.code === stateCode.toUpperCase());
    if (!state || !state.isActive) {
      res.status(400).json({
        error: state
          ? `Delivery in ${state.name} is currently disabled or coming soon.`
          : 'Selected state is not supported',
      });
      return;
    }

    const supabase = getSupabaseAdmin();
    const optionalUser = await resolveOptionalSupabaseUser(req.header('authorization'));

    const { data: landmarkData, error: lmErr } = await supabase
      .from('landmarks')
      .select('id, state_code, name, delivery_fee_ngn')
      .eq('id', landmarkId)
      .eq('active', 1)
      .maybeSingle();

    if (lmErr) throw new Error(lmErr.message);

    const landmark = landmarkData as
      | { id: string; state_code?: string; name: string; delivery_fee_ngn: number }
      | null;

    const landmarkState = (landmark?.state_code ?? 'EN').toUpperCase();
    if (!landmark || (landmarkState !== state.code && landmarkState !== 'ALL')) {
      res.status(400).json({ error: 'Selected delivery landmark is unavailable for this state' });
      return;
    }

    let subtotalNgn = 0;
    const resolvedItems: Array<{
      productId: string;
      variantId: string | null;
      variantLabel: string;
      productName: string;
      quantity: number;
      unitPriceNgn: number;
    }> = [];

    for (const item of items) {
      const { data: prodData, error: prodErr } = await supabase
        .from('products')
        .select('id, name, price_ngn, stock_qty, is_available')
        .eq('id', item.productId)
        .maybeSingle();

      if (prodErr) throw new Error(prodErr.message);

      const product = prodData as
        | Pick<ProductRow, 'id' | 'name' | 'price_ngn' | 'stock_qty' | 'is_available'>
        | null;

      if (!product || !product.is_available) {
        res.status(400).json({ error: `Product ${item.productId} is unavailable` });
        return;
      }

      let unitPrice = product.price_ngn;
      let variantId: string | null = null;
      let variantLabel = '';
      let availableStock = product.stock_qty;

      if (item.variantId) {
        const { data: varData, error: varErr } = await supabase
          .from('product_variants')
          .select('id, product_id, label, price_ngn, stock_qty, is_available')
          .eq('id', item.variantId)
          .eq('product_id', product.id)
          .maybeSingle();

        if (varErr) throw new Error(varErr.message);
        const variant = varData as ProductVariantRow | null;

        if (!variant || !variant.is_available) {
          res.status(400).json({ error: `Selected option for ${product.name} is out of stock` });
          return;
        }

        unitPrice = variant.price_ngn;
        variantId = variant.id;
        variantLabel = variant.label;
        availableStock = variant.stock_qty;
      }

      if (availableStock < item.quantity) {
        res.status(400).json({
          error: `Insufficient stock for ${product.name}${variantLabel ? ` (${variantLabel})` : ''}`,
        });
        return;
      }

      subtotalNgn += unitPrice * item.quantity;
      resolvedItems.push({
        productId: product.id,
        variantId,
        variantLabel,
        productName: variantLabel ? `${product.name} (${variantLabel})` : product.name,
        quantity: item.quantity,
        unitPriceNgn: unitPrice,
      });
    }

    const nightSurchargeNgn = isNightWindow() ? config.nightSurchargeNgn : 0;
    const totalNgn = subtotalNgn + landmark.delivery_fee_ngn + nightSurchargeNgn;

    if (totalNgn > config.maxGuestOrderNgn) {
      res.status(400).json({
        error: `Guest checkout limit exceeded. Maximum permitted order total is ₦${config.maxGuestOrderNgn.toLocaleString()} for unverified guest orders.`,
        code: 'GUEST_CAP_EXCEEDED',
        maxGuestOrderNgn: config.maxGuestOrderNgn,
      });
      return;
    }

    const orderId = crypto.randomUUID();
    const shortHex = crypto.randomBytes(3).toString('hex').toUpperCase();
    const orderCode = `SH-${shortHex}`;
    const trackingToken = crypto.randomBytes(16).toString('hex');
    const paymentReference = `SHP_${Date.now()}_${shortHex}`;
    const createdAt = new Date().toISOString();

    const { error: orderInsertErr } = await supabase.from('orders').insert({
      id: orderId,
      order_code: orderCode,
      tracking_token: trackingToken,
      user_id: optionalUser?.id ?? null,
      customer_phone: customerPhone,
      customer_email: customerEmail,
      state_code: state.code,
      state_name: state.name,
      landmark_id: landmark.id,
      landmark_name: landmark.name,
      landmark_notes: landmarkNotes,
      subtotal_ngn: subtotalNgn,
      delivery_fee_ngn: landmark.delivery_fee_ngn,
      night_surcharge_ngn: nightSurchargeNgn,
      total_ngn: totalNgn,
      payment_status: 'pending',
      payment_mode: isPaystackLiveConfigured() ? 'live' : 'sandbox',
      payment_reference: paymentReference,
      fulfillment_status: 'awaiting_payment',
      packaging_sealed: 1,
      created_at: createdAt,
    });

    if (orderInsertErr) throw new Error(orderInsertErr.message);

    const { error: itemsInsertErr } = await supabase.from('order_items').insert(
      resolvedItems.map((r) => ({
        id: crypto.randomUUID(),
        order_id: orderId,
        product_id: r.productId,
        variant_id: r.variantId,
        variant_label: r.variantLabel,
        product_name: r.productName,
        quantity: r.quantity,
        unit_price_ngn: r.unitPriceNgn,
      }))
    );

    if (itemsInsertErr) {
      await supabase.from('orders').delete().eq('id', orderId);
      throw new Error(itemsInsertErr.message);
    }

    let payment;
    try {
      payment = await initializePaystackPayment({
        orderId,
        orderCode,
        amountNgn: totalNgn,
        customerPhone,
        customerEmail,
        reference: paymentReference,
        callbackUrl: `${config.basePublicUrl}/t/${trackingToken}`,
      });
    } catch (initErr) {
      await supabase.from('orders').delete().eq('id', orderId);
      throw initErr;
    }

    res.status(201).json({
      order: {
        id: orderId,
        orderCode,
        trackingToken,
        trackingUrl: `${config.basePublicUrl}/t/${trackingToken}`,
        subtotalNgn,
        deliveryFeeNgn: landmark.delivery_fee_ngn,
        nightSurchargeNgn,
        totalNgn,
        stateName: state.name,
        landmarkName: landmark.name,
      },
      payment,
    });
  } catch (err) {
    next(err);
  }
});

function buildVerifiedOrderPayload(result: {
  order: OrderRecord;
  alreadyConfirmed: boolean;
  email: PaymentCheckResult['email'];
}) {
  return {
    verified: true,
    gatewayStatus: 'success',
    alreadyConfirmed: result.alreadyConfirmed,
    order: {
      id: result.order.id,
      orderCode: result.order.order_code,
      trackingToken: result.order.tracking_token,
      trackingUrl: `${config.basePublicUrl}/t/${result.order.tracking_token}`,
      paymentStatus: result.order.payment_status,
      fulfillmentStatus: result.order.fulfillment_status,
      totalNgn: result.order.total_ngn,
      landmarkName: result.order.landmark_name,
    },
    emailPreview: result.email,
    settlementLock: getSettlementLock(),
  };
}

storefrontRouter.get('/checkout/status/:reference', async (req, res) => {
  const reference = typeof req.params.reference === 'string' ? req.params.reference.trim() : '';

  if (!reference) {
    res.status(400).json({ error: 'Payment reference is required' });
    return;
  }

  try {
    const result = await checkOrderPaymentStatus(reference);
    if (!result.verified) {
      res.json({
        verified: false,
        gatewayStatus: result.gatewayStatus,
      });
      return;
    }

    res.json(buildVerifiedOrderPayload(result));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Status check failed';
    const status = msg.includes('not found') ? 404 : msg.includes('not configured') ? 503 : 400;
    res.status(status).json({ error: msg });
  }
});

storefrontRouter.post('/checkout/verify', async (req, res) => {
  const reference = typeof req.body?.reference === 'string' ? req.body.reference.trim() : '';

  if (!reference) {
    res.status(400).json({ error: 'Payment reference is required' });
    return;
  }

  try {
    const result = await confirmPaidOrderByReference(reference);
    res.json(buildVerifiedOrderPayload(result));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Verification failed';
    res.status(msg.includes('not configured') ? 503 : 400).json({ error: msg });
  }
});

storefrontRouter.get('/checkout/sandbox-pay', async (req, res) => {
  const reference = typeof req.query.reference === 'string' ? req.query.reference : '';
  if (!reference) {
    res.status(400).send('Missing reference');
    return;
  }
  try {
    const { order } = await confirmPaidOrderByReference(reference);
    res.redirect(`/t/${order.tracking_token}`);
  } catch (err) {
    res.status(400).send(err instanceof Error ? err.message : 'Sandbox payment failed');
  }
});

storefrontRouter.post('/webhooks/paystack', async (req, res) => {
  const signature = req.header('x-paystack-signature');
  const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;

  if (config.paystack.webhookSecret) {
    if (!rawBody || !verifyPaystackWebhookSignature(rawBody, signature)) {
      res.status(401).json({ error: 'Invalid Paystack webhook signature' });
      return;
    }
  }

  const event = req.body as {
    event?: string;
    data?: { reference?: string };
  };
  if (event.event === 'charge.success' && event.data?.reference) {
    try {
      await confirmPaidOrderByReference(event.data.reference);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Webhook processing failed' });
      return;
    }
  }

  res.json({ received: true });
});

storefrontRouter.get('/track/:token', async (req, res, next) => {
  try {
    const supabase = getSupabaseAdmin();
    const { data: orderData, error } = await supabase
      .from('orders')
      .select('*')
      .eq('tracking_token', req.params.token)
      .maybeSingle();

    if (error) throw new Error(error.message);
    const order = orderData as OrderRecord | null;

    if (!order) {
      res.status(404).json({ error: 'Tracking token invalid or expired' });
      return;
    }

    const { data: itemsData, error: itemsErr } = await supabase
      .from('order_items')
      .select('product_name, quantity, unit_price_ngn')
      .eq('order_id', order.id);

    if (itemsErr) throw new Error(itemsErr.message);
    const items = (itemsData ?? []) as Array<{
      product_name: string;
      quantity: number;
      unit_price_ngn: number;
    }>;

    res.json({
      tracking: {
        orderCode: order.order_code,
        trackingToken: order.tracking_token,
        maskedPhone: maskPhone(order.customer_phone),
        maskedEmail: order.customer_email ? maskEmail(order.customer_email) : undefined,
        stateName: order.state_name,
        landmarkName: order.landmark_name,
        landmarkNotes: order.landmark_notes,
        paymentStatus: order.payment_status,
        fulfillmentStatus: order.fulfillment_status,
        totalNgn: order.total_ngn,
        subtotalNgn: order.subtotal_ngn,
        deliveryFeeNgn: order.delivery_fee_ngn,
        nightSurchargeNgn: order.night_surcharge_ngn,
        packagingSealed: Boolean(order.packaging_sealed),
        packagingProtocol: 'Plain opaque mailer • Neutral label • Zero exterior branding',
        riderFirstName: order.rider_name ? order.rider_name.split(' ')[0] : null,
        itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
        createdAt: order.created_at,
        paidAt: order.paid_at,
        dispatchedAt: order.dispatched_at,
        deliveredAt: order.delivered_at,
      },
    });
  } catch (err) {
    next(err);
  }
});

const feedbackSchema = z.object({
  category: z
    .enum(['General', 'Product Request', 'Delivery', 'Packaging'])
    .optional()
    .default('General'),
  orderCode: z.string().trim().max(32).optional().default(''),
  message: z
    .string()
    .trim()
    .min(3, 'Please enter at least 3 characters of feedback')
    .max(500, 'Feedback must be 500 characters or fewer'),
});

storefrontRouter.post('/feedback', async (req, res, next) => {
  try {
    const parsed = feedbackSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid feedback' });
      return;
    }

    const supabase = getSupabaseAdmin();
    const optionalUser = await resolveOptionalSupabaseUser(req.header('authorization'));
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    const { error } = await supabase.from('feedback').insert({
      id,
      user_id: optionalUser?.id ?? null,
      category: parsed.data.category,
      order_code: parsed.data.orderCode,
      message: parsed.data.message,
      created_at: createdAt,
    });

    if (error) throw new Error(error.message);

    res.status(201).json({
      submitted: true,
      id,
      createdAt,
    });
  } catch (err) {
    next(err);
  }
});
