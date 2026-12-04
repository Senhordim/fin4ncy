import { and, eq, isNull } from 'drizzle-orm';
import { generateUuidV7, slugify, type CategoryKind } from '@fin4ncy/shared';
import type { DbExecutor } from './client.js';
import { categories, type NewCategory } from './schema.js';

export interface SeedSubcategory {
  name: string;
  systemKey: string;
  icon: string;
  color: string;
}

export interface SeedCategory {
  kind: CategoryKind;
  name: string;
  systemKey: string;
  icon: string;
  color: string;
  subcategories: SeedSubcategory[];
}

export const DEFAULT_CATEGORY_SEED: ReadonlyArray<SeedCategory> = [
  // ---- Despesas (expense) ----
  {
    kind: 'expense',
    name: 'Alimentação',
    systemKey: 'food',
    icon: 'utensils',
    color: '#F97316',
    subcategories: [
      { name: 'Supermercado', systemKey: 'food.groceries', icon: 'shopping-cart', color: '#F97316' },
      { name: 'Restaurantes', systemKey: 'food.restaurants', icon: 'utensils-crossed', color: '#FB923C' },
      { name: 'Delivery', systemKey: 'food.delivery', icon: 'bike', color: '#EA580C' },
      { name: 'Café & Lanches', systemKey: 'food.coffee', icon: 'coffee', color: '#C2410C' },
    ],
  },
  {
    kind: 'expense',
    name: 'Moradia',
    systemKey: 'housing',
    icon: 'home',
    color: '#2563EB',
    subcategories: [
      { name: 'Aluguel / Financiamento', systemKey: 'housing.rent', icon: 'key-round', color: '#2563EB' },
      { name: 'Condomínio', systemKey: 'housing.hoa', icon: 'building-2', color: '#3B82F6' },
      { name: 'Energia / Água / Gás', systemKey: 'housing.utilities', icon: 'zap', color: '#1D4ED8' },
      { name: 'Internet & Telefonia', systemKey: 'housing.internet', icon: 'wifi', color: '#60A5FA' },
      { name: 'Manutenção', systemKey: 'housing.maintenance', icon: 'wrench', color: '#1E40AF' },
    ],
  },
  {
    kind: 'expense',
    name: 'Transporte',
    systemKey: 'transport',
    icon: 'car',
    color: '#0EA5E9',
    subcategories: [
      { name: 'Combustível', systemKey: 'transport.fuel', icon: 'fuel', color: '#0EA5E9' },
      { name: 'Apps de Mobilidade', systemKey: 'transport.rideshare', icon: 'car-taxi-front', color: '#38BDF8' },
      { name: 'Transporte Público', systemKey: 'transport.public', icon: 'bus', color: '#0284C7' },
      { name: 'Estacionamento & Pedágio', systemKey: 'transport.parking', icon: 'parking-circle', color: '#0369A1' },
      { name: 'Manutenção & Seguro', systemKey: 'transport.maintenance', icon: 'shield-check', color: '#075985' },
    ],
  },
  {
    kind: 'expense',
    name: 'Saúde',
    systemKey: 'health',
    icon: 'heart-pulse',
    color: '#EF4444',
    subcategories: [
      { name: 'Farmácia', systemKey: 'health.pharmacy', icon: 'pill', color: '#EF4444' },
      { name: 'Consultas & Exames', systemKey: 'health.medical', icon: 'stethoscope', color: '#F87171' },
      { name: 'Plano de Saúde', systemKey: 'health.insurance', icon: 'shield-plus', color: '#DC2626' },
      { name: 'Academia & Bem-estar', systemKey: 'health.fitness', icon: 'dumbbell', color: '#B91C1C' },
    ],
  },
  {
    kind: 'expense',
    name: 'Lazer & Entretenimento',
    systemKey: 'leisure',
    icon: 'gamepad-2',
    color: '#8B5CF6',
    subcategories: [
      { name: 'Streaming & Assinaturas', systemKey: 'leisure.subscriptions', icon: 'tv', color: '#8B5CF6' },
      { name: 'Cinema & Eventos', systemKey: 'leisure.events', icon: 'ticket', color: '#A78BFA' },
      { name: 'Viagens', systemKey: 'leisure.travel', icon: 'plane', color: '#7C3AED' },
      { name: 'Hobbies', systemKey: 'leisure.hobbies', icon: 'sparkles', color: '#6D28D9' },
    ],
  },
  {
    kind: 'expense',
    name: 'Compras & Pessoal',
    systemKey: 'shopping',
    icon: 'shopping-bag',
    color: '#EC4899',
    subcategories: [
      { name: 'Vestuário', systemKey: 'shopping.clothing', icon: 'shirt', color: '#EC4899' },
      { name: 'Eletrônicos', systemKey: 'shopping.electronics', icon: 'smartphone', color: '#F472B6' },
      { name: 'Casa & Decoração', systemKey: 'shopping.home', icon: 'lamp', color: '#DB2777' },
      { name: 'Cuidados Pessoais', systemKey: 'shopping.personal_care', icon: 'scissors', color: '#BE185D' },
    ],
  },
  {
    kind: 'expense',
    name: 'Educação',
    systemKey: 'education',
    icon: 'graduation-cap',
    color: '#6366F1',
    subcategories: [
      { name: 'Cursos & Faculdades', systemKey: 'education.courses', icon: 'book-open', color: '#6366F1' },
      { name: 'Livros', systemKey: 'education.books', icon: 'library', color: '#818CF8' },
    ],
  },
  {
    kind: 'expense',
    name: 'Serviços Financeiros',
    systemKey: 'finance',
    icon: 'landmark',
    color: '#64748B',
    subcategories: [
      { name: 'Tarifas & Juros', systemKey: 'finance.fees', icon: 'percent', color: '#64748B' },
      { name: 'Impostos', systemKey: 'finance.taxes', icon: 'receipt', color: '#475569' },
      { name: 'Seguros', systemKey: 'finance.insurance', icon: 'shield', color: '#334155' },
    ],
  },
  {
    kind: 'expense',
    name: 'Família & Pets',
    systemKey: 'family',
    icon: 'paw-print',
    color: '#14B8A6',
    subcategories: [
      { name: 'Pets', systemKey: 'family.pets', icon: 'dog', color: '#14B8A6' },
      { name: 'Presentes & Doações', systemKey: 'family.gifts', icon: 'gift', color: '#0D9488' },
    ],
  },
  {
    kind: 'expense',
    name: 'Outros',
    systemKey: 'other_expense',
    icon: 'circle-ellipsis',
    color: '#94A3B8',
    subcategories: [
      {
        name: 'Não Categorizado',
        systemKey: 'other_expense.uncategorized',
        icon: 'help-circle',
        color: '#94A3B8',
      },
    ],
  },

  // ---- Receitas (income) ----
  {
    kind: 'income',
    name: 'Salário & Trabalho',
    systemKey: 'salary',
    icon: 'briefcase',
    color: '#10B981',
    subcategories: [
      { name: 'Salário Mensal', systemKey: 'salary.paycheck', icon: 'banknote', color: '#10B981' },
      { name: 'Freelance / Projetos', systemKey: 'salary.freelance', icon: 'laptop', color: '#34D399' },
      { name: 'Bônus & 13º', systemKey: 'salary.bonus', icon: 'award', color: '#059669' },
    ],
  },
  {
    kind: 'income',
    name: 'Rendimentos',
    systemKey: 'investments',
    icon: 'trending-up',
    color: '#22C55E',
    subcategories: [
      { name: 'Dividendos & JCP', systemKey: 'investments.dividends', icon: 'coins', color: '#22C55E' },
      { name: 'Renda Fixa / Juros', systemKey: 'investments.interest', icon: 'piggy-bank', color: '#16A34A' },
    ],
  },
  {
    kind: 'income',
    name: 'Outras Receitas',
    systemKey: 'other_income',
    icon: 'plus-circle',
    color: '#84CC16',
    subcategories: [
      { name: 'Reembolsos', systemKey: 'other_income.reimbursements', icon: 'rotate-ccw', color: '#84CC16' },
      { name: 'Vendas', systemKey: 'other_income.sales', icon: 'tag', color: '#65A30D' },
      { name: 'Cashback', systemKey: 'other_income.cashback', icon: 'sparkles', color: '#4D7C0F' },
    ],
  },
];

/**
 * Clones the default pt-BR category taxonomy into a user's namespace (level 1 + level 2).
 * Idempotent: skips rows whose (user_id, kind, slug) already exist.
 */
export async function seedDefaultCategoriesForUser(
  tx: DbExecutor,
  userId: string,
): Promise<{ parentsCreated: number; subcategoriesCreated: number }> {
  const parentRows: NewCategory[] = [];

  let parentOrder = 0;
  for (const cat of DEFAULT_CATEGORY_SEED) {
    parentOrder += 10;
    parentRows.push({
      id: generateUuidV7(),
      userId,
      parentId: null,
      level: 1,
      kind: cat.kind,
      name: cat.name,
      slug: slugify(cat.name),
      systemKey: cat.systemKey,
      icon: cat.icon,
      color: cat.color,
      sortOrder: parentOrder,
      isSystem: true,
      isArchived: false,
    });
  }

  const insertedParents = await tx
    .insert(categories)
    .values(parentRows)
    .onConflictDoNothing()
    .returning({ id: categories.id });

  const existingParents = await tx
    .select({
      id: categories.id,
      kind: categories.kind,
      slug: categories.slug,
      systemKey: categories.systemKey,
    })
    .from(categories)
    .where(
      and(
        eq(categories.userId, userId),
        eq(categories.level, 1),
        isNull(categories.deletedAt),
      ),
    );

  const parentIdByKey = new Map<string, string>();
  for (const row of existingParents) {
    if (row.systemKey) {
      parentIdByKey.set(row.systemKey, row.id);
    }
    parentIdByKey.set(`${row.kind}:${row.slug}`, row.id);
  }

  const subRows: NewCategory[] = [];
  for (const cat of DEFAULT_CATEGORY_SEED) {
    const parentId =
      parentIdByKey.get(cat.systemKey) ?? parentIdByKey.get(`${cat.kind}:${slugify(cat.name)}`);
    if (!parentId) continue;

    let subOrder = 0;
    for (const sub of cat.subcategories) {
      subOrder += 10;
      subRows.push({
        id: generateUuidV7(),
        userId,
        parentId,
        level: 2,
        kind: cat.kind,
        name: sub.name,
        slug: `${slugify(cat.name)}-${slugify(sub.name)}`,
        systemKey: sub.systemKey,
        icon: sub.icon,
        color: sub.color,
        sortOrder: subOrder,
        isSystem: true,
        isArchived: false,
      });
    }
  }

  const insertedSubs =
    subRows.length > 0
      ? await tx
          .insert(categories)
          .values(subRows)
          .onConflictDoNothing()
          .returning({ id: categories.id })
      : [];

  return {
    parentsCreated: insertedParents.length,
    subcategoriesCreated: insertedSubs.length,
  };
}
