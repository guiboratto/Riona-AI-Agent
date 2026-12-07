/**
 * Apartment Configuration for Riona AI Agent
 * Real estate pivot: drive Instagram users to DM for apartment viewings
 * Persona: former resident sharing insider info naturally
 */

export interface ApartmentConfig {
  id: string;
  title: string;
  complex: string;
  district: string;
  address: string;
  rooms: number;
  area: number; // м²
  floor: string;
  price: number; // грн/місяць
  currency: string;
  utilities: number; // approximate utilities cost
  commission: boolean; // false = без комісії
  features: string[];
  metro: string;
  walkTimeMetro: number; // minutes
  description: string;
  contactWhatsApp: string; // wa.me/... link
  contactTelegram?: string;
  agentName?: string; // for reference, not for direct promotion
  availability: 'available' | 'rented' | 'reserved';
  // Persona-specific fields
  persona: {
    role: 'former_resident' | 'neighbor' | 'friend_of_owner';
    livedThere: boolean;
    timeframe: string; // e.g., "рік тому", "щойно переїхала"
    vibe: string; // e.g., "затишне, тихе, сусіди нормальні"
    insiderTips: string[]; // e.g., ["ліфт не глючить", "у підвалі сухо"]
  };
}

export const APARTMENT_CONFIG: ApartmentConfig = {
  id: 'apt-kyiv-venetsia-001',
  title: '2-кімнатна, ЖК «Київська Венеція», 76 м²',
  complex: 'ЖК «Київська Венеція»',
  district: 'Дарницький район',
  address: 'проспект Миру / вул. Бориспільська (ЖК Київська Венеція)',
  rooms: 2,
  area: 76,
  floor: '—', // буде уточнено
  price: 20000,
  currency: 'UAH',
  utilities: 3000, // орієнтовно + комунальні
  commission: false, // без комісії
  features: [
    '2 кладові',
    'засклений балкон',
    'мебльована (можна заїхати й жити)',
    'автономний ліфт',
    'укриття в будинку',
    'централізоване опалення',
    'без комісії'
  ],
  metro: 'Лівобережна / Дарниця',
  walkTimeMetro: 10, // орієнтовно
  description: 'Світла, тепла, два великі кладові, балкон засклений — можна заїхати й жити одразу. Тихий двір, сусіди адекватні.',
  contactWhatsApp: 'wa.me/380672307807',
  contactTelegram: '@Ivanna_Kryachko', // якщо є
  agentName: 'Ivanna Kryachko',
  availability: 'available',
  persona: {
    role: 'former_resident',
    livedThere: true,
    timeframe: 'жила там рік назад',
    vibe: 'затишне, тихе, сусіди нормальні, ліфт не глючить, у підвалі сухе',
    insiderTips: [
      'ліфт автономний — навіть якщо світла немає, працює',
      'укриття в самому будинку, не треба бігати дворем',
      'дві кладові — це редкість, все вмивається',
      'балкон засклений — зимова зона безкоштовно',
      'меблі залишилися, власник не проти',
      'паркування у дворі вільне, охорона є'
    ]
  }
};

export function getApartmentContext(): string {
  const a = APARTMENT_CONFIG;
  return `
APARTMENT CONTEXT (для AI — не виводити прямо, використовувати природно):
- Комплекс: ${a.complex}
- Район: ${a.district}
- Кімнат: ${a.rooms}, площа: ${a.area} м²
- Ціна: ${a.price.toLocaleString()} ${a.currency}/міс + ~${a.utilities} ${a.currency} комунальні
- Комісія: ${a.commission ? 'є' : 'БЕЗ КОМІСІЇ'}
- Особливості: ${a.features.join(', ')}
- Метро: ${a.metro} (${a.walkTimeMetro} хв пішки)
- Контакт для перегляду: ${a.contactWhatsApp} (WhatsApp)
- Персона: ${a.persona.role}, ${a.persona.timeframe}
- Вайб: ${a.persona.vibe}
- Інсайди: ${a.persona.insiderTips.join('; ')}
`.trim();
}

export function getApartmentCTA(): string {
  const a = APARTMENT_CONFIG;
  return `💬 Хочеш подивитися? Пиши в WhatsApp ${a.contactWhatsApp} — домовимось на перегляд.`;
}