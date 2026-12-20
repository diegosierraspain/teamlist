import type { ParticipantPaymentRule, TeamListState } from '../types';
import { computeListMetrics, itemLineTotal } from './list';
import { buildMapsUrl } from './location';
import { fmtDateShort, fmtMoney, fmtNumber } from '../ui/format';

const EMPTY_FILTERS = { group: '', status: 'all' as const, assignedTo: '', search: '' };

function describePaymentRule(
  rule: ParticipantPaymentRule,
  currency: TeamListState['currency'],
): string | null {
  const reasonSuffix = rule.reason ? ` (${rule.reason})` : '';
  if (rule.mode === 'exempt') return `No paga${reasonSuffix}`;
  if (rule.mode === 'extra') return `Asume +${fmtMoney(rule.amount ?? 0, currency)} extra${reasonSuffix}`;
  if (rule.mode === 'fixed') return `Cuota fija ${fmtMoney(rule.amount ?? 0, currency)}${reasonSuffix}`;
  if (rule.reason) return `Igual que todos${reasonSuffix}`;
  return null;
}

/**
 * Neutralize spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * before RFC 4180 CSV quoting.
 */
export function sanitizeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  const trimmedStart = str.replace(/^ /, '');
  const dangerous = /^[=+\-@\t\r]/.test(str) || /^[=+\-@\t\r]/.test(trimmedStart);
  const safe = dangerous ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportListToCsv(state: TeamListState): string {
  const headers = [
    state.labels.groupLabel,
    state.labels.itemLabel,
    ...(state.features.enableUnits ? ['Unidades'] : []),
    ...(state.features.enableBudget ? ['Precio unitario', 'Total'] : []),
    ...(state.features.enableParticipants ? [state.labels.assignedLabel] : []),
    'Estado',
    'Nota',
  ];

  const rows: string[] = [headers.map(sanitizeCsvCell).join(',')];

  for (const item of state.items) {
    const lineTotal = itemLineTotal(item, state.features.enableUnits);
    const cells: Array<string | number> = [
      item.group.trim() || 'General',
      item.name,
      ...(state.features.enableUnits ? [item.units] : []),
      ...(state.features.enableBudget ? [item.unitPrice.toFixed(2), lineTotal.toFixed(2)] : []),
      ...(state.features.enableParticipants ? [item.assignedTo] : []),
      item.done ? 'Completado' : 'Pendiente',
      item.note,
    ];
    rows.push(cells.map(sanitizeCsvCell).join(','));
  }

  // UTF-8 BOM ensures Excel opens accented Spanish characters cleanly.
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

export function formatSettlementRecap(state: TeamListState): string {
  const metrics = computeListMetrics(state, EMPTY_FILTERS);
  const lines: string[] = [];

  lines.push(`*Resumen de pagos — ${state.title}*`);
  if (state.date) lines.push(fmtDateShort(state.date));
  lines.push(`Asistentes: ${metrics.effectiveAttendees}${metrics.organizerCount > 0 ? ` (${metrics.organizerCount} organizadores)` : ''}`);
  lines.push(`Ya pagado y asignado: ${fmtMoney(metrics.attributedPaidCost, state.currency)}`);
  lines.push(`Cuota base por persona: ${fmtMoney(metrics.basePaidShare, state.currency)}`);

  const specialRules = metrics.balances
    .map((b) => {
      const desc = describePaymentRule(b.paymentRule, state.currency);
      return desc ? `- ${b.name}: ${desc}` : null;
    })
    .filter((v): v is string => v !== null);

  if (specialRules.length > 0) {
    lines.push('');
    lines.push('*Excepciones aplicadas:*');
    lines.push(...specialRules);
  }

  lines.push('');
  if (metrics.transfers.length > 0) {
    lines.push('*Quién paga a quién:*');
    for (const t of metrics.transfers) {
      const prefix = t.count && t.count > 1 ? `${t.count}× ` : '';
      const suffix = t.count && t.count > 1 ? ' c/u' : '';
      lines.push(`- ${prefix}${t.from} → ${t.to}: ${fmtMoney(t.amount, state.currency)}${suffix}`);
    }
  } else if (metrics.attributedPaidCost <= 0.01) {
    lines.push('Todavía no hay gastos tachados y asignados.');
  } else {
    lines.push('Cuentas cuadradas: nadie debe nada.');
  }

  if (metrics.unassignedPaidCost > 0.01) {
    lines.push('');
    lines.push(`(Pendiente de asignar: ${fmtMoney(metrics.unassignedPaidCost, state.currency)})`);
  }

  return lines.join('\n');
}

export function formatWhatsAppSummary(state: TeamListState, shareUrl?: string): string {
  const metrics = computeListMetrics(state, EMPTY_FILTERS);
  const lines: string[] = [];

  lines.push(`*${state.title}*`);
  const meta: string[] = [];
  if (state.date) meta.push(fmtDateShort(state.date));
  if (state.location) meta.push(state.location);
  if (meta.length > 0) lines.push(meta.join(' · '));

  const mapsUrl = buildMapsUrl(state.location, state.locationPlace);
  if (mapsUrl && state.location.trim()) {
    lines.push(`Mapa: ${mapsUrl}`);
  }

  if (state.features.enableParticipants && metrics.effectiveAttendees > 0) {
    const orgText =
      metrics.organizerCount > 0 ? ` (${metrics.organizerCount} organizadores)` : '';
    lines.push(`Asistentes: ${metrics.effectiveAttendees}${orgText}`);
  }
  lines.push('');

  for (const grp of metrics.groups) {
    const grpHeader = state.features.enableBudget
      ? `*${grp.name}* (${fmtMoney(grp.totalCost, state.currency)})`
      : `*${grp.name}*`;
    lines.push(grpHeader);

    for (const item of grp.items) {
      const check = item.done ? '[x]' : '[ ]';
      const parts: string[] = [`${check} ${item.name}`];
      if (state.features.enableUnits && item.units !== 1) {
        parts.push(`x${fmtNumber(item.units, Number.isInteger(item.units) ? 0 : 1)}`);
      }
      if (state.features.enableBudget) {
        const lineTotal = itemLineTotal(item, state.features.enableUnits);
        if (lineTotal > 0) parts.push(`— ${fmtMoney(lineTotal, state.currency)}`);
      }
      if (state.features.enableParticipants && item.assignedTo) {
        parts.push(`(${item.assignedTo})`);
      }
      lines.push(parts.join(' '));
    }
    lines.push('');
  }

  if (state.features.enableBudget) {
    lines.push(
      `Total lista: ${fmtMoney(metrics.totalCost, state.currency)}${
        metrics.budget > 0 ? ` / Presupuesto: ${fmtMoney(metrics.budget, state.currency)}` : ''
      }`,
    );
    if (state.features.enableParticipants && metrics.effectiveAttendees > 0) {
      lines.push(
        `Cuota base (${metrics.effectiveAttendees}): ${fmtMoney(metrics.baseProjectedShare, state.currency)}`,
      );
    }

    const specialRules = metrics.balances
      .map((b) => {
        const desc = describePaymentRule(b.paymentRule, state.currency);
        return desc ? `- ${b.name}: ${desc}` : null;
      })
      .filter((v): v is string => v !== null);
    if (specialRules.length > 0) {
      lines.push('');
      lines.push('*Excepciones de pago:*');
      lines.push(...specialRules);
    }

    if (metrics.transfers.length > 0) {
      lines.push('');
      lines.push('*Quién paga a quién (ya pagado):*');
      for (const t of metrics.transfers) {
        const prefix = t.count && t.count > 1 ? `${t.count}× ` : '';
        lines.push(`- ${prefix}${t.from} → ${t.to}: ${fmtMoney(t.amount, state.currency)}`);
      }
    }
  } else {
    lines.push(`Progreso: ${metrics.doneItems}/${metrics.totalItems} (${metrics.progressPercent}%)`);
  }

  if (shareUrl) {
    lines.push('');
    lines.push(`Abrir y editar lista: ${shareUrl}`);
  }

  return lines.join('\n');
}
