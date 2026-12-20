import { findStateByCode, NIGERIAN_STATES, NigerianState } from '../data/locations';
import { getSupabaseAdmin } from '../lib/supabase';

const ACTIVE_STATES_SETTING_KEY = 'active_state_codes';

export interface LandmarkRecord {
  id: string;
  name: string;
  zone: string;
  delivery_fee_ngn: number;
  eta_minutes: number;
  active: number;
}

export async function getActiveStateCodes(): Promise<string[]> {
  const supabase = getSupabaseAdmin();
  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', ACTIVE_STATES_SETTING_KEY)
    .maybeSingle();

  if (data && typeof (data as { value?: string }).value === 'string') {
    try {
      const parsed = JSON.parse((data as { value: string }).value);
      if (Array.isArray(parsed)) {
        return parsed.map((c) => String(c).toUpperCase());
      }
    } catch {
      // Fall back to default Enugu state if setting JSON is malformed
    }
  }

  return ['EN'];
}

export async function getResolvedStates(): Promise<NigerianState[]> {
  const activeCodes = new Set(await getActiveStateCodes());
  return NIGERIAN_STATES.map((state) => {
    const isActive = activeCodes.has(state.code);
    return {
      ...state,
      isActive,
      hubLabel: isActive
        ? state.code === 'EN'
          ? 'Nsukka Hub Active'
          : 'Delivery Active'
        : 'Expanding Soon',
    };
  });
}

export async function setStateActive(
  stateCode: string,
  active: boolean
): Promise<NigerianState[]> {
  const normalized = stateCode.trim().toUpperCase();
  const found = findStateByCode(normalized);
  if (!found) {
    throw new Error(`Unsupported state code: ${stateCode}`);
  }

  const current = new Set(await getActiveStateCodes());
  if (active) {
    current.add(normalized);
  } else {
    current.delete(normalized);
  }

  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from('app_settings').upsert({
    key: ACTIVE_STATES_SETTING_KEY,
    value: JSON.stringify(Array.from(current)),
    updated_at: new Date().toISOString(),
  });

  if (error) throw new Error(error.message);
  return getResolvedStates();
}

export async function listLandmarks(includeInactive = false): Promise<LandmarkRecord[]> {
  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('landmarks')
    .select('*')
    .order('delivery_fee_ngn', { ascending: true })
    .order('name', { ascending: true });

  if (!includeInactive) {
    query = query.eq('active', 1);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as LandmarkRecord[];
}

export async function updateLandmark(
  landmarkId: string,
  patch: { active?: boolean; deliveryFeeNgn?: number }
): Promise<LandmarkRecord> {
  const dbPatch: Record<string, unknown> = {};
  if (patch.active !== undefined) {
    dbPatch.active = patch.active ? 1 : 0;
  }
  if (patch.deliveryFeeNgn !== undefined) {
    dbPatch.delivery_fee_ngn = patch.deliveryFeeNgn;
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('landmarks')
    .update(dbPatch)
    .eq('id', landmarkId)
    .select('*')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) {
    throw new Error('Delivery landmark not found');
  }
  return data as LandmarkRecord;
}

export async function setLandmarkActive(
  landmarkId: string,
  active: boolean
): Promise<LandmarkRecord> {
  return updateLandmark(landmarkId, { active });
}
