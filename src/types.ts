export type CurrencyCode = 'EUR' | 'USD' | 'GBP';

export type ThemeMode = 'system' | 'dark' | 'light';

export type StatusFilter = 'all' | 'pending' | 'done';

export type PaymentRuleMode = 'equal' | 'exempt' | 'extra' | 'fixed';

export interface ParticipantPaymentRule {
  mode: PaymentRuleMode;
  amount?: number;
  reason?: string;
}

export interface LocationPlace {
  label: string;
  address?: string;
  lat?: number;
  lon?: number;
}

export interface ListFeatures {
  enableBudget: boolean;
  enableUnits: boolean;
  enableParticipants: boolean;
}

export interface ListLabels {
  groupLabel: string;
  itemLabel: string;
  assignedLabel: string;
}

export interface ListItem {
  id: string;
  group: string;
  name: string;
  units: number;
  unitPrice: number;
  done: boolean;
  assignedTo: string;
  note: string;
}

export interface TeamListState {
  title: string;
  date: string;
  location: string;
  locationPlace: LocationPlace | null;
  currency: CurrencyCode;
  budget: number;
  features: ListFeatures;
  labels: ListLabels;
  /** X: total people sharing the event and splitting costs (>= participants.length). */
  totalAttendees: number;
  /** Named attendees inside X (buyers, assignees, or anyone you want to track). */
  participants: string[];
  /** Y: organizers inside participants (always Y subset of X). */
  organizers: string[];
  /** Optional custom payment rules keyed by participant name. */
  paymentRules: Record<string, ParticipantPaymentRule>;
  items: ListItem[];
}

export interface ListFilters {
  group: string;
  status: StatusFilter;
  assignedTo: string;
  search: string;
}

export interface ParticipantBalance {
  name: string;
  isOrganizer: boolean;
  paymentRule: ParticipantPaymentRule;
  assignedCount: number;
  doneCount: number;
  paidTotal: number;
  fairShare: number;
  projectedShare: number;
  balance: number;
}

export interface SettlementTransfer {
  from: string;
  to: string;
  amount: number;
  /** Number of unnamed attendees repeating this transfer when grouped. */
  count?: number;
}

export interface ItemGroup {
  name: string;
  items: ListItem[];
  totalCost: number;
  doneCount: number;
}

export interface ListMetrics {
  totalItems: number;
  doneItems: number;
  progressPercent: number;
  totalCost: number;
  purchasedCost: number;
  attributedPaidCost: number;
  unassignedPaidCost: number;
  budget: number;
  budgetRemaining: number;
  budgetUsedPercent: number;
  effectiveAttendees: number;
  organizerCount: number;
  unnamedAttendees: number;
  basePaidShare: number;
  baseProjectedShare: number;
  costPerParticipant: number;
  rulesAdjustedNote: string | null;
  groups: ItemGroup[];
  uniqueGroups: string[];
  groupCounts: Record<string, number>;
  balances: ParticipantBalance[];
  transfers: SettlementTransfer[];
}

export interface ListTemplate {
  id: string;
  label: string;
  description: string;
  state: TeamListState;
}
