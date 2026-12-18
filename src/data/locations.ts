export interface NigerianState {
  code: string;
  name: string;
  isActive: boolean;
  hubLabel: string;
}

export const NIGERIAN_STATES: NigerianState[] = [
  { code: 'AB', name: 'Abia', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'AD', name: 'Adamawa', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'AK', name: 'Akwa Ibom', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'AN', name: 'Anambra', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'BA', name: 'Bauchi', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'BY', name: 'Bayelsa', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'BE', name: 'Benue', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'BO', name: 'Borno', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'CR', name: 'Cross River', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'DE', name: 'Delta', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'EB', name: 'Ebonyi', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'ED', name: 'Edo', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'EK', name: 'Ekiti', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'EN', name: 'Enugu', isActive: true, hubLabel: 'Nsukka Hub Active' },
  { code: 'GO', name: 'Gombe', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'IM', name: 'Imo', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'JI', name: 'Jigawa', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'KD', name: 'Kaduna', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'KN', name: 'Kano', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'KT', name: 'Katsina', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'KE', name: 'Kebbi', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'KO', name: 'Kogi', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'KW', name: 'Kwara', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'LA', name: 'Lagos', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'NA', name: 'Nasarawa', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'NI', name: 'Niger', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'OG', name: 'Ogun', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'ON', name: 'Ondo', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'OS', name: 'Osun', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'OY', name: 'Oyo', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'PL', name: 'Plateau', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'RI', name: 'Rivers', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'SO', name: 'Sokoto', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'TA', name: 'Taraba', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'YO', name: 'Yobe', isActive: false, hubLabel: 'Expanding Soon' },
  { code: 'ZA', name: 'Zamfara', isActive: false, hubLabel: 'Expanding Soon' },
];

export function findStateByCode(code: string): NigerianState | undefined {
  return NIGERIAN_STATES.find((s) => s.code === code.toUpperCase());
}
