import type {
  ItemGroup,
  ListFilters,
  ListItem,
  ListMetrics,
  ParticipantBalance,
  ParticipantPaymentRule,
  SettlementTransfer,
  TeamListState,
} from '../types';

export function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function itemLineTotal(item: ListItem, enableUnits: boolean): number {
  const units = enableUnits ? Math.max(0, item.units) : 1;
  return units * Math.max(0, item.unitPrice);
}

export function getParticipantRule(
  name: string,
  paymentRules: Record<string, ParticipantPaymentRule> | undefined,
): ParticipantPaymentRule {
  if (!paymentRules) return { mode: 'equal' };
  const direct = paymentRules[name];
  if (direct) return direct;
  const targetKey = normalizeSearch(name);
  for (const [k, v] of Object.entries(paymentRules)) {
    if (normalizeSearch(k) === targetKey) return v;
  }
  return { mode: 'equal' };
}

export interface ComputedShares {
  namedShares: Map<string, number>;
  unnamedShare: number;
  baseShare: number;
  adjustedNote: string | null;
}

/**
 * Splits `total` across named participants (respecting equal/exempt/extra/fixed rules)
 * plus `unnamedAttendees` (who always pay the equal base share).
 * Guarantees exact sum(namedShares) + unnamedAttendees * unnamedShare === total
 * unless every single attendee is marked exempt.
 */
export function computeSharesForTotal(
  total: number,
  participants: string[],
  unnamedAttendees: number,
  paymentRules: Record<string, ParticipantPaymentRule> | undefined,
): ComputedShares {
  const namedShares = new Map<string, number>();
  for (const name of participants) namedShares.set(name, 0);

  if (total <= 0) {
    return { namedShares, unnamedShare: 0, baseShare: 0, adjustedNote: null };
  }

  let fixedSum = 0;
  let extraSum = 0;
  let baseCount = Math.max(0, unnamedAttendees);
  const rulesByName = new Map<string, ParticipantPaymentRule>();

  for (const name of participants) {
    const rule = getParticipantRule(name, paymentRules);
    rulesByName.set(name, rule);
    if (rule.mode === 'exempt') continue;
    if (rule.mode === 'fixed') {
      fixedSum += Math.max(0, rule.amount ?? 0);
    } else if (rule.mode === 'extra') {
      extraSum += Math.max(0, rule.amount ?? 0);
      baseCount += 1;
    } else {
      baseCount += 1;
    }
  }

  const fixedPlusExtra = fixedSum + extraSum;

  // Case 1: Fixed + extra overrides exceed total -> scale them proportionally so total matches.
  if (fixedPlusExtra > total + 0.0001) {
    const scale = total / fixedPlusExtra;
    for (const name of participants) {
      const rule = rulesByName.get(name)!;
      if (rule.mode === 'fixed' || rule.mode === 'extra') {
        namedShares.set(name, Math.max(0, rule.amount ?? 0) * scale);
      } else {
        namedShares.set(name, 0);
      }
    }
    return {
      namedShares,
      unnamedShare: 0,
      baseShare: 0,
      adjustedNote:
        'Las cuotas fijas o extras superan el gasto actual; se han ajustado proporcionalmente al total.',
    };
  }

  // Case 2: Standard split with at least one equal/extra/unnamed attendee.
  if (baseCount > 0) {
    const baseShare = (total - fixedPlusExtra) / baseCount;
    for (const name of participants) {
      const rule = rulesByName.get(name)!;
      if (rule.mode === 'exempt') {
        namedShares.set(name, 0);
      } else if (rule.mode === 'fixed') {
        namedShares.set(name, Math.max(0, rule.amount ?? 0));
      } else if (rule.mode === 'extra') {
        namedShares.set(name, baseShare + Math.max(0, rule.amount ?? 0));
      } else {
        namedShares.set(name, baseShare);
      }
    }
    return { namedShares, unnamedShare: baseShare, baseShare, adjustedNote: null };
  }

  // Case 3: No equal/extra/unnamed attendees (everyone is exempt or fixed).
  if (fixedSum > 0) {
    const scale = total / fixedSum;
    for (const name of participants) {
      const rule = rulesByName.get(name)!;
      if (rule.mode === 'fixed') {
        namedShares.set(name, Math.max(0, rule.amount ?? 0) * scale);
      }
    }
    return {
      namedShares,
      unnamedShare: 0,
      baseShare: 0,
      adjustedNote:
        'Todas las personas con cuota tienen cantidad fija; se ha ajustado al gasto total.',
    };
  }

  return {
    namedShares,
    unnamedShare: 0,
    baseShare: 0,
    adjustedNote:
      'Todos los asistentes están marcados como «No paga»; cambia al menos a una persona para repartir el gasto.',
  };
}

export function filterItems(items: ListItem[], filters: ListFilters): ListItem[] {
  const groupQuery = normalizeSearch(filters.group);
  const assignedQuery = normalizeSearch(filters.assignedTo);
  const searchQuery = normalizeSearch(filters.search);

  return items.filter((item) => {
    if (groupQuery) {
      const effectiveGroup = item.group.trim() || 'General';
      if (normalizeSearch(effectiveGroup) !== groupQuery) return false;
    }
    if (filters.status === 'pending' && item.done) return false;
    if (filters.status === 'done' && !item.done) return false;
    if (assignedQuery) {
      if (normalizeSearch(item.assignedTo) !== assignedQuery) return false;
    }
    if (searchQuery) {
      const haystack = normalizeSearch(
        `${item.name} ${item.group} ${item.assignedTo} ${item.note}`,
      );
      if (!haystack.includes(searchQuery)) return false;
    }
    return true;
  });
}

const UNNAMED_LABEL = 'Asistente sin nombre';

/**
 * Computes a minimal list of suggested transfers (e.g. Bizum) so every attendee
 * settles fairly against those who advanced money.
 */
export function computeSettlementTransfers(
  balances: ParticipantBalance[],
  unnamedAttendees: number,
  unnamedFairShare: number,
): SettlementTransfer[] {
  const EPS = 0.01;
  const creditors = balances
    .filter((b) => b.balance > EPS)
    .map((b) => ({ name: b.name, remaining: b.balance }))
    .sort((a, b) => b.remaining - a.remaining);

  const debtors: Array<{ name: string; remaining: number }> = balances
    .filter((b) => b.balance < -EPS)
    .map((b) => ({ name: b.name, remaining: Math.abs(b.balance) }))
    .sort((a, b) => b.remaining - a.remaining);

  if (unnamedAttendees > 0 && unnamedFairShare > EPS) {
    for (let i = 0; i < unnamedAttendees; i++) {
      debtors.push({ name: UNNAMED_LABEL, remaining: unnamedFairShare });
    }
  }

  const rawTransfers: SettlementTransfer[] = [];
  let di = 0;
  let ci = 0;

  while (di < debtors.length && ci < creditors.length) {
    const debtor = debtors[di]!;
    const creditor = creditors[ci]!;
    const amount = Math.min(debtor.remaining, creditor.remaining);
    const rounded = Math.round(amount * 100) / 100;

    if (rounded >= EPS) {
      rawTransfers.push({
        from: debtor.name,
        to: creditor.name,
        amount: rounded,
      });
    }

    debtor.remaining -= amount;
    creditor.remaining -= amount;
    if (debtor.remaining <= EPS) di += 1;
    if (creditor.remaining <= EPS) ci += 1;
  }

  // Merge identical (from, to, amount) transfers for cleaner display of unnamed attendees.
  const merged = new Map<string, SettlementTransfer>();
  for (const t of rawTransfers) {
    const key = `${t.from}|${t.to}|${t.amount.toFixed(2)}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count = (existing.count ?? 1) + 1;
    } else {
      merged.set(key, { ...t, count: 1 });
    }
  }

  return Array.from(merged.values());
}

export function computeListMetrics(state: TeamListState, filters: ListFilters): ListMetrics {
  const totalItems = state.items.length;
  const doneItems = state.items.filter((i) => i.done).length;
  const progressPercent = totalItems > 0 ? Math.round((doneItems / totalItems) * 100) : 0;

  let totalCost = 0;
  let purchasedCost = 0;
  let attributedPaidCost = 0;

  const organizerKeys = new Set(state.organizers.map((o) => normalizeSearch(o)));
  const participantKeys = new Set(state.participants.map((p) => normalizeSearch(p)));

  const groupNamesSet = new Set<string>();
  const groupCounts: Record<string, number> = {};
  for (const item of state.items) {
    const cost = state.features.enableBudget ? itemLineTotal(item, state.features.enableUnits) : 0;
    totalCost += cost;
    if (item.done) {
      purchasedCost += cost;
      const assignedKey = normalizeSearch(item.assignedTo);
      if (assignedKey && participantKeys.has(assignedKey)) {
        attributedPaidCost += cost;
      }
    }
    const gName = item.group.trim() || 'General';
    groupNamesSet.add(gName);
    groupCounts[gName] = (groupCounts[gName] ?? 0) + 1;
  }

  const unassignedPaidCost = Math.max(0, purchasedCost - attributedPaidCost);

  const budget = state.features.enableBudget ? Math.max(0, state.budget) : 0;
  const budgetRemaining = budget - totalCost;
  const budgetUsedPercent = budget > 0 ? Math.min(100, Math.round((totalCost / budget) * 100)) : 0;

  const effectiveAttendees = state.features.enableParticipants
    ? Math.max(state.totalAttendees, state.participants.length)
    : 0;
  const unnamedAttendees = state.features.enableParticipants
    ? Math.max(0, effectiveAttendees - state.participants.length)
    : 0;
  const organizerCount = state.features.enableParticipants
    ? state.participants.filter((p) => organizerKeys.has(normalizeSearch(p))).length
    : 0;

  const paidShares = computeSharesForTotal(
    attributedPaidCost,
    state.features.enableParticipants ? state.participants : [],
    unnamedAttendees,
    state.paymentRules,
  );
  const projectedShares = computeSharesForTotal(
    totalCost,
    state.features.enableParticipants ? state.participants : [],
    unnamedAttendees,
    state.paymentRules,
  );

  const costPerParticipant =
    effectiveAttendees > 0 ? projectedShares.baseShare || totalCost / effectiveAttendees : 0;

  const balances: ParticipantBalance[] = state.features.enableParticipants
    ? state.participants.map((name) => {
        const key = normalizeSearch(name);
        let assignedCount = 0;
        let doneCount = 0;
        let paidTotal = 0;

        for (const item of state.items) {
          if (normalizeSearch(item.assignedTo) !== key) continue;
          assignedCount += 1;
          if (item.done) {
            doneCount += 1;
            paidTotal += state.features.enableBudget
              ? itemLineTotal(item, state.features.enableUnits)
              : 0;
          }
        }

        const fairShare = paidShares.namedShares.get(name) ?? 0;
        const projectedShare = projectedShares.namedShares.get(name) ?? 0;

        return {
          name,
          isOrganizer: organizerKeys.has(key),
          paymentRule: getParticipantRule(name, state.paymentRules),
          assignedCount,
          doneCount,
          paidTotal,
          fairShare,
          projectedShare,
          balance: paidTotal - fairShare,
        };
      })
    : [];

  const transfers =
    state.features.enableBudget && state.features.enableParticipants && effectiveAttendees > 0
      ? computeSettlementTransfers(balances, unnamedAttendees, paidShares.unnamedShare)
      : [];

  // Group filtered items preserving insertion order
  const filtered = filterItems(state.items, filters);
  const groupMap = new Map<string, ItemGroup>();

  for (const item of filtered) {
    const gName = item.group.trim() || 'General';
    let grp = groupMap.get(gName);
    if (!grp) {
      grp = { name: gName, items: [], totalCost: 0, doneCount: 0 };
      groupMap.set(gName, grp);
    }
    grp.items.push(item);
    if (state.features.enableBudget) {
      grp.totalCost += itemLineTotal(item, state.features.enableUnits);
    }
    if (item.done) grp.doneCount += 1;
  }

  return {
    totalItems,
    doneItems,
    progressPercent,
    totalCost,
    purchasedCost,
    attributedPaidCost,
    unassignedPaidCost,
    budget,
    budgetRemaining,
    budgetUsedPercent,
    effectiveAttendees,
    organizerCount,
    unnamedAttendees,
    basePaidShare: paidShares.baseShare,
    baseProjectedShare: projectedShares.baseShare,
    costPerParticipant,
    rulesAdjustedNote: paidShares.adjustedNote ?? projectedShares.adjustedNote,
    groups: Array.from(groupMap.values()),
    uniqueGroups: Array.from(groupNamesSet),
    groupCounts,
    balances,
    transfers,
  };
}
