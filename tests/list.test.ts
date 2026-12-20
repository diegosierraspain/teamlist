import { describe, expect, it } from 'vitest';
import {
  computeListMetrics,
  computeSettlementTransfers,
  computeSharesForTotal,
  filterItems,
} from '../src/engine/list';
import {
  exportListToCsv,
  formatSettlementRecap,
  formatWhatsAppSummary,
  sanitizeCsvCell,
} from '../src/engine/export';
import { LIST_TEMPLATES, cloneListState } from '../src/engine/templates';
import { fmtDateShort } from '../src/ui/format';
import type { ListFilters } from '../src/types';

const ALL_FILTERS: ListFilters = { group: '', status: 'all', assignedTo: '', search: '' };

describe('TeamList metrics & X attendees / Y organizers settlement engine', () => {
  it('computes totals, unnamed attendees fair share, zero-sum balances, and Bizum transfers', () => {
    const state = cloneListState(LIST_TEMPLATES[0]!.state);
    // Default template: 8 totalAttendees (4 named, 4 unnamed), 2 organizers (Ana, Lucía)
    // Purchased: Ana = 4 * 7.5 = 30, Lucía = 1 * 86 = 86 => attributedPaidCost = 116
    // Fair share across 8 attendees = 14.50 each
    const m = computeListMetrics(state, ALL_FILTERS);
    expect(m.totalItems).toBe(5);
    expect(m.doneItems).toBe(2);
    expect(m.progressPercent).toBe(40);
    expect(m.effectiveAttendees).toBe(8);
    expect(m.organizerCount).toBe(2);
    expect(m.unnamedAttendees).toBe(4);
    expect(m.purchasedCost).toBeCloseTo(116, 4);
    expect(m.attributedPaidCost).toBeCloseTo(116, 4);
    expect(m.unassignedPaidCost).toBeCloseTo(0, 4);
    expect(m.totalCost).toBeCloseTo(30 + 8.8 + 86 + 19.5 + 11, 4);
    expect(m.costPerParticipant).toBeCloseTo(m.totalCost / 8, 4);

    // Zero-sum across named + unnamed attendees
    const namedSum = m.balances.reduce((acc, b) => acc + b.balance, 0);
    const unnamedSum = m.unnamedAttendees * -(m.attributedPaidCost / m.effectiveAttendees);
    expect(namedSum + unnamedSum).toBeCloseTo(0, 6);

    const lucia = m.balances.find((b) => b.name === 'Lucía')!;
    expect(lucia.isOrganizer).toBe(true);
    expect(lucia.paidTotal).toBeCloseTo(86, 4);
    expect(lucia.fairShare).toBeCloseTo(14.5, 4);
    expect(lucia.balance).toBeCloseTo(71.5, 4);

    const carlos = m.balances.find((b) => b.name === 'Carlos')!;
    expect(carlos.isOrganizer).toBe(false);
    expect(carlos.balance).toBeCloseTo(-14.5, 4);

    // Transfers settle total positive balance exactly
    const transferSum = m.transfers.reduce((acc, t) => acc + t.amount * (t.count ?? 1), 0);
    expect(transferSum).toBeCloseTo(71.5 + 15.5, 2);
  });

  it('tracks unassigned completed costs separately without distorting fair share', () => {
    const state = cloneListState(LIST_TEMPLATES[0]!.state);
    state.items.push({
      id: 'extra-unassigned',
      group: 'Otros',
      name: 'Carbón',
      units: 1,
      unitPrice: 12,
      done: true,
      assignedTo: '',
      note: '',
    });
    const m = computeListMetrics(state, ALL_FILTERS);
    expect(m.purchasedCost).toBeCloseTo(128, 4);
    expect(m.attributedPaidCost).toBeCloseTo(116, 4);
    expect(m.unassignedPaidCost).toBeCloseTo(12, 4);
  });

  it('zeroes costs cleanly when budget feature is disabled', () => {
    const state = cloneListState(LIST_TEMPLATES[2]!.state); // Checklist sin gastos
    const m = computeListMetrics(state, ALL_FILTERS);
    expect(m.totalCost).toBe(0);
    expect(m.purchasedCost).toBe(0);
    expect(m.costPerParticipant).toBe(0);
    expect(m.transfers).toHaveLength(0);
    expect(m.progressPercent).toBe(33);
  });

  it('supports exempt, extra, and fixed per-person payment rules with zero-sum settlement', () => {
    const state = cloneListState(LIST_TEMPLATES[0]!.state);
    // Purchased: Ana = 30, Lucía = 86 => total = 116; 4 named + 4 unnamed = 8
    // Carlos: exempt (0 €), Ana: +14 € extra, Marc: fixed 10 €
    // Remaining base = 116 - 14 - 10 = 92 across 6 base people (Ana, Lucía, 4 unnamed) => 15.3333...
    state.paymentRules = {
      Carlos: { mode: 'exempt', reason: 'Cumpleañero' },
      Ana: { mode: 'extra', amount: 14, reason: 'Asume extra' },
      Marc: { mode: 'fixed', amount: 10, reason: 'Solo comida' },
    };

    const m = computeListMetrics(state, ALL_FILTERS);
    expect(m.rulesAdjustedNote).toBeNull();
    expect(m.basePaidShare).toBeCloseTo(92 / 6, 4);

    const carlos = m.balances.find((b) => b.name === 'Carlos')!;
    const ana = m.balances.find((b) => b.name === 'Ana')!;
    const marc = m.balances.find((b) => b.name === 'Marc')!;
    expect(carlos.fairShare).toBe(0);
    expect(ana.fairShare).toBeCloseTo(92 / 6 + 14, 4);
    expect(marc.fairShare).toBeCloseTo(10, 4);

    const namedSum = m.balances.reduce((acc, b) => acc + b.balance, 0);
    const unnamedSum = m.unnamedAttendees * -m.basePaidShare;
    expect(namedSum + unnamedSum).toBeCloseTo(0, 6);

    const recap = formatSettlementRecap(state);
    expect(recap).toContain('*Resumen de pagos');
    expect(recap).toContain('Carlos: No paga (Cumpleañero)');
    expect(recap).toContain('Ana: Asume +14,00 € extra');
    expect(recap).toContain('Marc: Cuota fija 10,00 €');
    expect(recap).toContain('*Quién paga a quién:*');
  });

  it('scales fixed/extra overrides proportionally when they exceed total cost', () => {
    const shares = computeSharesForTotal(100, ['Ana', 'Carlos'], 0, {
      Ana: { mode: 'fixed', amount: 120 },
      Carlos: { mode: 'extra', amount: 80 },
    });
    expect(shares.adjustedNote).toBeTruthy();
    expect(shares.namedShares.get('Ana')).toBeCloseTo(60, 4);
    expect(shares.namedShares.get('Carlos')).toBeCloseTo(40, 4);
    expect(shares.unnamedShare).toBe(0);
  });

  it('warns cleanly when all attendees are exempt', () => {
    const shares = computeSharesForTotal(50, ['Ana'], 0, {
      Ana: { mode: 'exempt' },
    });
    expect(shares.adjustedNote).toBeTruthy();
    expect(shares.namedShares.get('Ana')).toBe(0);
  });

  it('merges identical unnamed attendee transfers cleanly', () => {
    const transfers = computeSettlementTransfers(
      [
        {
          name: 'Ana',
          isOrganizer: true,
          paymentRule: { mode: 'equal' },
          assignedCount: 1,
          doneCount: 1,
          paidTotal: 40,
          fairShare: 10,
          projectedShare: 10,
          balance: 30,
        },
      ],
      3,
      10,
    );
    expect(transfers).toHaveLength(1);
    expect(transfers[0]).toEqual({
      from: 'Asistente sin nombre',
      to: 'Ana',
      amount: 10,
      count: 3,
    });
  });

  it('formats short Spanish dates cleanly', () => {
    expect(fmtDateShort('2026-12-20')).toMatch(/20.*dic/i);
    expect(fmtDateShort('')).toBe('');
  });

  it('filters by group, status, assignedTo, and accent-insensitive search', () => {
    const state = cloneListState(LIST_TEMPLATES[0]!.state);
    expect(filterItems(state.items, { ...ALL_FILTERS, group: 'Bebidas' })).toHaveLength(2);
    expect(filterItems(state.items, { ...ALL_FILTERS, status: 'done' })).toHaveLength(2);
    expect(filterItems(state.items, { ...ALL_FILTERS, assignedTo: 'Ana' })).toHaveLength(2);
    expect(filterItems(state.items, { ...ALL_FILTERS, search: 'lucia' })).toHaveLength(1);
    expect(filterItems(state.items, { ...ALL_FILTERS, search: 'alergias' })).toHaveLength(1);
  });
});

describe('CSV & WhatsApp safe exporters', () => {
  it('neutralizes CSV formula injection and prepends UTF-8 BOM', () => {
    expect(sanitizeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(sanitizeCsvCell('-1+2')).toBe("'-1+2");
    expect(sanitizeCsvCell('@evil')).toBe("'@evil");
    expect(sanitizeCsvCell('Normal, texto')).toBe('"Normal, texto"');

    const state = cloneListState(LIST_TEMPLATES[0]!.state);
    state.items[0]!.name = '=HYPERLINK("http://evil")';
    const csv = exportListToCsv(state);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });

  it('formats clean WhatsApp summary with attendees, organizers, maps link, and transfers', () => {
    const state = cloneListState(LIST_TEMPLATES[0]!.state);
    state.location = 'Parque Central';
    state.locationPlace = { label: 'Parque Central', lat: 40.4168, lon: -3.7038 };
    const txt = formatWhatsAppSummary(state, 'https://example.test/#s=demo');
    expect(txt).toContain('*Barbacoa de fin de semana*');
    expect(txt).toContain('Asistentes: 8 (2 organizadores)');
    expect(txt).toContain('https://www.google.com/maps/search/?api=1&query=40.4168,-3.7038');
    expect(txt).toContain('Quién paga a quién');
    expect(txt).toContain('Abrir y editar lista: https://example.test/#s=demo');
  });
});
