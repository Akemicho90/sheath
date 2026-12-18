import { getSupabaseAdmin } from '../lib/supabase';

export interface ProductVariantRow {
  id: string;
  product_id: string;
  sku: string;
  label: string;
  attribute_detail: string;
  price_ngn: number;
  stock_qty: number;
  is_available: number;
  sort_order: number;
}

export interface ProductRow {
  id: string;
  slug: string;
  name: string;
  subtitle: string;
  category: string;
  price_ngn: number;
  nominal_width_mm: string;
  material: string;
  pack_count: string;
  clinical_summary: string;
  usage_notes: string;
  packaging_assurance: string;
  accent_tone: string;
  stock_qty: number;
  is_featured: number;
  is_available: number;
}

export async function listProductsWithVariants(includeUnavailable = false) {
  const supabase = getSupabaseAdmin();

  let productQuery = supabase
    .from('products')
    .select('*')
    .order('is_featured', { ascending: false })
    .order('name', { ascending: true });

  if (!includeUnavailable) {
    productQuery = productQuery.eq('is_available', 1);
  }

  const [{ data: products, error: prodErr }, { data: variants, error: varErr }] =
    await Promise.all([
      productQuery,
      supabase
        .from('product_variants')
        .select('*')
        .order('sort_order', { ascending: true })
        .order('price_ngn', { ascending: true }),
    ]);

  if (prodErr) throw new Error(prodErr.message);
  if (varErr) throw new Error(varErr.message);

  const productRows = (products ?? []) as ProductRow[];
  const variantRows = (variants ?? []) as ProductVariantRow[];

  const byProduct = new Map<string, Array<ProductVariantRow & { isAvailable: boolean }>>();
  for (const v of variantRows) {
    const list = byProduct.get(v.product_id) ?? [];
    list.push({
      ...v,
      isAvailable: Boolean(v.is_available) && v.stock_qty > 0,
    });
    byProduct.set(v.product_id, list);
  }

  return productRows.map((p) => {
    const productVariants = byProduct.get(p.id) ?? [];
    return {
      ...p,
      isAvailable: Boolean(p.is_available) && p.stock_qty > 0,
      variants: productVariants,
    };
  });
}

export async function getProductWithVariants(idOrSlug: string) {
  const supabase = getSupabaseAdmin();

  let { data: product, error } = await supabase
    .from('products')
    .select('*')
    .eq('id', idOrSlug)
    .maybeSingle();

  if (error) throw new Error(error.message);

  if (!product) {
    const bySlug = await supabase
      .from('products')
      .select('*')
      .eq('slug', idOrSlug)
      .maybeSingle();
    if (bySlug.error) throw new Error(bySlug.error.message);
    product = bySlug.data;
  }

  if (!product) return null;

  const prod = product as ProductRow;
  const { data: variants, error: varErr } = await supabase
    .from('product_variants')
    .select('*')
    .eq('product_id', prod.id)
    .order('sort_order', { ascending: true })
    .order('price_ngn', { ascending: true });

  if (varErr) throw new Error(varErr.message);

  return {
    ...prod,
    isAvailable: Boolean(prod.is_available) && prod.stock_qty > 0,
    variants: ((variants ?? []) as ProductVariantRow[]).map((v) => ({
      ...v,
      isAvailable: Boolean(v.is_available) && v.stock_qty > 0,
    })),
  };
}
