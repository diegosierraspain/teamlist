import './styles/main.css';
import { exportListToCsv, formatSettlementRecap, formatWhatsAppSummary } from './engine/export';
import {
  computeListMetrics,
  getParticipantRule,
  itemLineTotal,
  normalizeSearch,
} from './engine/list';
import { buildMapsUrl, searchPlacesPhoton } from './engine/location';
import {
  buildShareUrl,
  encodeStateToHash,
  parsePastedShareInput,
  readStateFromHash,
} from './engine/share';
import { LIST_TEMPLATES, cloneListState, getDefaultState } from './engine/templates';
import {
  MAX_ATTENDEES,
  MAX_ITEMS,
  MAX_PARTICIPANTS,
  parseListJson,
  serializeListJson,
} from './state/validation';
import {
  createSyncRegistry,
  extractRoomIdFromHash,
  formatSyncEventText,
  getNotificationPermission,
  isNotificationSupported,
  MAX_ACTIVITY_EVENTS,
  notifyRemoteEvent,
  requestNotificationPermission,
  type RoomDocument,
  type SyncConnectionStatus,
  type SyncEvent,
  type SyncEventAction,
} from './sync';
import type {
  CurrencyCode,
  ListFilters,
  ListItem,
  LocationPlace,
  ParticipantPaymentRule,
  PaymentRuleMode,
  StatusFilter,
  TeamListState,
  ThemeMode,
} from './types';
import { byId, clear, el, setText, showToast } from './ui/dom';
import { currencySymbol, fmtDateShort, fmtMoney, fmtNumber, fmtSignedMoney } from './ui/format';

type AppTab = 'list' | 'people' | 'settings';
type AppView = 'home' | 'wizard' | 'workspace';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const THEME_LABELS: Record<ThemeMode, string> = {
  system: 'Sistema',
  dark: 'Oscuro',
  light: 'Claro',
};
const THEME_ORDER: ThemeMode[] = ['system', 'dark', 'light'];
const QUICK_REASONS = ['Cumpleañero', 'Invitado', 'Solo parte del plan', 'Asume extra'];

// Strictly ephemeral in-memory state (zero browser persistence)
let state: TeamListState = getDefaultState();
let filters: ListFilters = { group: '', status: 'all', assignedTo: '', search: '' };
let theme: ThemeMode = 'system';
let activeView: AppView = 'home';
let hasActiveSessionList = false;
let wizardTemplateId: string = LIST_TEMPLATES[0]!.id;
let wizardLocationPlace: LocationPlace | null = null;
let activityLogOpen = false;
let editingItemId: string | null = null;
let selectedItemGroup = '';
let selectedItemAssignee = '';
let addingNewGroup = false;
let editingRulePerson: string | null = null;
let draftRuleMode: PaymentRuleMode = 'equal';
let draftLocationPlace: LocationPlace | null = null;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let lastShareUrl = '';
let hashSyncTimer: number | null = null;
let hashSyncFailed = false;

// Pluggable Sync Provider state (serverless by default)
const syncRegistry = createSyncRegistry();
const resolvedSync = syncRegistry.resolveActiveProvider();
const activeProvider = resolvedSync.provider;
const localClientId = `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let actorName = '';
let notificationsEnabled = false;
let activeRoomId: string | null = null;
let roomVersion = 0;
let activityEvents: SyncEvent[] = [];
let seenActivityIds = new Set<string>();
let unsubscribeRoom: (() => void) | null = null;
let saveDebounceTimer: number | null = null;

function makeId(prefix = 'it'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function getEffectiveActor(): string {
  return actorName.trim() || state.organizers[0] || 'Alguien';
}

function isOrganizerName(name: string): boolean {
  const key = normalizeSearch(name);
  return state.organizers.some((o) => normalizeSearch(o) === key);
}

function shortRuleBadge(rule: ParticipantPaymentRule): string | null {
  if (rule.mode === 'exempt') return rule.reason ? `No paga · ${rule.reason}` : 'No paga';
  if (rule.mode === 'extra') return `+${fmtMoney(rule.amount ?? 0, state.currency)} extra`;
  if (rule.mode === 'fixed') return `Fijo ${fmtMoney(rule.amount ?? 0, state.currency)}`;
  if (rule.reason) return rule.reason;
  return null;
}

function fullRuleDescription(rule: ParticipantPaymentRule): string | null {
  const reason = rule.reason ? ` (${rule.reason})` : '';
  if (rule.mode === 'exempt') return `No paga${reason}`;
  if (rule.mode === 'extra') return `Asume +${fmtMoney(rule.amount ?? 0, state.currency)} extra${reason}`;
  if (rule.mode === 'fixed') return `Cuota fija ${fmtMoney(rule.amount ?? 0, state.currency)}${reason}`;
  if (rule.reason) return `Igual que todos${reason}`;
  return null;
}

function sortedParticipantsOrganizersFirst(): string[] {
  const orgs: string[] = [];
  const rest: string[] = [];
  for (const p of state.participants) {
    if (isOrganizerName(p)) orgs.push(p);
    else rest.push(p);
  }
  return [...orgs, ...rest];
}

function getUniqueGroups(): string[] {
  const set = new Set<string>();
  for (const item of state.items) {
    set.add(item.group.trim() || 'General');
  }
  return Array.from(set);
}

function setSyncStatus(status: SyncConnectionStatus, text?: string): void {
  const pill = byId('sync-status-pill');
  pill.className = `sync-pill sync-pill-${status}`;
  if (text) {
    pill.textContent = text;
    return;
  }
  if (status === 'live') {
    pill.textContent = `En directo · ${activeProvider.label}`;
  } else if (status === 'connecting') {
    pill.textContent = 'Conectando...';
  } else if (status === 'error') {
    pill.textContent = 'Error de conexión';
  } else {
    pill.textContent = activeProvider.supportsRealtime ? activeProvider.label : 'Sin servidor';
  }
}

function recordChange(action: SyncEventAction, detail: string): void {
  if (!activeRoomId || !activeProvider.supportsRealtime) return;

  const event: SyncEvent = {
    id: makeId('ev'),
    actor: getEffectiveActor(),
    action,
    detail: detail.slice(0, 120),
    at: new Date().toISOString(),
    clientId: localClientId,
  };
  seenActivityIds.add(event.id);
  activityEvents = [event, ...activityEvents].slice(0, MAX_ACTIVITY_EVENTS);
  roomVersion += 1;
  renderActivityStrip();

  if (saveDebounceTimer !== null) window.clearTimeout(saveDebounceTimer);
  saveDebounceTimer = window.setTimeout(() => {
    saveDebounceTimer = null;
    if (!activeRoomId) return;
    const doc: RoomDocument = {
      version: roomVersion,
      updatedAt: event.at,
      updatedBy: event.actor,
      state,
      activity: activityEvents,
    };
    activeProvider.saveRoom(activeRoomId, doc).catch(() => {
      setSyncStatus('error', 'No se pudo sincronizar');
      showToast('No se pudieron enviar los cambios a la sala.', 'error');
    });
  }, 250);
}

function connectToRoom(roomId: string): void {
  if (unsubscribeRoom) {
    unsubscribeRoom();
    unsubscribeRoom = null;
  }
  activeRoomId = roomId;
  setSyncStatus('connecting', 'Conectando...');
  renderProvidersSettings();
  renderActivityStrip();

  unsubscribeRoom = activeProvider.subscribe(roomId, {
    onStatus: (status, detail) => setSyncStatus(status, detail),
    onUpdate: (doc) => {
      if (doc.version <= roomVersion) return;
      roomVersion = doc.version;
      state = doc.state;

      const freshEvents = doc.activity.filter((ev) => !seenActivityIds.has(ev.id));
      for (const ev of doc.activity) seenActivityIds.add(ev.id);
      activityEvents = doc.activity.slice(0, MAX_ACTIVITY_EVENTS);

      if (freshEvents.length > 0) {
        const latest = freshEvents[0]!;
        if (latest.clientId !== localClientId) {
          showToast(formatSyncEventText(latest), 'info');
          notifyRemoteEvent(latest, state.title, localClientId, notificationsEnabled);
        }
      }
      renderAll();
    },
  });
}

function leaveLiveRoom(): void {
  if (unsubscribeRoom) {
    unsubscribeRoom();
    unsubscribeRoom = null;
  }
  if (saveDebounceTimer !== null) {
    window.clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  activeRoomId = null;
  roomVersion = 0;
  activityEvents = [];
  seenActivityIds.clear();
  if (window.location.hash.includes('room=')) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  setSyncStatus('offline');
  renderActivityStrip();
  renderProvidersSettings();
  showToast('Has salido de la sala en directo.', 'info');
}

function applyTheme(next: ThemeMode): void {
  theme = next;
  const root = document.documentElement;
  if (next === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', next);
  setText('theme-label', THEME_LABELS[next]);

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
    const isLight = next === 'light' || (next === 'system' && prefersLight);
    meta.setAttribute('content', isLight ? '#f1f5f9' : '#0f172a');
  }
}

function showView(view: AppView): void {
  activeView = view;
  byId('home-screen').hidden = view !== 'home';
  byId('wizard-screen').hidden = view !== 'wizard';
  byId('workspace-screen').hidden = view !== 'workspace';
  byId('btn-share-top').hidden = view !== 'workspace';

  if (view === 'home') {
    const resumeBtn = byId<HTMLButtonElement>('btn-home-resume');
    if (hasActiveSessionList) {
      resumeBtn.textContent = `Continuar con «${state.title}» →`;
      resumeBtn.hidden = false;
    } else {
      resumeBtn.hidden = true;
    }
    byId('btn-fab-add').hidden = true;
  } else if (view === 'wizard') {
    byId('btn-fab-add').hidden = true;
  } else {
    hasActiveSessionList = true;
    byId('btn-fab-add').hidden = byId('tab-panel-list').hidden;
  }
}

function renderHomeProviderInfo(): void {
  const badge = byId('home-provider-badge');
  const desc = byId('home-sync-desc');
  if (activeProvider.supportsRealtime) {
    badge.textContent = `Tiempo real listo · ${activeProvider.label}`;
    badge.className = 'sync-pill sync-pill-live';
    desc.textContent =
      'Crea tu lista sin complicaciones. Cuando quieras compartirla en directo con otros móviles, activa la sala desde el botón Compartir.';
  } else {
    badge.textContent = 'Sin servidor · 0 datos guardados';
    badge.className = 'sync-pill sync-pill-offline';
    desc.textContent =
      'Crea tu lista primero sin registrarte. Si quieres sincronizar cambios en tiempo real entre móviles, puedes configurar tu propio Firebase o Supabase.';
  }
}

function openWizardStep1(): void {
  byId('wizard-step-1').hidden = false;
  byId('wizard-step-2').hidden = true;
  showView('wizard');
}

function openWizardStep2(templateId: string): void {
  const tpl = LIST_TEMPLATES.find((t) => t.id === templateId) ?? LIST_TEMPLATES[0]!;
  wizardTemplateId = tpl.id;
  wizardLocationPlace = null;

  setText('wiz-selected-template-label', `Plantilla: ${tpl.label}. Puedes cambiar todo después.`);
  byId<HTMLInputElement>('wiz-title').value = tpl.id === 'blank' ? '' : tpl.state.title;
  byId<HTMLInputElement>('wiz-date').value = '';
  byId<HTMLInputElement>('wiz-budget').value =
    tpl.state.budget > 0 ? String(tpl.state.budget) : '';
  byId('wiz-budget-field').hidden = !tpl.state.features.enableBudget;

  const wizLoc = byId<HTMLInputElement>('wiz-location');
  wizLoc.value = '';
  byId('btn-wiz-clear-location').hidden = true;
  byId('wiz-location-status').hidden = true;
  byId('wiz-location-suggestions').hidden = true;

  byId('wiz-attendees-field').hidden = !tpl.state.features.enableParticipants;
  byId<HTMLInputElement>('wiz-attendees').value = String(
    Math.max(tpl.state.totalAttendees, tpl.state.participants.length),
  );

  const samplesRow = byId('wiz-samples-row');
  const samplesCheck = byId<HTMLInputElement>('wiz-include-samples');
  if (tpl.id === 'blank' || tpl.state.items.length === 0) {
    samplesRow.hidden = true;
    samplesCheck.checked = false;
  } else {
    samplesRow.hidden = false;
    samplesCheck.checked = true;
  }

  byId('wizard-step-1').hidden = true;
  byId('wizard-step-2').hidden = false;
  byId<HTMLInputElement>('wiz-title').focus();
}

function renderWizardTemplates(): void {
  const grid = byId('wizard-templates-grid');
  clear(grid);
  for (const tpl of LIST_TEMPLATES) {
    const btn = el('button', { className: 'template-card', attrs: { type: 'button' } }, [
      el('strong', { text: tpl.label }),
      el('span', { text: tpl.description }),
    ]);
    btn.addEventListener('click', () => openWizardStep2(tpl.id));
    grid.appendChild(btn);
  }
}

function switchTab(next: AppTab): void {
  (['list', 'people', 'settings'] as const).forEach((t) => {
    const panel = byId(`tab-panel-${t}`);
    const btn = byId(`tab-btn-${t}`);
    const isCurrent = t === next;
    panel.hidden = !isCurrent;
    btn.classList.toggle('is-active', isCurrent);
    btn.setAttribute('aria-selected', String(isCurrent));
  });

  byId('event-hero').hidden = next === 'settings';
  byId('btn-fab-add').hidden = activeView !== 'workspace' || next !== 'list';
}

function updateNotificationControls(): void {
  const statusEl = byId('notifications-status-text');
  const btn = byId<HTMLButtonElement>('btn-toggle-notifications');
  const quickBtn = byId<HTMLButtonElement>('btn-notify-quick');

  if (!isNotificationSupported()) {
    statusEl.textContent = 'No soportadas en este navegador';
    btn.disabled = true;
    quickBtn.disabled = true;
    return;
  }

  const perm = getNotificationPermission();
  if (perm === 'denied') {
    notificationsEnabled = false;
    statusEl.textContent = 'Bloqueadas en el navegador';
    btn.textContent = 'Bloqueadas';
    quickBtn.textContent = 'Avisos off';
  } else if (notificationsEnabled && perm === 'granted') {
    statusEl.textContent = 'Activadas para cambios remotos';
    btn.textContent = 'Desactivar notificaciones';
    quickBtn.textContent = 'Avisos on';
  } else {
    statusEl.textContent = 'Desactivadas';
    btn.textContent = 'Activar notificaciones';
    quickBtn.textContent = 'Avisos';
  }
}

async function toggleNotifications(): Promise<void> {
  if (!isNotificationSupported()) {
    showToast('Este navegador no soporta notificaciones web.', 'info');
    return;
  }
  if (notificationsEnabled) {
    notificationsEnabled = false;
    updateNotificationControls();
    showToast('Notificaciones desactivadas.', 'info');
    return;
  }
  const perm = await requestNotificationPermission();
  if (perm === 'granted') {
    notificationsEnabled = true;
    showToast('Notificaciones activadas para cambios en directo.', 'success');
  } else if (perm === 'denied') {
    notificationsEnabled = false;
    showToast('Permiso denegado en los ajustes del navegador.', 'error');
  }
  updateNotificationControls();
}

function renderActivityStrip(): void {
  const strip = byId('activity-strip');
  const show = activeRoomId !== null || activityEvents.length > 0;
  strip.hidden = !show;
  if (!show) return;

  const latest = activityEvents[0];
  setText(
    'activity-latest-text',
    latest ? formatSyncEventText(latest) : 'Sala en directo conectada. Esperando cambios.',
  );

  const log = byId('activity-log-drawer');
  clear(log);
  for (const ev of activityEvents.slice(0, 8)) {
    const time = ev.at.slice(11, 16);
    log.appendChild(el('li', { text: `${time ? `${time} · ` : ''}${formatSyncEventText(ev)}` }));
  }
}

function renderHero(metrics: ReturnType<typeof computeListMetrics>): void {
  setText('hero-title', state.title);

  const dateBadge = byId('hero-date-badge');
  if (state.date) {
    dateBadge.textContent = fmtDateShort(state.date);
    dateBadge.hidden = false;
  } else {
    dateBadge.hidden = true;
  }

  const peopleBadge = byId('hero-people-badge');
  if (state.features.enableParticipants && metrics.effectiveAttendees > 0) {
    const orgPart = metrics.organizerCount > 0 ? ` · ${metrics.organizerCount} org.` : '';
    peopleBadge.textContent = `${metrics.effectiveAttendees} pers.${orgPart}`;
    peopleBadge.hidden = false;
  } else {
    peopleBadge.hidden = true;
  }

  const locWrap = byId('hero-location-wrap');
  const locText = byId('hero-location-text');
  const mapsLink = byId<HTMLAnchorElement>('hero-maps-link');
  const mapsUrl = buildMapsUrl(state.location, state.locationPlace);

  if (state.location.trim()) {
    locText.textContent = state.location.startsWith('https://')
      ? 'Ubicación en mapa'
      : state.location;
    locWrap.hidden = false;
    if (mapsUrl) {
      mapsLink.href = mapsUrl;
      mapsLink.hidden = false;
    } else {
      mapsLink.hidden = true;
    }
  } else {
    locWrap.hidden = true;
  }

  const summaryParts = [`${metrics.doneItems}/${metrics.totalItems} hechos`];
  if (state.features.enableBudget) {
    summaryParts.push(fmtMoney(metrics.totalCost, state.currency));
    if (state.features.enableParticipants && metrics.effectiveAttendees > 0) {
      summaryParts.push(`${fmtMoney(metrics.baseProjectedShare, state.currency)}/pers`);
    }
  }
  setText('hero-summary-line', summaryParts.join(' · '));

  const prog = byId<HTMLProgressElement>('checklist-progress');
  prog.value = metrics.progressPercent;
  setText('hero-checklist-label', `${metrics.progressPercent} % completado`);

  const budgetLbl = byId('hero-budget-label');
  if (state.features.enableBudget && state.budget > 0) {
    const over = metrics.budgetRemaining < 0;
    budgetLbl.textContent = over
      ? `Sobrepresupuesto: ${fmtMoney(Math.abs(metrics.budgetRemaining), state.currency)}`
      : `Presupuesto: ${fmtMoney(state.budget, state.currency)}`;
    budgetLbl.className = over ? 'text-negative' : '';
    budgetLbl.hidden = false;
  } else {
    budgetLbl.hidden = true;
  }
}

function renderFilters(metrics: ReturnType<typeof computeListMetrics>): void {
  const pendingCount = metrics.totalItems - metrics.doneItems;
  setText('pill-status-all', `Todos (${metrics.totalItems})`);
  setText('pill-status-pending', `Pendientes (${pendingCount})`);
  setText('pill-status-done', `Hechos (${metrics.doneItems})`);

  // Always-visible scrollable category chips
  const chipsBar = byId('category-chips-bar');
  clear(chipsBar);
  if (metrics.uniqueGroups.length === 0) {
    chipsBar.hidden = true;
  } else {
    chipsBar.hidden = false;
    if (filters.group && !metrics.uniqueGroups.includes(filters.group)) {
      filters.group = '';
    }
    const allBtn = el('button', {
      className: `cat-chip${filters.group === '' ? ' is-active' : ''}`,
      text: 'Todas',
      attrs: { type: 'button' },
    });
    allBtn.addEventListener('click', () => {
      filters.group = '';
      renderAll();
    });
    chipsBar.appendChild(allBtn);

    for (const grpName of metrics.uniqueGroups) {
      const count = metrics.groupCounts[grpName] ?? 0;
      const btn = el('button', {
        className: `cat-chip${filters.group === grpName ? ' is-active' : ''}`,
        text: `${grpName} (${count})`,
        attrs: { type: 'button' },
      });
      btn.addEventListener('click', () => {
        filters.group = filters.group === grpName ? '' : grpName;
        renderAll();
      });
      chipsBar.appendChild(btn);
    }
  }

  // Compact person filter select
  const filterAssignedWrap = byId('filter-assigned-wrap');
  filterAssignedWrap.hidden = !state.features.enableParticipants || state.participants.length === 0;
  const filterAssigned = byId<HTMLSelectElement>('filter-assigned');
  const prevAssigned = filters.assignedTo;
  clear(filterAssigned);
  filterAssigned.appendChild(el('option', { text: 'Todas las pers.', attrs: { value: '' } }));
  for (const p of sortedParticipantsOrganizersFirst()) {
    const label = isOrganizerName(p) ? `★ ${p}` : p;
    filterAssigned.appendChild(el('option', { text: label, attrs: { value: p } }));
  }
  filterAssigned.value = state.participants.includes(prevAssigned) ? prevAssigned : '';
  if (filterAssigned.value !== prevAssigned) filters.assignedTo = '';
  setText('lbl-filter-assigned', state.labels.assignedLabel);
}

function renderItemsCards(metrics: ReturnType<typeof computeListMetrics>): void {
  const container = byId<HTMLElement>('items-container');
  clear(container);

  if (metrics.groups.length === 0) {
    container.appendChild(
      el('div', { className: 'panel empty-state' }, [
        el('p', {
          text:
            state.items.length === 0
              ? 'Aún no hay elementos. Pulsa «+ Añadir» para empezar.'
              : 'Nada coincide con los filtros activos.',
        }),
      ]),
    );
    return;
  }

  for (const grp of metrics.groups) {
    const section = el('section', { className: 'panel' });
    const metaParts = [`${grp.doneCount}/${grp.items.length}`];
    if (state.features.enableBudget) {
      metaParts.push(fmtMoney(grp.totalCost, state.currency));
    }

    section.appendChild(
      el('div', { className: 'group-header' }, [
        el('h3', { text: grp.name }),
        el('span', { className: 'group-meta', text: metaParts.join(' · ') }),
      ]),
    );

    const stack = el('div', { className: 'cards-stack' });
    for (const item of grp.items) {
      const card = el('article', { className: `item-card${item.done ? ' item-done' : ''}` });

      const cb = el('input', {
        className: 'row-check',
        attrs: { type: 'checkbox', 'aria-label': `Marcar ${item.name} como completado` },
      }) as HTMLInputElement;
      cb.checked = item.done;
      cb.addEventListener('change', () => {
        item.done = cb.checked;
        recordChange(cb.checked ? 'checked' : 'unchecked', item.name);
        renderAll();
      });
      card.appendChild(el('label', { className: 'check-tap' }, [cb]));

      const body = el('div', { className: 'item-body' });
      body.appendChild(el('span', { className: 'item-name', text: item.name }));
      if (item.note) {
        body.appendChild(el('span', { className: 'item-note', text: item.note }));
      }

      const badges = el('div', { className: 'item-badges' });
      if (state.features.enableUnits && item.units !== 1) {
        badges.appendChild(
          el('span', {
            className: 'badge',
            text: `×${fmtNumber(item.units, Number.isInteger(item.units) ? 0 : 1)}`,
          }),
        );
      }
      if (state.features.enableBudget) {
        const lineTotal = itemLineTotal(item, state.features.enableUnits);
        if (lineTotal > 0) {
          badges.appendChild(el('span', { className: 'badge', text: fmtMoney(lineTotal, state.currency) }));
        }
      }
      if (state.features.enableParticipants && item.assignedTo) {
        const org = isOrganizerName(item.assignedTo);
        badges.appendChild(
          el('span', {
            className: `badge badge-person${org ? ' badge-organizer' : ''}`,
            text: org ? `★ ${item.assignedTo}` : item.assignedTo,
          }),
        );
      }
      if (badges.childElementCount > 0) body.appendChild(badges);
      card.appendChild(body);

      const editBtn = el('button', {
        className: 'btn btn-secondary btn-icon-sm no-print',
        text: '✎',
        attrs: { type: 'button', title: 'Editar', 'aria-label': `Editar ${item.name}` },
      });
      editBtn.addEventListener('click', () => openItemModal(item));

      const delBtn = el('button', {
        className: 'btn btn-danger-ghost btn-icon-sm no-print',
        text: '×',
        attrs: { type: 'button', title: 'Eliminar', 'aria-label': `Eliminar ${item.name}` },
      });
      delBtn.addEventListener('click', () => {
        state.items = state.items.filter((i) => i.id !== item.id);
        recordChange('deleted', item.name);
        renderAll();
      });

      card.appendChild(el('div', { className: 'card-actions' }, [editBtn, delBtn]));
      stack.appendChild(card);
    }

    section.appendChild(stack);
    container.appendChild(section);
  }
}

function renderPeopleTab(metrics: ReturnType<typeof computeListMetrics>): void {
  const disabledNote = byId('participants-disabled-note');
  const content = byId('participants-content');
  disabledNote.hidden = state.features.enableParticipants;
  content.hidden = !state.features.enableParticipants;
  if (!state.features.enableParticipants) return;

  // Attendees stepper stats
  byId<HTMLInputElement>('input-total-attendees').value = String(metrics.effectiveAttendees);
  setText('stat-total-attendees', String(metrics.effectiveAttendees));
  setText('stat-organizer-count', String(metrics.organizerCount));

  // Recap & Balances panels only when budget is enabled
  const recapPanel = byId('recap-panel');
  const balancesPanel = byId('balances-panel');
  recapPanel.hidden = !state.features.enableBudget;
  balancesPanel.hidden = !state.features.enableBudget;

  if (state.features.enableBudget) {
    setText('recap-paid-total', fmtMoney(metrics.attributedPaidCost, state.currency));
    setText('recap-base-share', fmtMoney(metrics.basePaidShare, state.currency));
    setText('recap-list-total', fmtMoney(metrics.totalCost, state.currency));

    const unassignedHint = byId('unassigned-paid-hint');
    if (metrics.unassignedPaidCost > 0.01) {
      unassignedHint.textContent = `Hay ${fmtMoney(metrics.unassignedPaidCost, state.currency)} tachados sin asignar a nadie. Asígnalos en la Lista para incluirlos en el reparto.`;
      unassignedHint.hidden = false;
    } else {
      unassignedHint.hidden = true;
    }

    const adjustedNoteEl = byId('rules-adjusted-note');
    if (metrics.rulesAdjustedNote) {
      adjustedNoteEl.textContent = metrics.rulesAdjustedNote;
      adjustedNoteEl.hidden = false;
    } else {
      adjustedNoteEl.hidden = true;
    }

    // Exceptions summary inside Recap
    const excWrap = byId('recap-exceptions-wrap');
    const excList = byId('recap-exceptions-list');
    clear(excList);
    const exceptionLines = metrics.balances
      .map((b) => {
        const d = fullRuleDescription(b.paymentRule);
        return d ? `${b.name}: ${d}` : null;
      })
      .filter((v): v is string => v !== null);
    if (exceptionLines.length > 0) {
      excWrap.hidden = false;
      for (const line of exceptionLines) {
        excList.appendChild(el('li', { text: line }));
      }
    } else {
      excWrap.hidden = true;
    }

    // Transfers list ("Quién paga a quién")
    const transfersList = byId('transfers-list');
    const transfersEmpty = byId('transfers-empty');
    clear(transfersList);
    if (metrics.transfers.length > 0) {
      transfersEmpty.hidden = true;
      for (const t of metrics.transfers) {
        const label =
          t.count && t.count > 1 ? `${t.count}× ${t.from} → ${t.to}` : `${t.from} → ${t.to}`;
        const amountText =
          t.count && t.count > 1
            ? `${fmtMoney(t.amount, state.currency)} c/u`
            : fmtMoney(t.amount, state.currency);
        transfersList.appendChild(
          el('li', { className: 'transfer-row' }, [
            el('span', { text: label }),
            el('strong', { className: 'transfer-amount', text: amountText }),
          ]),
        );
      }
    } else {
      transfersEmpty.hidden = false;
      transfersEmpty.textContent =
        metrics.attributedPaidCost <= 0.01
          ? 'Tacha y asigna compras en la Lista para calcular quién paga a quién.'
          : 'Cuentas cuadradas: nadie debe nada.';
    }
  }

  // Named people chips
  const chips = byId('participants-chips');
  clear(chips);
  if (state.participants.length === 0) {
    chips.appendChild(
      el('p', {
        className: 'panel-subtitle',
        text: 'Añade aquí a los organizadores o a quienes adelanten compras.',
      }),
    );
  } else {
    for (const name of sortedParticipantsOrganizersFirst()) {
      const org = isOrganizerName(name);
      const starBtn = el('button', {
        className: `chip-star${org ? ' is-on' : ''}`,
        text: org ? '★' : '☆',
        attrs: {
          type: 'button',
          title: org ? 'Quitar como organizador' : 'Marcar como organizador',
          'aria-label': org ? `Quitar a ${name} como organizador` : `Marcar a ${name} como organizador`,
        },
      });
      starBtn.addEventListener('click', () => {
        if (org) {
          state.organizers = state.organizers.filter(
            (o) => normalizeSearch(o) !== normalizeSearch(name),
          );
        } else {
          state.organizers.push(name);
        }
        recordChange('updated', `${name} (${org ? 'asistente' : 'organizador'})`);
        renderAll();
      });

      const rmBtn = el('button', {
        className: 'chip-remove',
        text: '×',
        attrs: { type: 'button', 'aria-label': `Quitar a ${name}` },
      });
      rmBtn.addEventListener('click', () => {
        const key = normalizeSearch(name);
        state.participants = state.participants.filter((p) => normalizeSearch(p) !== key);
        state.organizers = state.organizers.filter((o) => normalizeSearch(o) !== key);
        delete state.paymentRules[name];
        recordChange('updated', `Quitado ${name}`);
        renderAll();
      });

      chips.appendChild(
        el('span', { className: `chip${org ? ' chip-organizer' : ''}` }, [starBtn, name, rmBtn]),
      );
    }
  }

  if (!state.features.enableBudget) return;

  // Per-person balance cards with "Ajustar pago" button
  const cardsWrap = byId('balances-cards');
  clear(cardsWrap);

  if (metrics.balances.length === 0 && metrics.unnamedAttendees === 0) {
    cardsWrap.appendChild(
      el('p', {
        className: 'panel-subtitle',
        text: 'Añade asistentes para ver el detalle individual.',
      }),
    );
    return;
  }

  const sortedBalances = [...metrics.balances].sort((a, b) => {
    if (a.isOrganizer !== b.isOrganizer) return a.isOrganizer ? -1 : 1;
    return b.balance - a.balance;
  });

  for (const b of sortedBalances) {
    const balClass =
      b.balance > 0.01 ? 'text-positive' : b.balance < -0.01 ? 'text-negative' : '';
    const role = b.isOrganizer ? '★ Organizador · ' : '';
    const ruleBadgeText = shortRuleBadge(b.paymentRule);

    const footChildren: Array<Node | string> = [];
    if (ruleBadgeText) {
      footChildren.push(el('span', { className: 'badge badge-rule', text: ruleBadgeText }));
    } else {
      footChildren.push(el('span', { className: 'badge', text: 'Igual que todos' }));
    }
    const adjustBtn = el('button', {
      className: 'btn btn-secondary btn-xs no-print',
      text: 'Ajustar pago',
      attrs: { type: 'button', 'aria-label': `Ajustar pago de ${b.name}` },
    });
    adjustBtn.addEventListener('click', () => openPaymentRuleModal(b.name));
    footChildren.push(adjustBtn);

    cardsWrap.appendChild(
      el('div', { className: 'balance-card' }, [
        el('div', { className: 'balance-card-top' }, [
          el('div', { className: 'balance-info' }, [
            el('div', { className: 'balance-name', text: b.name }),
            el('div', {
              className: 'balance-meta',
              text: `${role}Pagado ${fmtMoney(b.paidTotal, state.currency)} · Le toca ${fmtMoney(b.fairShare, state.currency)}`,
            }),
          ]),
          el('div', {
            className: `balance-amount ${balClass}`,
            text: fmtSignedMoney(b.balance, state.currency),
          }),
        ]),
        el('div', { className: 'balance-card-foot' }, footChildren),
      ]),
    );
  }

  if (metrics.unnamedAttendees > 0) {
    const guestShare = metrics.basePaidShare;
    cardsWrap.appendChild(
      el('div', { className: 'balance-card' }, [
        el('div', { className: 'balance-card-top' }, [
          el('div', { className: 'balance-info' }, [
            el('div', {
              className: 'balance-name',
              text: `Otros ${metrics.unnamedAttendees} asistentes sin nombre`,
            }),
            el('div', {
              className: 'balance-meta',
              text: `Cuota base: ${fmtMoney(guestShare, state.currency)} cada uno`,
            }),
          ]),
          el('div', {
            className: `balance-amount${guestShare > 0.01 ? ' text-negative' : ''}`,
            text: fmtSignedMoney(-guestShare, state.currency),
          }),
        ]),
      ]),
    );
  }
}

function renderTemplatesSettings(): void {
  const grid = byId('templates-grid');
  clear(grid);
  for (const tpl of LIST_TEMPLATES) {
    const btn = el('button', { className: 'template-card', attrs: { type: 'button' } }, [
      el('strong', { text: tpl.label }),
      el('span', { text: tpl.description }),
    ]);
    btn.addEventListener('click', () => {
      state = cloneListState(tpl.state);
      filters = { group: '', status: 'all', assignedTo: '', search: '' };
      syncSettingsControls();
      recordChange('updated', `Plantilla: ${tpl.label}`);
      renderAll();
      switchTab('list');
      showToast(`Plantilla cargada: ${tpl.label}`, 'info');
    });
    grid.appendChild(btn);
  }
}

function renderProvidersSettings(): void {
  const fallbackEl = byId('provider-fallback-note');
  if (resolvedSync.fallbackReason) {
    fallbackEl.textContent = resolvedSync.fallbackReason;
    fallbackEl.hidden = false;
  } else {
    fallbackEl.hidden = true;
  }

  const list = byId('providers-list');
  clear(list);
  for (const provider of syncRegistry.listProviders()) {
    const isActive = provider.id === activeProvider.id;
    const badgeText = isActive
      ? 'Activo'
      : provider.isConfigured()
        ? 'Disponible'
        : 'No configurado';
    const card = el('div', { className: `provider-card${isActive ? ' is-active' : ''}` }, [
      el('div', { className: 'provider-card-head' }, [
        el('strong', { text: provider.label }),
        el('span', {
          className: `sync-pill ${isActive ? 'sync-pill-live' : 'sync-pill-offline'}`,
          text: badgeText,
        }),
      ]),
      el('p', { text: provider.description }),
    ]);
    if (!provider.isConfigured()) {
      card.appendChild(el('div', { className: 'provider-hint', text: provider.configurationHint() }));
    }
    list.appendChild(card);
  }

  const roomActions = byId('realtime-room-actions');
  roomActions.hidden = !activeProvider.supportsRealtime;
  byId('btn-leave-live-room').hidden = activeRoomId === null;
  byId('btn-create-live-room').textContent = activeRoomId
    ? 'Crear nueva sala en directo'
    : 'Crear sala en directo';
}

function syncSettingsControls(): void {
  const sym = currencySymbol(state.currency);
  document.querySelectorAll('.js-currency-symbol').forEach((n) => {
    n.textContent = sym;
  });
  byId<HTMLSelectElement>('currency-select').value = state.currency;
  byId<HTMLInputElement>('feat-budget').checked = state.features.enableBudget;
  byId<HTMLInputElement>('feat-units').checked = state.features.enableUnits;
  byId<HTMLInputElement>('feat-participants').checked = state.features.enableParticipants;
  byId<HTMLInputElement>('label-group').value = state.labels.groupLabel;
  byId<HTMLInputElement>('label-item').value = state.labels.itemLabel;
  byId<HTMLInputElement>('label-assigned').value = state.labels.assignedLabel;
}

function scheduleHashSync(immediate = false): void {
  if (activeView !== 'workspace' || activeRoomId !== null) return;
  if (hashSyncTimer !== null) {
    window.clearTimeout(hashSyncTimer);
    hashSyncTimer = null;
  }
  const runSync = async () => {
    hashSyncTimer = null;
    if (activeView !== 'workspace' || activeRoomId !== null) return;
    try {
      const nextHash = await encodeStateToHash(state);
      hashSyncFailed = false;
      if (window.location.hash !== nextHash) {
        history.replaceState(null, '', `${window.location.pathname}${window.location.search}${nextHash}`);
      }
    } catch {
      hashSyncFailed = true;
    }
  };
  if (immediate) {
    void runSync();
  } else {
    hashSyncTimer = window.setTimeout(() => {
      void runSync();
    }, 350);
  }
}

function renderAll(): void {
  const metrics = computeListMetrics(state, filters);
  renderHero(metrics);
  renderFilters(metrics);
  renderItemsCards(metrics);
  renderPeopleTab(metrics);
  renderActivityStrip();
  updateNotificationControls();
  scheduleHashSync();
}

/* ---------- Item Modal Helpers (Visual Pickers + Live Subtotal) ---------- */

function renderItemGroupPicker(): void {
  const wrap = byId('item-group-chips');
  const input = byId<HTMLInputElement>('item-group');
  clear(wrap);

  const groups = getUniqueGroups();
  if (selectedItemGroup && !groups.includes(selectedItemGroup) && !addingNewGroup) {
    groups.push(selectedItemGroup);
  }

  for (const g of groups) {
    const active = !addingNewGroup && selectedItemGroup === g;
    const btn = el('button', {
      className: `picker-chip${active ? ' is-active' : ''}`,
      text: g,
      attrs: { type: 'button' },
    });
    btn.addEventListener('click', () => {
      addingNewGroup = false;
      selectedItemGroup = g;
      input.hidden = true;
      input.value = g;
      renderItemGroupPicker();
    });
    wrap.appendChild(btn);
  }

  const newBtn = el('button', {
    className: `picker-chip picker-chip-new${addingNewGroup || groups.length === 0 ? ' is-active' : ''}`,
    text: '+ Nueva',
    attrs: { type: 'button' },
  });
  newBtn.addEventListener('click', () => {
    addingNewGroup = true;
    input.hidden = false;
    input.value = '';
    renderItemGroupPicker();
    input.focus();
  });
  wrap.appendChild(newBtn);

  input.hidden = !(addingNewGroup || groups.length === 0);
}

function renderItemAssigneePicker(): void {
  const wrap = byId('item-assigned-chips');
  clear(wrap);

  const noneBtn = el('button', {
    className: `picker-chip${selectedItemAssignee === '' ? ' is-active' : ''}`,
    text: 'Sin asignar',
    attrs: { type: 'button' },
  });
  noneBtn.addEventListener('click', () => {
    selectedItemAssignee = '';
    renderItemAssigneePicker();
  });
  wrap.appendChild(noneBtn);

  for (const p of sortedParticipantsOrganizersFirst()) {
    const org = isOrganizerName(p);
    const active = selectedItemAssignee === p;
    const btn = el('button', {
      className: `picker-chip${active ? ' is-active' : ''}`,
      text: org ? `★ ${p}` : p,
      attrs: { type: 'button' },
    });
    btn.addEventListener('click', () => {
      selectedItemAssignee = p;
      renderItemAssigneePicker();
    });
    wrap.appendChild(btn);
  }
}

function updateItemLinePreview(): void {
  const preview = byId('item-line-preview');
  if (!state.features.enableBudget) {
    preview.hidden = true;
    return;
  }
  const unitsRaw = Number(byId<HTMLInputElement>('item-units').value);
  const priceRaw = Number(byId<HTMLInputElement>('item-price').value);
  const units = state.features.enableUnits && Number.isFinite(unitsRaw) && unitsRaw >= 0 ? unitsRaw : 1;
  const price = Number.isFinite(priceRaw) && priceRaw >= 0 ? priceRaw : 0;
  const total = units * price;
  if (total <= 0) {
    preview.hidden = true;
    return;
  }
  preview.textContent = state.features.enableUnits && units !== 1
    ? `Total de esta línea: ${fmtNumber(units, Number.isInteger(units) ? 0 : 1)} × ${fmtMoney(price, state.currency)} = ${fmtMoney(total, state.currency)}`
    : `Total de esta línea: ${fmtMoney(total, state.currency)}`;
  preview.hidden = false;
}

function openItemModal(item?: ListItem): void {
  editingItemId = item ? item.id : null;
  setText('item-modal-title', item ? 'Editar elemento' : 'Añadir elemento');
  setText('lbl-item-name', `¿Qué ${state.labels.itemLabel.toLowerCase()}?`);
  setText('lbl-item-group', state.labels.groupLabel);
  setText('lbl-item-assigned', `¿Quién es ${state.labels.assignedLabel.toLowerCase()}?`);

  byId('item-units-field').hidden = !state.features.enableUnits;
  byId('item-price-field').hidden = !state.features.enableBudget;
  byId('item-assigned-field').hidden = !state.features.enableParticipants;

  byId<HTMLInputElement>('item-name').value = item ? item.name : '';
  byId<HTMLInputElement>('item-units').value = item ? String(item.units) : '1';
  byId<HTMLInputElement>('item-price').value = item && item.unitPrice > 0 ? String(item.unitPrice) : '';
  byId<HTMLInputElement>('item-note').value = item ? item.note : '';

  const groups = getUniqueGroups();
  selectedItemGroup = item ? item.group.trim() || 'General' : filters.group || groups[0] || '';
  addingNewGroup = groups.length === 0;
  byId<HTMLInputElement>('item-group').value = selectedItemGroup;

  selectedItemAssignee = item ? item.assignedTo : '';
  renderItemGroupPicker();
  renderItemAssigneePicker();
  updateItemLinePreview();

  byId('btn-delete-item-modal').hidden = !item;
  byId('item-modal').hidden = false;
  byId<HTMLInputElement>('item-name').focus();
}

function closeItemModal(): void {
  editingItemId = null;
  byId('item-modal').hidden = true;
}

/* ---------- Payment Rule Modal ---------- */

function syncPaymentRuleModalUI(): void {
  document.querySelectorAll<HTMLButtonElement>('.rule-option-card').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.ruleMode === draftRuleMode);
  });
  const amountField = byId('rule-amount-field');
  const amountLabel = byId('rule-amount-label');
  const sym = currencySymbol(state.currency);
  if (draftRuleMode === 'extra') {
    amountField.hidden = false;
    amountLabel.textContent = `Importe extra que asume (+${sym})`;
  } else if (draftRuleMode === 'fixed') {
    amountField.hidden = false;
    amountLabel.textContent = `Cantidad fija que paga (${sym})`;
  } else {
    amountField.hidden = true;
  }
}

function openPaymentRuleModal(personName: string): void {
  editingRulePerson = personName;
  const current = getParticipantRule(personName, state.paymentRules);
  draftRuleMode = current.mode;

  setText('rule-modal-title', `Ajustar pago de ${personName}`);
  byId<HTMLInputElement>('rule-amount-input').value =
    current.amount && current.amount > 0 ? String(current.amount) : '';
  byId<HTMLInputElement>('rule-reason-input').value = current.reason ?? '';

  const reasonChips = byId('rule-reason-chips');
  clear(reasonChips);
  for (const r of QUICK_REASONS) {
    const chip = el('button', {
      className: 'picker-chip',
      text: r,
      attrs: { type: 'button' },
    });
    chip.addEventListener('click', () => {
      byId<HTMLInputElement>('rule-reason-input').value = r;
    });
    reasonChips.appendChild(chip);
  }

  syncPaymentRuleModalUI();
  byId('payment-rule-modal').hidden = false;
}

function closePaymentRuleModal(): void {
  editingRulePerson = null;
  byId('payment-rule-modal').hidden = true;
}

/* ---------- Event & Share Modals ---------- */

function openEventModal(): void {
  byId<HTMLInputElement>('list-title').value = state.title;
  byId<HTMLInputElement>('list-date').value = state.date;
  byId<HTMLInputElement>('list-budget').value = state.budget > 0 ? String(state.budget) : '';
  byId('budget-input-field').hidden = !state.features.enableBudget;

  const locInput = byId<HTMLInputElement>('list-location');
  locInput.value = state.location;
  draftLocationPlace = state.locationPlace ? { ...state.locationPlace } : null;
  byId('btn-clear-location').hidden = !locInput.value;
  byId('location-status').hidden = true;
  byId('location-suggestions').hidden = true;

  byId('event-modal').hidden = false;
  byId<HTMLInputElement>('list-title').focus();
}

function closeEventModal(): void {
  byId('location-status').hidden = true;
  byId('location-suggestions').hidden = true;
  byId('event-modal').hidden = true;
}

async function populateShareSnapshotUrl(): Promise<void> {
  const desc = byId('share-modal-desc');
  const urlSection = byId('share-url-section');
  const urlInput = byId<HTMLInputElement>('share-url-input');
  lastShareUrl = await buildShareUrl(window.location.href, state);
  urlInput.value = lastShareUrl;
  urlSection.hidden = false;
  desc.textContent =
    'Enlace instantáneo sin servidor: lleva una copia comprimida de la lista dentro de la URL (#s=...).';
  urlInput.select();
}

async function populateShareLiveUrl(): Promise<void> {
  const desc = byId('share-modal-desc');
  const urlSection = byId('share-url-section');
  const urlInput = byId<HTMLInputElement>('share-url-input');
  const liveUrl = new URL(window.location.href);
  liveUrl.hash = `room=${activeRoomId}`;
  lastShareUrl = liveUrl.toString();
  urlInput.value = lastShareUrl;
  urlSection.hidden = false;
  desc.textContent =
    'Enlace en directo: cualquiera que lo abra verá y podrá tachar cambios en tiempo real.';
  urlInput.select();
}

async function openShareModal(): Promise<void> {
  const modal = byId('share-modal');
  const choiceBox = byId('share-choice-box');
  const desc = byId('share-modal-desc');
  const tip = byId('share-realtime-tip');
  const urlSection = byId('share-url-section');
  const guideWrap = byId('share-guide-btn-wrap');

  try {
    if (activeProvider.supportsRealtime && activeRoomId) {
      choiceBox.hidden = true;
      guideWrap.hidden = true;
      await populateShareLiveUrl();
      tip.textContent = `Proveedor activo: ${activeProvider.label}.`;
    } else if (activeProvider.supportsRealtime && !activeRoomId) {
      choiceBox.hidden = false;
      urlSection.hidden = true;
      guideWrap.hidden = true;
      desc.textContent = '';
      tip.textContent = `Proveedor listo: ${activeProvider.label}.`;
    } else {
      choiceBox.hidden = true;
      guideWrap.hidden = false;
      await populateShareSnapshotUrl();
      tip.textContent =
        'Este modo no guarda datos en ningún servidor. Si quieres tiempo real, conecta tu propio Firebase o Supabase.';
    }

    modal.hidden = false;
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'No se pudo generar el enlace.', 'error');
  }
}

function downloadFile(content: string, mime: string, filename: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a', { attrs: { href: url, download: filename } });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function isRunningStandalone(): boolean {
  const mq = window.matchMedia('(display-mode: standalone)').matches;
  const ios = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return mq || ios;
}

function setupInstallExperience(): void {
  const btn = byId<HTMLButtonElement>('btn-install-app');
  const modal = byId('install-modal');
  const closeBtn = byId<HTMLButtonElement>('btn-close-install-modal');
  const okBtn = byId<HTMLButtonElement>('btn-install-modal-ok');

  if (isRunningStandalone()) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;

  const closeModal = () => {
    modal.hidden = true;
  };

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    btn.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    btn.hidden = true;
    modal.hidden = true;
    showToast('TeamList instalada en tu pantalla de inicio.', 'success');
  });

  btn.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      await deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      if (choice.outcome === 'accepted') btn.hidden = true;
      return;
    }
    modal.hidden = false;
    closeBtn.focus();
  });

  closeBtn.addEventListener('click', closeModal);
  okBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
}

function bindPhotonAutocomplete(opts: {
  inputId: string;
  listId: string;
  statusId: string;
  clearBtnId: string;
  onSelect: (place: LocationPlace | null) => void;
}): void {
  const input = byId<HTMLInputElement>(opts.inputId);
  const list = byId<HTMLUListElement>(opts.listId);
  const status = byId(opts.statusId);
  const clearBtn = byId<HTMLButtonElement>(opts.clearBtnId);

  let timer: number | null = null;
  let controller: AbortController | null = null;

  input.addEventListener('input', () => {
    const val = input.value;
    clearBtn.hidden = !val;
    opts.onSelect(null);

    if (timer !== null) window.clearTimeout(timer);
    controller?.abort();

    const trimmed = val.trim();
    if (trimmed.length < 3 || trimmed.startsWith('https://')) {
      status.hidden = true;
      list.hidden = true;
      clear(list);
      return;
    }

    status.hidden = false;
    timer = window.setTimeout(async () => {
      controller = new AbortController();
      const results = await searchPlacesPhoton(trimmed, controller.signal);
      status.hidden = true;
      clear(list);
      if (results.length === 0) {
        list.hidden = true;
        return;
      }
      for (const place of results) {
        const btn = el('button', { className: 'suggestion-btn', attrs: { type: 'button' } }, [
          el('strong', { text: place.label }),
          ...(place.address ? [el('span', { text: place.address })] : []),
        ]);
        btn.addEventListener('click', () => {
          input.value = place.label;
          opts.onSelect(place);
          clearBtn.hidden = false;
          list.hidden = true;
        });
        list.appendChild(el('li', {}, [btn]));
      }
      list.hidden = false;
    }, 350);
  });

  clearBtn.addEventListener('click', () => {
    if (timer !== null) window.clearTimeout(timer);
    controller?.abort();
    input.value = '';
    opts.onSelect(null);
    clearBtn.hidden = true;
    status.hidden = true;
    list.hidden = true;
    clear(list);
    input.focus();
  });
}

async function loadRoomDirectly(roomId: string): Promise<void> {
  if (!activeProvider.supportsRealtime) {
    showToast(
      'Este enlace es una sala en directo. Configura Firebase o Supabase en esta instancia.',
      'info',
    );
    byId('sync-guide-modal').hidden = false;
    return;
  }
  try {
    const doc = await activeProvider.loadRoom(roomId);
    if (doc) {
      state = doc.state;
      roomVersion = doc.version;
      activityEvents = doc.activity;
      seenActivityIds = new Set(doc.activity.map((ev) => ev.id));
      syncSettingsControls();
      renderAll();
      switchTab('list');
      showView('workspace');
      connectToRoom(roomId);
      showToast('Sala en directo cargada.', 'success');
    } else {
      showToast('La sala no existe o ha expirado.', 'error');
    }
  } catch {
    setSyncStatus('error', 'No se pudo cargar la sala');
    showToast('No se pudo conectar con la sala en directo.', 'error');
  }
}

function bindEvents(): void {
  // Home & navigation
  byId('btn-go-home').addEventListener('click', () => showView('home'));
  byId('btn-settings-home').addEventListener('click', () => showView('home'));
  byId('btn-home-resume').addEventListener('click', () => {
    switchTab('list');
    showView('workspace');
  });
  byId('btn-home-start').addEventListener('click', openWizardStep1);
  byId('btn-wiz-back-home').addEventListener('click', () => showView('home'));
  byId('btn-wiz-back-step1').addEventListener('click', openWizardStep1);

  byId('btn-home-load').addEventListener('click', () => {
    const panel = byId('home-load-panel');
    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    byId('btn-home-load').setAttribute('aria-expanded', String(willOpen));
    if (willOpen) byId<HTMLInputElement>('home-link-input').focus();
  });

  byId('btn-home-import-json').addEventListener('click', () => {
    byId<HTMLInputElement>('import-file-input').click();
  });

  byId<HTMLFormElement>('home-load-link-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = byId<HTMLInputElement>('home-link-input');
    const parsed = parsePastedShareInput(input.value);
    if (!parsed) {
      showToast('Pega un enlace válido de TeamList (#s=... o #room=...).', 'error');
      return;
    }
    if (parsed.kind === 'room') {
      await loadRoomDirectly(parsed.roomId);
      input.value = '';
      return;
    }
    const loaded = await readStateFromHash(parsed.hash);
    if (!loaded) {
      showToast('El enlace compartido no es válido o está corrupto.', 'error');
      return;
    }
    state = loaded;
    filters = { group: '', status: 'all', assignedTo: '', search: '' };
    syncSettingsControls();
    renderAll();
    switchTab('list');
    showView('workspace');
    input.value = '';
    showToast('Lista compartida cargada en memoria.', 'success');
  });

  // Wizard Step 2 stepper & submit
  const wizAttInput = byId<HTMLInputElement>('wiz-attendees');
  byId('btn-wiz-att-minus').addEventListener('click', () => {
    const cur = Number(wizAttInput.value);
    wizAttInput.value = String(Math.max(0, (Number.isFinite(cur) ? cur : 0) - 1));
  });
  byId('btn-wiz-att-plus').addEventListener('click', () => {
    const cur = Number(wizAttInput.value);
    wizAttInput.value = String(Math.min(MAX_ATTENDEES, (Number.isFinite(cur) ? cur : 0) + 1));
  });

  byId<HTMLFormElement>('wizard-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const tpl = LIST_TEMPLATES.find((t) => t.id === wizardTemplateId) ?? LIST_TEMPLATES[0]!;
    const nextState = cloneListState(tpl.state);
    nextState.title = byId<HTMLInputElement>('wiz-title').value.trim().slice(0, 80) || tpl.state.title;
    nextState.date = byId<HTMLInputElement>('wiz-date').value;
    const locVal = byId<HTMLInputElement>('wiz-location').value.trim().slice(0, 80);
    nextState.location = locVal;
    nextState.locationPlace = locVal ? wizardLocationPlace : null;

    if (nextState.features.enableBudget) {
      const bVal = Number(byId<HTMLInputElement>('wiz-budget').value);
      nextState.budget = Number.isFinite(bVal) && bVal >= 0 ? Math.min(10_000_000, bVal) : 0;
    }

    if (nextState.features.enableParticipants) {
      const attVal = Number(wizAttInput.value);
      const parsedAtt = Number.isFinite(attVal) ? Math.round(attVal) : nextState.totalAttendees;
      nextState.totalAttendees = Math.min(MAX_ATTENDEES, Math.max(0, parsedAtt));
    }

    const keepSamples = byId<HTMLInputElement>('wiz-include-samples').checked;
    if (!keepSamples) {
      nextState.items = [];
      nextState.participants = [];
      nextState.organizers = [];
      nextState.paymentRules = {};
    } else if (nextState.totalAttendees < nextState.participants.length) {
      nextState.totalAttendees = nextState.participants.length;
    }

    if (activeRoomId) leaveLiveRoom();

    state = nextState;
    filters = { group: '', status: 'all', assignedTo: '', search: '' };
    syncSettingsControls();
    switchTab('list');
    showView('workspace');
    renderAll();
    scheduleHashSync(true);
    showToast(`Evento «${state.title}» listo. El enlace se actualiza solo.`, 'success');
  });

  // Sync guide modal
  const syncGuideModal = byId('sync-guide-modal');
  const closeSyncGuide = () => {
    syncGuideModal.hidden = true;
  };
  byId('btn-home-sync-guide').addEventListener('click', () => {
    syncGuideModal.hidden = false;
  });
  byId('btn-share-open-sync-guide').addEventListener('click', () => {
    byId('share-modal').hidden = true;
    syncGuideModal.hidden = false;
  });
  byId('btn-close-sync-guide').addEventListener('click', closeSyncGuide);
  byId('btn-sync-guide-ok').addEventListener('click', closeSyncGuide);
  syncGuideModal.addEventListener('click', (e) => {
    if (e.target === syncGuideModal) closeSyncGuide();
  });

  // On-demand share mode buttons
  byId('btn-activate-live-room').addEventListener('click', async () => {
    try {
      const createdId = await activeProvider.createRoom(
        state,
        getEffectiveActor(),
        localClientId,
      );
      const nextUrl = new URL(window.location.href);
      nextUrl.hash = `room=${createdId}`;
      history.replaceState(null, '', nextUrl.toString());
      connectToRoom(createdId);
      byId('share-choice-box').hidden = true;
      await populateShareLiveUrl();
      byId('share-realtime-tip').textContent = `Proveedor activo: ${activeProvider.label}.`;
      showToast('Sala en tiempo real activada.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'No se pudo activar la sala.', 'error');
    }
  });

  byId('btn-share-snapshot-only').addEventListener('click', async () => {
    try {
      byId('share-choice-box').hidden = true;
      await populateShareSnapshotUrl();
      byId('share-realtime-tip').textContent = 'Copia puntual sin servidor.';
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'No se pudo generar el enlace.', 'error');
    }
  });

  (['list', 'people', 'settings'] as const).forEach((t) => {
    byId(`tab-btn-${t}`).addEventListener('click', () => switchTab(t));
  });

  byId('btn-theme').addEventListener('click', () => {
    const nextIdx = (THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length;
    applyTheme(THEME_ORDER[nextIdx]!);
  });

  byId('btn-share-top').addEventListener('click', openShareModal);
  byId('btn-edit-event').addEventListener('click', openEventModal);
  byId('btn-open-add-desktop').addEventListener('click', () => openItemModal());
  byId('btn-fab-add').addEventListener('click', () => openItemModal());

  // Activity strip & notifications
  byId('btn-toggle-activity').addEventListener('click', () => {
    activityLogOpen = !activityLogOpen;
    byId('btn-toggle-activity').setAttribute('aria-expanded', String(activityLogOpen));
    byId('activity-log-drawer').hidden = !activityLogOpen;
  });
  byId('btn-notify-quick').addEventListener('click', toggleNotifications);
  byId('btn-toggle-notifications').addEventListener('click', toggleNotifications);

  // Filters
  document.querySelectorAll<HTMLButtonElement>('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = (btn.dataset.status as StatusFilter) || 'all';
      filters.status = next;
      document.querySelectorAll('.pill-btn').forEach((p) => {
        p.classList.toggle('is-active', p === btn);
      });
      renderAll();
    });
  });

  byId<HTMLInputElement>('filter-search').addEventListener('input', (e) => {
    filters.search = (e.target as HTMLInputElement).value;
    renderAll();
  });

  byId<HTMLSelectElement>('filter-assigned').addEventListener('change', (e) => {
    filters.assignedTo = (e.target as HTMLSelectElement).value;
    renderAll();
  });

  // Copy payment recap
  byId('btn-copy-recap').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(formatSettlementRecap(state));
      showToast('Resumen de pagos copiado para WhatsApp.', 'success');
    } catch {
      showToast('No se pudo copiar el resumen.', 'error');
    }
  });

  // People tab: X attendees stepper & add participant
  const setAttendees = (next: number) => {
    const clamped = Math.min(MAX_ATTENDEES, Math.max(state.participants.length, Math.round(next)));
    state.totalAttendees = clamped;
    recordChange('updated', `Asistentes: ${clamped}`);
    renderAll();
  };

  byId('btn-attendees-minus').addEventListener('click', () => {
    setAttendees(Math.max(state.totalAttendees, state.participants.length) - 1);
  });
  byId('btn-attendees-plus').addEventListener('click', () => {
    setAttendees(Math.max(state.totalAttendees, state.participants.length) + 1);
  });
  byId<HTMLInputElement>('input-total-attendees').addEventListener('change', (e) => {
    const raw = Number((e.target as HTMLInputElement).value);
    setAttendees(Number.isFinite(raw) ? raw : state.participants.length);
  });

  byId<HTMLFormElement>('add-participant-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = byId<HTMLInputElement>('new-participant-input');
    const orgCheck = byId<HTMLInputElement>('new-participant-organizer');
    const name = input.value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 50);
    if (!name) return;
    if (state.participants.length >= MAX_PARTICIPANTS) {
      showToast(`Máximo ${MAX_PARTICIPANTS} personas con nombre.`, 'error');
      return;
    }
    if (state.participants.some((p) => normalizeSearch(p) === normalizeSearch(name))) {
      input.value = '';
      showToast('Esa persona ya está en la lista.', 'info');
      return;
    }
    state.participants.push(name);
    if (orgCheck.checked) state.organizers.push(name);
    if (state.totalAttendees < state.participants.length) {
      state.totalAttendees = state.participants.length;
    }
    input.value = '';
    orgCheck.checked = false;
    input.focus();
    recordChange('updated', `Añadido ${name}`);
    renderAll();
  });

  byId('btn-enable-participants-cta').addEventListener('click', () => {
    state.features.enableParticipants = true;
    syncSettingsControls();
    renderAll();
  });

  // Payment rule modal
  const ruleModal = byId('payment-rule-modal');
  byId('btn-close-rule-modal').addEventListener('click', closePaymentRuleModal);
  byId('btn-cancel-rule').addEventListener('click', closePaymentRuleModal);
  ruleModal.addEventListener('click', (e) => {
    if (e.target === ruleModal) closePaymentRuleModal();
  });

  document.querySelectorAll<HTMLButtonElement>('.rule-option-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      draftRuleMode = (btn.dataset.ruleMode as PaymentRuleMode) || 'equal';
      syncPaymentRuleModalUI();
      if (draftRuleMode === 'extra' || draftRuleMode === 'fixed') {
        byId<HTMLInputElement>('rule-amount-input').focus();
      }
    });
  });

  byId('btn-reset-rule').addEventListener('click', () => {
    if (!editingRulePerson) return;
    delete state.paymentRules[editingRulePerson];
    recordChange('updated', `Pago normal: ${editingRulePerson}`);
    closePaymentRuleModal();
    renderAll();
    showToast('Pago restablecido a «Igual que todos».', 'info');
  });

  byId<HTMLFormElement>('payment-rule-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!editingRulePerson) return;
    const reason = byId<HTMLInputElement>('rule-reason-input').value.trim().slice(0, 60);
    const amountRaw = Number(byId<HTMLInputElement>('rule-amount-input').value);
    const amount = Number.isFinite(amountRaw) && amountRaw >= 0
      ? Math.min(1_000_000, Math.round(amountRaw * 100) / 100)
      : 0;

    if (draftRuleMode === 'equal' && !reason) {
      delete state.paymentRules[editingRulePerson];
    } else {
      const rule: ParticipantPaymentRule = { mode: draftRuleMode };
      if (draftRuleMode === 'extra' || draftRuleMode === 'fixed') rule.amount = amount;
      if (reason) rule.reason = reason;
      state.paymentRules[editingRulePerson] = rule;
    }

    recordChange('updated', `Ajuste pago: ${editingRulePerson}`);
    closePaymentRuleModal();
    renderAll();
    showToast('Ajuste de pago guardado.', 'success');
  });

  // Settings tab
  byId<HTMLSelectElement>('currency-select').addEventListener('change', (e) => {
    state.currency = (e.target as HTMLSelectElement).value as CurrencyCode;
    syncSettingsControls();
    recordChange('updated', `Moneda: ${state.currency}`);
    renderAll();
  });

  (['feat-budget', 'feat-units', 'feat-participants'] as const).forEach((id) => {
    byId<HTMLInputElement>(id).addEventListener('change', () => {
      state.features = {
        enableBudget: byId<HTMLInputElement>('feat-budget').checked,
        enableUnits: byId<HTMLInputElement>('feat-units').checked,
        enableParticipants: byId<HTMLInputElement>('feat-participants').checked,
      };
      recordChange('updated', 'Módulos actualizados');
      renderAll();
    });
  });

  (['label-group', 'label-item', 'label-assigned'] as const).forEach((id) => {
    byId<HTMLInputElement>(id).addEventListener('input', () => {
      state.labels = {
        groupLabel: byId<HTMLInputElement>('label-group').value.trim().slice(0, 32) || 'Categoría',
        itemLabel: byId<HTMLInputElement>('label-item').value.trim().slice(0, 32) || 'Artículo',
        assignedLabel: byId<HTMLInputElement>('label-assigned').value.trim().slice(0, 32) || 'Responsable',
      };
      renderAll();
    });
  });

  byId<HTMLInputElement>('input-actor-name').addEventListener('input', (e) => {
    actorName = (e.target as HTMLInputElement).value.slice(0, 40);
  });

  byId('btn-create-live-room').addEventListener('click', openShareModal);
  byId('btn-leave-live-room').addEventListener('click', leaveLiveRoom);
  byId('btn-print').addEventListener('click', () => window.print());

  byId('btn-export-csv').addEventListener('click', () => {
    downloadFile(
      exportListToCsv(state),
      'text/csv;charset=utf-8',
      `teamlist-${new Date().toISOString().slice(0, 10)}.csv`,
    );
    showToast('CSV exportado (compatible con Excel).', 'success');
  });

  byId('btn-export-json').addEventListener('click', () => {
    downloadFile(
      serializeListJson(state),
      'application/json;charset=utf-8',
      `teamlist-${new Date().toISOString().slice(0, 10)}.json`,
    );
    showToast('Lista exportada a JSON.', 'success');
  });

  const fileInput = byId<HTMLInputElement>('import-file-input');
  byId('btn-import-json').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const res = parseListJson(await file.text());
      if (!res.ok) {
        showToast(res.error, 'error');
        return;
      }
      state = res.state;
      filters = { group: '', status: 'all', assignedTo: '', search: '' };
      syncSettingsControls();
      recordChange('updated', 'Lista importada');
      renderAll();
      switchTab('list');
      showView('workspace');
      showToast('Lista cargada en memoria.', 'success');
    } catch {
      showToast('No se pudo leer el archivo JSON.', 'error');
    }
  });

  byId('btn-new-blank').addEventListener('click', () => {
    const blank = LIST_TEMPLATES.find((t) => t.id === 'blank')!;
    state = cloneListState(blank.state);
    filters = { group: '', status: 'all', assignedTo: '', search: '' };
    syncSettingsControls();
    recordChange('updated', 'Nueva lista vacía');
    renderAll();
    switchTab('list');
    showToast('Nueva lista vacía creada.', 'info');
  });

  // Event modal
  const eventModal = byId('event-modal');
  byId('btn-close-event-modal').addEventListener('click', closeEventModal);
  byId('btn-cancel-event').addEventListener('click', closeEventModal);
  eventModal.addEventListener('click', (e) => {
    if (e.target === eventModal) closeEventModal();
  });

  byId<HTMLFormElement>('event-form').addEventListener('submit', (e) => {
    e.preventDefault();
    state.title = byId<HTMLInputElement>('list-title').value.trim().slice(0, 80) || 'Nueva lista';
    state.date = byId<HTMLInputElement>('list-date').value;
    const locVal = byId<HTMLInputElement>('list-location').value.trim().slice(0, 80);
    state.location = locVal;
    state.locationPlace = locVal ? draftLocationPlace : null;
    const bVal = Number(byId<HTMLInputElement>('list-budget').value);
    state.budget = Number.isFinite(bVal) && bVal >= 0 ? Math.min(10_000_000, bVal) : 0;

    closeEventModal();
    recordChange('updated', state.title);
    renderAll();
    showToast('Detalles guardados.', 'success');
  });

  bindPhotonAutocomplete({
    inputId: 'list-location',
    listId: 'location-suggestions',
    statusId: 'location-status',
    clearBtnId: 'btn-clear-location',
    onSelect: (place) => {
      draftLocationPlace = place;
    },
  });

  bindPhotonAutocomplete({
    inputId: 'wiz-location',
    listId: 'wiz-location-suggestions',
    statusId: 'wiz-location-status',
    clearBtnId: 'btn-wiz-clear-location',
    onSelect: (place) => {
      wizardLocationPlace = place;
    },
  });

  // Item modal steppers & live preview
  const unitsInput = byId<HTMLInputElement>('item-units');
  const priceInput = byId<HTMLInputElement>('item-price');
  byId('btn-units-minus').addEventListener('click', () => {
    const cur = Number(unitsInput.value);
    unitsInput.value = String(Math.max(0, (Number.isFinite(cur) ? cur : 1) - 1));
    updateItemLinePreview();
  });
  byId('btn-units-plus').addEventListener('click', () => {
    const cur = Number(unitsInput.value);
    unitsInput.value = String(Math.min(100_000, (Number.isFinite(cur) ? cur : 0) + 1));
    updateItemLinePreview();
  });
  unitsInput.addEventListener('input', updateItemLinePreview);
  priceInput.addEventListener('input', updateItemLinePreview);

  const itemModal = byId('item-modal');
  byId('btn-close-item-modal').addEventListener('click', closeItemModal);
  byId('btn-cancel-item').addEventListener('click', closeItemModal);
  itemModal.addEventListener('click', (e) => {
    if (e.target === itemModal) closeItemModal();
  });

  byId('btn-delete-item-modal').addEventListener('click', () => {
    if (!editingItemId) return;
    const existing = state.items.find((i) => i.id === editingItemId);
    state.items = state.items.filter((i) => i.id !== editingItemId);
    closeItemModal();
    if (existing) recordChange('deleted', existing.name);
    renderAll();
    showToast('Elemento eliminado.', 'info');
  });

  byId<HTMLFormElement>('item-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = byId<HTMLInputElement>('item-name').value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 80);
    if (!name) return;

    const groupInputVal = byId<HTMLInputElement>('item-group').value.trim().slice(0, 50);
    const group = (addingNewGroup || !selectedItemGroup ? groupInputVal : selectedItemGroup) || 'General';
    const uVal = Number(unitsInput.value);
    const pVal = Number(priceInput.value);
    const units = Number.isFinite(uVal) && uVal >= 0 ? Math.min(100_000, uVal) : 1;
    const unitPrice = Number.isFinite(pVal) && pVal >= 0 ? Math.min(1_000_000, pVal) : 0;
    const assignedTo = selectedItemAssignee.trim().slice(0, 50);
    const note = byId<HTMLInputElement>('item-note').value.trim().slice(0, 160);

    if (editingItemId) {
      const target = state.items.find((i) => i.id === editingItemId);
      if (target) {
        target.name = name;
        target.group = group;
        target.units = units;
        target.unitPrice = unitPrice;
        target.assignedTo = assignedTo;
        target.note = note;
        recordChange('edited', name);
        showToast('Cambios guardados.', 'success');
      }
    } else {
      if (state.items.length >= MAX_ITEMS) {
        showToast(`Máximo ${MAX_ITEMS} elementos por lista.`, 'error');
        return;
      }
      state.items.push({
        id: makeId('it'),
        group,
        name,
        units,
        unitPrice,
        done: false,
        assignedTo,
        note,
      });
      recordChange('added', name);
      showToast('Elemento añadido.', 'success');
    }

    closeItemModal();
    renderAll();
  });

  // Share modal
  const shareModal = byId('share-modal');
  byId('btn-close-share-modal').addEventListener('click', () => {
    shareModal.hidden = true;
  });
  shareModal.addEventListener('click', (e) => {
    if (e.target === shareModal) shareModal.hidden = true;
  });

  byId('btn-copy-share-url').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(lastShareUrl);
      showToast('Enlace copiado.', 'success');
    } catch {
      showToast('Copia manualmente el enlace seleccionado.', 'info');
    }
  });

  byId('btn-copy-wa-modal').addEventListener('click', async () => {
    try {
      const text = formatWhatsAppSummary(state, lastShareUrl || undefined);
      await navigator.clipboard.writeText(text);
      showToast('Resumen listo para pegar en WhatsApp.', 'success');
    } catch {
      showToast('No se pudo copiar el resumen.', 'error');
    }
  });

  byId('btn-open-wa').addEventListener('click', () => {
    const text = formatWhatsAppSummary(state, lastShareUrl || undefined);
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  });

  // Global ESC closes modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!shareModal.hidden) shareModal.hidden = true;
    if (!itemModal.hidden) closeItemModal();
    if (!ruleModal.hidden) closePaymentRuleModal();
    if (!eventModal.hidden) closeEventModal();
    if (!byId('sync-guide-modal').hidden) byId('sync-guide-modal').hidden = true;
    if (!byId('install-modal').hidden) byId('install-modal').hidden = true;
  });

  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (theme === 'system') applyTheme('system');
  });

  window.addEventListener('beforeunload', (e) => {
    if (activeView === 'workspace' && activeRoomId === null && hashSyncFailed) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

function registerServiceWorker(): void {
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  applyTheme(theme);
  setSyncStatus('offline');
  renderHomeProviderInfo();
  renderWizardTemplates();
  renderTemplatesSettings();
  renderProvidersSettings();
  setupInstallExperience();
  bindEvents();

  const roomIdFromHash = extractRoomIdFromHash(window.location.hash);
  if (roomIdFromHash) {
    await loadRoomDirectly(roomIdFromHash);
    registerServiceWorker();
    return;
  }

  if (window.location.hash.includes('s=')) {
    const loaded = await readStateFromHash(window.location.hash);
    if (loaded) {
      state = loaded;
      syncSettingsControls();
      renderAll();
      switchTab('list');
      showView('workspace');
      showToast('Lista compartida cargada en memoria.', 'success');
      registerServiceWorker();
      return;
    }
    showToast('El enlace compartido no es válido o está corrupto.', 'error');
  }

  syncSettingsControls();
  renderAll();
  showView('home');
  registerServiceWorker();
});
