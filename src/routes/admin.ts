import crypto from 'node:crypto';
import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { getSupabaseAdmin } from '../lib/supabase';
import {
  authenticateAdminWithSupabase,
  refreshAdminSupabaseSession,
  requestAdminPasswordReset,
  verifyAdminAccessToken,
} from '../services/adminAuth';
import { getProductWithVariants, listProductsWithVariants } from '../services/catalog';
import {
  createLandmark,
  getResolvedStates,
  listLandmarks,
  setStateActive,
  updateLandmark,
} from '../services/locations';
import { OrderRecord } from '../services/orderFulfillment';
import { getSettlementLock, refundPaystackPayment } from '../services/paystack';
import { sendRiderDispatchEmail } from '../services/email';

export const adminRouter = Router();

async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  try {
    const authHeader = req.header('authorization') ?? '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (bearerToken) {
      const user = await verifyAdminAccessToken(bearerToken);
      if (user) {
        (req as unknown as { adminUserId?: string }).adminUserId = user.id;
        next();
        return;
      }
    }

    res.status(401).json({ error: 'Valid Supabase Admin session required' });
  } catch (err) {
    next(err);
  }
}

const adminLoginSchema = z.object({
  email: z.string().trim().email('Valid admin email is required'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

adminRouter.post('/auth', async (req, res) => {
  const parsed = adminLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Email and password required' });
    return;
  }

  try {
    const session = await authenticateAdminWithSupabase(
      parsed.data.email,
      parsed.data.password
    );
    res.json({
      authenticated: true,
      token: session.token,
      refreshToken: session.refreshToken,
      expiresInSeconds: session.expiresInSeconds,
      user: session.user,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Authentication failed';
    const status = msg.includes('not configured') ? 503 : 401;
    res.status(status).json({ error: msg });
  }
});

adminRouter.post('/auth/refresh', async (req, res) => {
  const refreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
  if (!refreshToken) {
    res.status(400).json({ error: 'Refresh token is required' });
    return;
  }

  try {
    const session = await refreshAdminSupabaseSession(refreshToken);
    res.json({
      authenticated: true,
      token: session.token,
      refreshToken: session.refreshToken,
      expiresInSeconds: session.expiresInSeconds,
      user: session.user,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Session refresh failed';
    res.status(401).json({ error: msg });
  }
});

adminRouter.post('/auth/request-reset', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  try {
    await requestAdminPasswordReset(email);
    res.json({
      sent: true,
      message: 'Password reset instructions sent to the admin email via Supabase Auth.',
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to send password reset email',
    });
  }
});

adminRouter.use(requireAdmin);

// --- Inventory Management ---

adminRouter.get('/products', async (_req, res, next) => {
  try {
    const products = await listProductsWithVariants(true);
    res.json({ products });
  } catch (err) {
    next(err);
  }
});

const createProductSchema = z.object({
  name: z.string().trim().min(2).max(90),
  subtitle: z.string().trim().min(2).max(120),
  category: z.enum(['Barrier', 'Lubrication', 'Testing', 'Care Kits', 'Intimate Care']),
  priceNgn: z.number().int().min(100).max(50000),
  nominalWidthMm: z.string().trim().max(30).default('N/A'),
  material: z.string().trim().min(2).max(80),
  packCount: z.string().trim().min(1).max(40),
  clinicalSummary: z.string().trim().min(10).max(500),
  usageNotes: z.string().trim().max(300).optional().default('Store in a cool, dry place below 30°C.'),
  packagingAssurance: z
    .string()
    .trim()
    .max(300)
    .optional()
    .default('Plain opaque mailer with neutral delivery label and zero exterior branding.'),
  accentTone: z.string().trim().max(16).optional().default('#C48B5C'),
  stockQty: z.number().int().min(0).max(1000).default(20),
  isFeatured: z.boolean().optional().default(false),
  isAvailable: z.boolean().optional().default(true),
  variants: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(50),
        attributeDetail: z.string().trim().min(1).max(80),
        priceNgn: z.number().int().min(100).max(50000),
        stockQty: z.number().int().min(0).max(1000).default(20),
      })
    )
    .optional(),
});

adminRouter.post('/products', async (req, res, next) => {
  try {
    const parsed = createProductSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid product payload' });
      return;
    }

    const d = parsed.data;
    const id = `prod-${crypto.randomBytes(4).toString('hex')}`;
    const slugBase = d.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const slug = `${slugBase}-${crypto.randomBytes(2).toString('hex')}`;

    const supabase = getSupabaseAdmin();
    const { error: prodErr } = await supabase.from('products').insert({
      id,
      slug,
      name: d.name,
      subtitle: d.subtitle,
      category: d.category,
      price_ngn: d.priceNgn,
      nominal_width_mm: d.nominalWidthMm,
      material: d.material,
      pack_count: d.packCount,
      clinical_summary: d.clinicalSummary,
      usage_notes: d.usageNotes,
      packaging_assurance: d.packagingAssurance,
      accent_tone: d.accentTone,
      stock_qty: d.stockQty,
      is_featured: d.isFeatured ? 1 : 0,
      is_available: d.isAvailable ? 1 : 0,
    });

    if (prodErr) throw new Error(prodErr.message);

    const variantsToInsert =
      d.variants && d.variants.length > 0
        ? d.variants
        : [
            {
              label: d.nominalWidthMm !== 'N/A' ? `${d.nominalWidthMm} • ${d.packCount}` : d.packCount,
              attributeDetail: d.material,
              priceNgn: d.priceNgn,
              stockQty: d.stockQty,
            },
          ];

    const { error: varErr } = await supabase.from('product_variants').insert(
      variantsToInsert.map((v, idx) => ({
        id: `var-${crypto.randomBytes(4).toString('hex')}`,
        product_id: id,
        sku: `SHT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        label: v.label,
        attribute_detail: v.attributeDetail,
        price_ngn: v.priceNgn,
        stock_qty: v.stockQty,
        is_available: 1,
        sort_order: idx + 1,
      }))
    );

    if (varErr) {
      await supabase.from('products').delete().eq('id', id);
      throw new Error(varErr.message);
    }

    const product = await getProductWithVariants(id);
    res.status(201).json({ product });
  } catch (err) {
    next(err);
  }
});

const updateProductSchema = z.object({
  name: z.string().trim().min(2).max(90).optional(),
  subtitle: z.string().trim().min(2).max(120).optional(),
  priceNgn: z.number().int().min(100).max(50000).optional(),
  nominalWidthMm: z.string().trim().max(30).optional(),
  clinicalSummary: z.string().trim().min(10).max(500).optional(),
  stockQty: z.number().int().min(0).max(1000).optional(),
  isAvailable: z.boolean().optional(),
  variantUpdates: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        priceNgn: z.number().int().min(100).max(50000).optional(),
        stockQty: z.number().int().min(0).max(1000).optional(),
        isAvailable: z.boolean().optional(),
      })
    )
    .optional(),
});

adminRouter.patch('/products/:id', async (req, res, next) => {
  try {
    const parsed = updateProductSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid product update' });
      return;
    }

    const existing = await getProductWithVariants(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const d = parsed.data;
    const supabase = getSupabaseAdmin();
    const productPatch: Record<string, unknown> = {};
    if (d.name !== undefined) productPatch.name = d.name;
    if (d.subtitle !== undefined) productPatch.subtitle = d.subtitle;
    if (d.priceNgn !== undefined) productPatch.price_ngn = d.priceNgn;
    if (d.nominalWidthMm !== undefined) productPatch.nominal_width_mm = d.nominalWidthMm;
    if (d.clinicalSummary !== undefined) productPatch.clinical_summary = d.clinicalSummary;
    if (d.stockQty !== undefined) productPatch.stock_qty = d.stockQty;
    if (d.isAvailable !== undefined) productPatch.is_available = d.isAvailable ? 1 : 0;

    if (Object.keys(productPatch).length > 0) {
      const { error } = await supabase.from('products').update(productPatch).eq('id', existing.id);
      if (error) throw new Error(error.message);
    }

    if (d.variantUpdates) {
      for (const vu of d.variantUpdates) {
        const varPatch: Record<string, unknown> = {};
        if (vu.priceNgn !== undefined) varPatch.price_ngn = vu.priceNgn;
        if (vu.stockQty !== undefined) varPatch.stock_qty = vu.stockQty;
        if (vu.isAvailable !== undefined) varPatch.is_available = vu.isAvailable ? 1 : 0;
        if (Object.keys(varPatch).length > 0) {
          const { error } = await supabase
            .from('product_variants')
            .update(varPatch)
            .eq('id', vu.id)
            .eq('product_id', existing.id);
          if (error) throw new Error(error.message);
        }
      }
    }

    const product = await getProductWithVariants(existing.id);
    res.json({ product });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/products/:id', async (req, res, next) => {
  try {
    const existing = await getProductWithVariants(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const supabase = getSupabaseAdmin();
    const { count, error: countErr } = await supabase
      .from('order_items')
      .select('id', { count: 'exact', head: true })
      .eq('product_id', existing.id);

    if (countErr) throw new Error(countErr.message);

    if ((count ?? 0) > 0) {
      await supabase
        .from('products')
        .update({ is_available: 0, stock_qty: 0 })
        .eq('id', existing.id);
      await supabase
        .from('product_variants')
        .update({ is_available: 0, stock_qty: 0 })
        .eq('product_id', existing.id);
      res.json({ deleted: false, delisted: true, id: existing.id });
      return;
    }

    const { error: delErr } = await supabase.from('products').delete().eq('id', existing.id);
    if (delErr) throw new Error(delErr.message);
    res.json({ deleted: true, delisted: false, id: existing.id });
  } catch (err) {
    next(err);
  }
});

// --- Orders, Dispatch & Refunds ---

adminRouter.get('/orders', async (req, res, next) => {
  try {
    const filter = typeof req.query.status === 'string' ? req.query.status : 'all';
    const supabase = getSupabaseAdmin();

    const { data: ordersData, error } = await supabase
      .from('orders')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) throw new Error(error.message);

    let orders = (ordersData ?? []) as OrderRecord[];

    if (filter === 'paid') {
      orders = orders.filter((o) => o.payment_status === 'paid');
    } else if (filter === 'queued') {
      orders = orders.filter((o) => o.payment_status === 'paid' && o.fulfillment_status === 'queued');
    } else if (filter === 'dispatched') {
      orders = orders.filter((o) => o.fulfillment_status === 'dispatched');
    } else if (filter === 'refunded') {
      orders = orders.filter((o) => o.payment_status === 'refunded');
    }

    const orderIds = orders.map((o) => o.id);
    if (orderIds.length === 0) {
      res.json({ orders: [] });
      return;
    }

    const [{ data: itemsData }, { data: emailData }, { data: refundData }] = await Promise.all([
      supabase.from('order_items').select('*').in('order_id', orderIds),
      supabase
        .from('email_logs')
        .select('*')
        .in('order_id', orderIds)
        .order('created_at', { ascending: false }),
      supabase
        .from('refund_logs')
        .select('*')
        .in('order_id', orderIds)
        .order('created_at', { ascending: false }),
    ]);

    const itemsByOrder = new Map<string, unknown[]>();
    for (const row of itemsData ?? []) {
      const oid = String((row as { order_id: string }).order_id);
      const list = itemsByOrder.get(oid) ?? [];
      list.push(row);
      itemsByOrder.set(oid, list);
    }

    const emailsByOrder = new Map<string, unknown[]>();
    for (const row of emailData ?? []) {
      const oid = String((row as { order_id: string }).order_id);
      const list = emailsByOrder.get(oid) ?? [];
      list.push(row);
      emailsByOrder.set(oid, list);
    }

    const refundsByOrder = new Map<string, unknown[]>();
    for (const row of refundData ?? []) {
      const oid = String((row as { order_id: string }).order_id);
      const list = refundsByOrder.get(oid) ?? [];
      list.push(row);
      refundsByOrder.set(oid, list);
    }

    const enriched = orders.map((order) => ({
      ...order,
      packagingSealed: Boolean(order.packaging_sealed),
      items: itemsByOrder.get(order.id) ?? [],
      emailLogs: emailsByOrder.get(order.id) ?? [],
      refundLogs: refundsByOrder.get(order.id) ?? [],
    }));

    res.json({ orders: enriched });
  } catch (err) {
    next(err);
  }
});

const dispatchSchema = z.object({
  riderName: z.string().trim().min(2, 'Rider name is required').max(60),
  riderPhone: z.string().trim().min(10, 'Rider phone is required').max(16),
  riderEmail: z.string().trim().email('Valid rider email is required'),
  landmarkName: z.string().trim().min(2).max(120).optional(),
  deliveryFeeNgn: z.number().int().min(0).max(10000).optional(),
  nightSurchargeNgn: z.number().int().min(0).max(5000).optional(),
  packagingSealed: z.boolean().optional().default(true),
});

adminRouter.post('/orders/:id/dispatch', async (req, res, next) => {
  try {
    const parsed = dispatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid dispatch details' });
      return;
    }

    const supabase = getSupabaseAdmin();
    const { data: orderData, error: findErr } = await supabase
      .from('orders')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (findErr) throw new Error(findErr.message);
    const order = orderData as OrderRecord | null;

    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    if (order.payment_status !== 'paid') {
      res.status(400).json({ error: 'Pre-payment required before rider dispatch' });
      return;
    }
    if (!parsed.data.packagingSealed) {
      res.status(400).json({
        error: 'Discreet Fulfillment Protocol violation: parcel must be sealed in a plain opaque mailer before dispatch.',
      });
      return;
    }

    const nextLandmark = parsed.data.landmarkName ?? order.landmark_name;
    const nextDeliveryFee = parsed.data.deliveryFeeNgn ?? order.delivery_fee_ngn;
    const nextNightSurcharge = parsed.data.nightSurchargeNgn ?? order.night_surcharge_ngn;
    const now = new Date().toISOString();

    const { data: updated, error: updErr } = await supabase
      .from('orders')
      .update({
        rider_name: parsed.data.riderName,
        rider_phone: parsed.data.riderPhone,
        rider_email: parsed.data.riderEmail,
        landmark_name: nextLandmark,
        delivery_fee_ngn: nextDeliveryFee,
        night_surcharge_ngn: nextNightSurcharge,
        packaging_sealed: 1,
        fulfillment_status: 'dispatched',
        dispatched_at: order.dispatched_at ?? now,
      })
      .eq('id', order.id)
      .select('*')
      .single();

    if (updErr) throw new Error(updErr.message);

    const email = await sendRiderDispatchEmail({
      orderId: order.id,
      orderCode: order.order_code,
      riderEmail: parsed.data.riderEmail,
      riderName: parsed.data.riderName,
      customerPhone: order.customer_phone,
      landmarkName: nextLandmark,
      landmarkNotes: order.landmark_notes,
      deliveryFeeNgn: nextDeliveryFee,
      nightSurchargeNgn: nextNightSurcharge,
    });

    res.json({ order: updated, riderEmail: email });
  } catch (err) {
    next(err);
  }
});

const statusSchema = z.object({
  fulfillmentStatus: z.enum(['queued', 'assigned', 'dispatched', 'delivered']),
  packagingSealed: z.boolean().optional(),
});

adminRouter.patch('/orders/:id/status', async (req, res, next) => {
  try {
    const parsed = statusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid fulfillment status' });
      return;
    }

    const supabase = getSupabaseAdmin();
    const { data: orderData, error: findErr } = await supabase
      .from('orders')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (findErr) throw new Error(findErr.message);
    const order = orderData as OrderRecord | null;

    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    if (order.payment_status !== 'paid') {
      res.status(400).json({ error: 'Only paid orders can progress through fulfillment' });
      return;
    }

    const now = new Date().toISOString();
    const deliveredAt = parsed.data.fulfillmentStatus === 'delivered' ? now : order.delivered_at;
    const dispatchedAt =
      parsed.data.fulfillmentStatus === 'dispatched' ? order.dispatched_at ?? now : order.dispatched_at;
    const sealed =
      parsed.data.packagingSealed !== undefined
        ? Number(parsed.data.packagingSealed)
        : order.packaging_sealed;

    const { data: updated, error: updErr } = await supabase
      .from('orders')
      .update({
        fulfillment_status: parsed.data.fulfillmentStatus,
        packaging_sealed: sealed,
        dispatched_at: dispatchedAt,
        delivered_at: deliveredAt,
      })
      .eq('id', order.id)
      .select('*')
      .single();

    if (updErr) throw new Error(updErr.message);
    res.json({ order: updated });
  } catch (err) {
    next(err);
  }
});

const refundSchema = z.object({
  reason: z.string().trim().min(3, 'Refund reason is required').max(200),
  method: z.enum(['paystack_reversal', 'verified_bank_transfer']).default('paystack_reversal'),
  transferReference: z.string().trim().max(80).optional(),
});

adminRouter.post('/orders/:id/refund', async (req, res, next) => {
  try {
    const parsed = refundSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid refund request' });
      return;
    }

    const supabase = getSupabaseAdmin();
    const { data: orderData, error: findErr } = await supabase
      .from('orders')
      .select('*')
      .eq('id', req.params.id)
      .maybeSingle();

    if (findErr) throw new Error(findErr.message);
    const order = orderData as OrderRecord | null;

    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    if (order.payment_status !== 'paid') {
      res.status(400).json({
        error: `Closed-loop refund policy: Order ${order.order_code} has payment status "${order.payment_status}" and cannot be refunded.`,
      });
      return;
    }

    if (order.fulfillment_status === 'delivered') {
      res.status(400).json({
        error: `Order ${order.order_code} has already been delivered and cannot be refunded.`,
      });
      return;
    }

    let refundRef = parsed.data.transferReference || `TXF_${Date.now()}`;
    let status = 'completed';

    if (parsed.data.method === 'paystack_reversal') {
      const gatewayRefund = await refundPaystackPayment(
        order.payment_reference,
        order.total_ngn,
        parsed.data.reason
      );
      refundRef = gatewayRefund.reference;
      status = gatewayRefund.mode === 'live' ? 'initiated' : 'sandbox_reversed';
    } else if (!parsed.data.transferReference) {
      res.status(400).json({
        error: 'A verified transfer reference is required for manual bank transfer refunds.',
      });
      return;
    }

    const now = new Date().toISOString();
    const { data: updated, error: updErr } = await supabase
      .from('orders')
      .update({
        payment_status: 'refunded',
        fulfillment_status: 'cancelled',
      })
      .eq('id', order.id)
      .select('*')
      .single();

    if (updErr) throw new Error(updErr.message);

    const { error: logErr } = await supabase.from('refund_logs').insert({
      id: crypto.randomUUID(),
      order_id: order.id,
      amount_ngn: order.total_ngn,
      reason: parsed.data.reason,
      method: parsed.data.method,
      status,
      reference: refundRef,
      created_at: now,
    });

    if (logErr) throw new Error(logErr.message);

    res.json({
      order: updated,
      refund: {
        amountNgn: order.total_ngn,
        method: parsed.data.method,
        status,
        reference: refundRef,
      },
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/compliance', async (_req, res, next) => {
  try {
    const supabase = getSupabaseAdmin();
    const [
      { data: ordersData, error: ordersErr },
      { data: recentEmails, error: emailErr },
      feedbackRes,
    ] = await Promise.all([
      supabase.from('orders').select('payment_status, total_ngn'),
      supabase
        .from('email_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('feedback')
        .select('id, category, order_code, message, created_at')
        .order('created_at', { ascending: false })
        .limit(20),
    ]);

    if (ordersErr) throw new Error(ordersErr.message);
    if (emailErr) throw new Error(emailErr.message);

    const orderRows = (ordersData ?? []) as Array<{ payment_status: string; total_ngn: number }>;
    const stats = {
      totalOrders: orderRows.length,
      paidOrders: orderRows.filter((o) => o.payment_status === 'paid').length,
      pendingOrders: orderRows.filter((o) => o.payment_status === 'pending').length,
      refundedOrders: orderRows.filter((o) => o.payment_status === 'refunded').length,
      settledVolumeNgn: orderRows
        .filter((o) => o.payment_status === 'paid')
        .reduce((sum, o) => sum + (o.total_ngn || 0), 0),
    };

    res.json({
      maxGuestOrderNgn: config.maxGuestOrderNgn,
      settlementLock: getSettlementLock(),
      closedLoopRefundsEnforced: true,
      discreetPackagingProtocol: 'Plain opaque mailers with neutral labeling required prior to dispatch.',
      stats,
      recentEmails: recentEmails ?? [],
      recentFeedback: feedbackRes.error ? [] : (feedbackRes.data ?? []),
    });
  } catch (err) {
    next(err);
  }
});

// --- Locations (States & Landmarks Enable/Disable) ---

adminRouter.get('/locations', async (_req, res, next) => {
  try {
    const [states, landmarks] = await Promise.all([
      getResolvedStates(),
      listLandmarks(true),
    ]);
    res.json({ states, landmarks });
  } catch (err) {
    next(err);
  }
});

const toggleStateSchema = z.object({
  active: z.boolean(),
});

const updateLandmarkSchema = z
  .object({
    active: z.boolean().optional(),
    deliveryFeeNgn: z.number().int().min(0, 'Delivery fee cannot be negative').max(20000, 'Maximum landmark fee is ₦20,000').optional(),
    stateCode: z.string().trim().min(2).max(4).optional(),
  })
  .refine(
    (d) =>
      d.active !== undefined || d.deliveryFeeNgn !== undefined || d.stateCode !== undefined,
    {
      message: 'Provide "active", "deliveryFeeNgn", or "stateCode" to update',
    }
  );

adminRouter.patch('/locations/states/:code', async (req, res, next) => {
  try {
    const parsed = toggleStateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Boolean "active" field is required' });
      return;
    }
    const states = await setStateActive(req.params.code, parsed.data.active);
    res.json({ states });
  } catch (err) {
    next(err);
  }
});

const createLandmarkSchema = z.object({
  stateCode: z.string().trim().min(2).max(4).optional().default('EN'),
  name: z.string().trim().min(2, 'Landmark name is required').max(90),
  zone: z.string().trim().min(2, 'Zone label is required').max(60),
  deliveryFeeNgn: z
    .number()
    .int()
    .min(0, 'Delivery fee cannot be negative')
    .max(20000, 'Maximum landmark fee is ₦20,000'),
  etaMinutes: z.number().int().min(5).max(180).optional().default(25),
  active: z.boolean().optional().default(true),
});

adminRouter.post('/locations/landmarks', async (req, res, next) => {
  try {
    const parsed = createLandmarkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid landmark details',
      });
      return;
    }
    const landmark = await createLandmark(parsed.data);
    res.status(201).json({ landmark });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/locations/landmarks/:id', async (req, res, next) => {
  try {
    const parsed = updateLandmarkSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid landmark update payload',
      });
      return;
    }
    const landmark = await updateLandmark(req.params.id, parsed.data);
    res.json({ landmark });
  } catch (err) {
    next(err);
  }
});
