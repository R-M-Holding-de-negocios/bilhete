import type { Manifest, QueuedScan } from "./doorOffline";
export type User = {
  id: string;
  name: string;
  email: string;
  is_platform_admin: boolean;
  has_cpf: boolean;
  created_at: string;
};

export type OrganizerStatus = "pending" | "approved" | "rejected" | "suspended";

export type Organizer = {
  id: string;
  name: string;
  legal_name: string;
  document_type: "cpf" | "cnpj";
  document: string;
  phone: string;
  city: string;
  status: OrganizerStatus;
  status_reason: string;
  wallet_id: string;
  created_at: string;
  role?: string;
  owner_name?: string;
  owner_email?: string;
};

export type OrganizerInput = Pick<
  Organizer,
  "name" | "legal_name" | "document_type" | "document" | "phone" | "city"
>;

export type Lot = {
  id: string;
  name: string;
  price_cents: number;
  quantity: number;
  sold: number;
  sales_start: string | null;
  sales_end: string | null;
};

export type LotInput = Omit<Lot, "id" | "sold">;

export type TicketType = { id: string; name: string; description: string; lots: Lot[] };

export type EventStatus = "draft" | "published" | "suspended" | "cancelled";

/** Andamento dos estornos de um evento cancelado. */
export type EventCancellation = {
  status: EventStatus;
  cancel_reason: string;
  cancelled_at: string | null;
  refunded: number;
  to_refund: number;
  failed_jobs: number;
  refund_cents: number;
};

export type MonitorCheck = { key: string; value: number; text: string };

export type EventItem = {
  id: string;
  organizer_id: string;
  slug: string;
  title: string;
  description: string;
  venue_name: string;
  address: string;
  city: string;
  state: string;
  starts_at: string;
  ends_at: string | null;
  cover_image: string;
  fee_payer: "buyer" | "organizer";
  transfer_cutoff_minutes: number;
  status: EventStatus;
  cancel_reason: string;
  organizer_name?: string;
  min_price_cents?: number | null;
  sold?: number;
  capacity?: number;
  ticket_types?: TicketType[];
};

export type EventInput = Pick<
  EventItem,
  | "title"
  | "description"
  | "venue_name"
  | "address"
  | "city"
  | "state"
  | "starts_at"
  | "ends_at"
  | "cover_image"
  | "fee_payer"
  | "transfer_cutoff_minutes"
>;

export type PublicLot = {
  id: string;
  name: string;
  price_cents: number;
  state: "on_sale" | "upcoming" | "ended" | "sold_out";
  sales_start: string | null;
  sales_end: string | null;
};

export type PublicTicketType = { id: string; name: string; description: string; lots: PublicLot[] };

export type CartItem = { lot_id: string; quantity: number };

export type OrderItem = { description: string; quantity: number; unit_price_cents: number };

export type Quote = {
  items: OrderItem[];
  subtotal_cents: number;
  discount_cents: number;
  fee_cents: number;
  total_cents: number;
  fee_payer: "buyer" | "organizer";
  coupon_code: string;
};

export type EventSummary = {
  id: string;
  slug: string;
  title: string;
  venue_name: string;
  city: string;
  starts_at: string;
};

export type Ticket = { id: string; code: string; status: "valid" | "used" | "cancelled"; description: string };

export type UserTicket = Ticket & {
  order_id: string;
  used_at: string | null;
  /** O evento já terminou. */
  past: boolean;
  /** O produtor cancelou o evento (ingresso cancelado, compra estornada). */
  event_cancelled: boolean;
  event: EventSummary;
};

export type OrderStatus = "pending" | "paid" | "expired" | "cancelled" | "refunded" | "needs_refund";

export type PaymentMethod = "pix" | "card";

export type Payment = {
  id: string;
  provider: "asaas" | "fake";
  method: PaymentMethod;
  status: "pending" | "confirmed" | "refunded" | "chargeback" | "cancelled" | "overdue";
  value_cents: number;
  invoice_url: string;
  pix_payload: string;
  created_at: string;
};

export type RefundRequest = {
  status: "open" | "approved" | "rejected" | "withdrawn";
  reason: string;
  response: string;
  created_at: string;
  decided_at: string | null;
};

export type AdminRefundRequest = {
  id: string;
  status: RefundRequest["status"];
  reason: string;
  response: string;
  created_at: string;
  decided_at: string | null;
  decided_by: string;
  order_id: string;
  order_status: OrderStatus;
  total_cents: number;
  fee_cents: number;
  fee_payer: "buyer" | "organizer";
  paid_at: string | null;
  method: "" | PaymentMethod;
  event_title: string;
  event_starts_at: string;
  organizer: string;
  buyer_name: string;
  buyer_email: string;
  tickets: number;
  tickets_used: number;
};

export type Order = {
  id: string;
  status: OrderStatus;
  subtotal_cents: number;
  discount_cents: number;
  fee_cents: number;
  total_cents: number;
  fee_payer: "buyer" | "organizer";
  expires_at: string;
  paid_at: string | null;
  created_at: string;
  event: EventSummary;
  items?: OrderItem[];
  tickets?: Ticket[];
  payment?: Payment;
  /** Quem vendeu (só no pedido aberto). CNPJ vazio quando o produtor é pessoa física. */
  seller?: { name: string; legal_name: string; cnpj: string };
  /** Último pedido de cancelamento (só no pedido aberto). */
  refund_request?: RefundRequest;
  /** Há um pedido de cancelamento em análise. */
  refund_open: boolean;
};

export type Coupon = {
  id: string;
  code: string;
  discount_type: "percent" | "fixed";
  discount_value: number;
  max_uses: number | null;
  used: number;
  valid_until: string | null;
  active: boolean;
};

export type CouponInput = Pick<Coupon, "code" | "discount_type" | "discount_value" | "max_uses" | "valid_until">;

export type DoorEvent = {
  id: string;
  title: string;
  venue_name: string;
  starts_at: string;
  tickets: number;
  checked_in: number;
  offline_conflicts: number;
};

export type CheckinResult = {
  result: "ok" | "already_used" | "cancelled" | "wrong_event" | "not_found";
  description?: string;
  holder_name?: string;
  used_at?: string;
};

export type Role = "admin" | "finance" | "door";

export type SalesTotals = {
  paid_orders: number;
  tickets_sold: number;
  gross_cents: number;
  discount_cents: number;
  fee_cents: number;
  net_cents: number;
  refunded_orders: number;
  refunded_cents: number;
  pending_orders: number;
  needs_refund: number;
  checked_in: number;
};

export type LotSales = {
  lot_id: string;
  ticket_type: string;
  lot: string;
  price_cents: number;
  quantity: number;
  paid: number;
  reserved: number;
  revenue_cents: number;
};

export type Sales = { totals: SalesTotals; lots: LotSales[]; days: { day: string; tickets: number; cents: number }[] };

export type ProducerOrder = {
  id: string;
  created_at: string;
  paid_at: string | null;
  status: OrderStatus;
  buyer_name: string;
  buyer_email: string;
  tickets: number;
  total_cents: number;
  net_cents: number;
  coupon_code: string;
  method: "pix" | "card" | "free" | "";
  promoter: string;
  checked_in: number;
  description: string;
};

export type Finance = {
  totals: SalesTotals;
  events: (SalesTotals & { event_id: string; title: string; starts_at: string; status: EventStatus })[];
  methods: { method: "pix" | "card"; orders: number; cents: number }[];
};

export type Member = { user_id: string; name: string; email: string; role: Role; created_at: string };

export type TicketView = {
  id: string;
  code: string;
  status: Ticket["status"];
  description: string;
  used_at: string | null;
  event_id: string;
  event_slug: string;
  event_title: string;
  venue_name: string;
  address: string;
  city: string;
  starts_at: string;
  transfer_until: string;
  pending_transfer_to: string | null;
};

export type Transfer = {
  id: string;
  ticket_id: string;
  direction: "in" | "out";
  other_name: string;
  other_email: string;
  event_title: string;
  event_starts_at: string;
  description: string;
  status: "pending" | "accepted" | "cancelled";
  created_at: string;
  resolved_at: string | null;
};

export type PromoterStats = {
  paid_orders: number;
  tickets: number;
  sales_cents: number;
  pending_cents: number;
  released_cents: number;
  cancelled_orders: number;
};

export type Promoter = {
  id: string;
  event_id: string;
  event_title: string;
  event_slug: string;
  event_starts_at: string;
  name: string;
  email: string;
  code: string;
  commission_bps: number;
  active: boolean;
  link: string;
  organizer_name?: string;
  stats: PromoterStats;
};

export type PromoterInput = { name: string; email: string; code: string; commission_bps: number; active?: boolean };

export type PromoterSale = {
  created_at: string;
  event_title: string;
  tickets: number;
  base_cents: number;
  amount_cents: number;
  status: "pending" | "released" | "cancelled";
  release_at: string;
  buyer: string;
};

export type SiteConfig = { payment_gateway: "asaas" | "fake"; requires_wallet: boolean; fee_bps: number };

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

// Conta que esta aba acha que está conectada. O servidor recusa a chamada (session_changed) se a sessão
// do navegador for de outra conta (login com outra conta em outra aba).
let account: string | null = null;
let onSessionChanged: () => void = () => {};
export function setAccount(id: string | null, onChanged: () => void) {
  account = id;
  onSessionChanged = onChanged;
}

async function send<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response;
  const headers = new Headers(init.headers);
  if (account) headers.set("X-Account", account);
  try {
    res = await fetch(`/api${path}`, { credentials: "same-origin", ...init, headers });
  } catch {
    throw new ApiError(0, "network", "Sem conexão com o servidor. Verifique sua internet e tente de novo.");
  }

  if (res.status === 204) return undefined as T;

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (data?.error?.code === "session_changed") onSessionChanged();
    if (res.status === 429) {
      throw new ApiError(429, "rate_limited", "Muitas tentativas. Aguarde um minuto e tente de novo.");
    }
    throw new ApiError(
      res.status,
      data?.error?.code ?? "unknown",
      data?.error?.message ?? "Algo deu errado. Tente novamente em instantes.",
    );
  }
  return data as T;
}

function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  return send<T>(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const api = {
  config: () => request<SiteConfig>("GET", "/config"),

  // Conta
  me: () => request<{ user: User }>("GET", "/auth/me"),
  login: (email: string, password: string) =>
    request<{ user: User }>("POST", "/auth/login", { email, password }),
  register: (name: string, email: string, password: string) =>
    request<{ user: User }>("POST", "/auth/register", { name, email, password }),
  forgotPassword: (email: string) => request<void>("POST", "/auth/forgot-password", { email }),
  resetPassword: (token: string, password: string) => request<void>("POST", "/auth/reset-password", { token, password }),
  changePassword: (current_password: string, new_password: string) =>
    request<void>("POST", "/auth/change-password", { current_password, new_password }),
  myDataUrl: "/api/auth/my-data",
  logout: () => request<void>("POST", "/auth/logout"),

  // Vitrine
  publicEvents: () => request<{ events: EventItem[] }>("GET", "/events"),
  publicEvent: (slug: string) =>
    request<{ event: EventItem; ticket_types: PublicTicketType[] }>("GET", `/events/${encodeURIComponent(slug)}`),

  // Compra
  quote: (event_id: string, items: CartItem[], coupon_code: string) =>
    request<{ quote: Quote }>("POST", "/quote", { event_id, items, coupon_code }),
  createOrder: (event_id: string, items: CartItem[], coupon_code: string, promoter_code: string) =>
    request<{ order: Order }>("POST", "/orders/", { event_id, items, coupon_code, promoter_code }),
  /** Uma página de "Meus pedidos". Sem all, os nunca pagos ficam de fora e vêm só contados em hidden. */
  orders: (offset = 0, all = false) =>
    request<{ orders: Order[]; has_more: boolean; hidden: number }>(
      "GET",
      `/orders/?offset=${offset}${all ? "&all=1" : ""}`,
    ),
  order: (id: string) => request<{ order: Order }>("GET", `/orders/${id}`),
  cancelOrder: (id: string) => request<{ order: Order }>("POST", `/orders/${id}/cancel`),
  requestRefund: (id: string, reason: string) => request<{ status: string }>("POST", `/orders/${id}/refund-request`, { reason }),
  withdrawRefund: (id: string) => request<void>("POST", `/orders/${id}/refund-request/withdraw`),
  payOrder: (id: string, method: PaymentMethod, cpf: string) =>
    request<{ payment: Payment }>("POST", `/orders/${id}/pay`, { method, cpf }),
  devPayOrder: (id: string) => request<{ order: Order }>("POST", `/orders/${id}/dev-pay`),
  tickets: () => request<{ tickets: UserTicket[] }>("GET", "/tickets"),

  // Cupons (produtor)
  coupons: (org: string, eventId: string) =>
    request<{ coupons: Coupon[] }>("GET", `/organizers/${org}/events/${eventId}/coupons`),
  createCoupon: (org: string, eventId: string, input: CouponInput) =>
    request<{ coupon: Coupon }>("POST", `/organizers/${org}/events/${eventId}/coupons`, input),
  setCouponActive: (org: string, id: string, active: boolean) =>
    request<void>("POST", `/organizers/${org}/coupons/${id}/active`, { active }),

  // Produtor
  myOrganizers: () => request<{ organizers: Organizer[] }>("GET", "/organizers/mine"),
  applyOrganizer: (input: OrganizerInput) => request<{ organizer: Organizer }>("POST", "/organizers/", input),
  events: (org: string) => request<{ events: EventItem[] }>("GET", `/organizers/${org}/events`),
  event: (org: string, id: string) => request<{ event: EventItem }>("GET", `/organizers/${org}/events/${id}`),
  createEvent: (org: string, input: EventInput) =>
    request<{ event: EventItem }>("POST", `/organizers/${org}/events`, input),
  updateEvent: (org: string, id: string, input: EventInput) =>
    request<{ event: EventItem }>("PUT", `/organizers/${org}/events/${id}`, input),
  publishEvent: (org: string, id: string) => request<void>("POST", `/organizers/${org}/events/${id}/publish`),
  unpublishEvent: (org: string, id: string) => request<void>("POST", `/organizers/${org}/events/${id}/unpublish`),
  cancelEvent: (org: string, id: string, reason: string) =>
    request<{ cancellation: EventCancellation; pending_cancelled: number }>("POST", `/organizers/${org}/events/${id}/cancel`, { reason }),
  eventCancellation: (org: string, id: string) =>
    request<{ cancellation: EventCancellation }>("GET", `/organizers/${org}/events/${id}/cancellation`),
  createTicketType: (org: string, eventId: string, name: string, description: string) =>
    request<{ ticket_type: TicketType }>("POST", `/organizers/${org}/events/${eventId}/ticket-types`, {
      name,
      description,
    }),
  updateTicketType: (org: string, id: string, name: string, description: string) =>
    request<void>("PUT", `/organizers/${org}/ticket-types/${id}`, { name, description }),
  deleteTicketType: (org: string, id: string) => request<void>("DELETE", `/organizers/${org}/ticket-types/${id}`),
  createLot: (org: string, ticketTypeId: string, input: LotInput) =>
    request<{ lot: Lot }>("POST", `/organizers/${org}/ticket-types/${ticketTypeId}/lots`, input),
  updateLot: (org: string, id: string, input: LotInput) =>
    request<{ lot: Lot }>("PUT", `/organizers/${org}/lots/${id}`, input),
  deleteLot: (org: string, id: string) => request<void>("DELETE", `/organizers/${org}/lots/${id}`),
  uploadImage: (org: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return send<{ url: string }>(`/organizers/${org}/uploads`, { method: "POST", body: form });
  },

  // Painel do produtor
  sales: (org: string, eventId: string) => request<Sales>("GET", `/organizers/${org}/events/${eventId}/sales`),
  eventOrders: (org: string, eventId: string, status: string, q: string) =>
    request<{ orders: ProducerOrder[] }>(
      "GET",
      `/organizers/${org}/events/${eventId}/orders?status=${status}&q=${encodeURIComponent(q)}`,
    ),
  ordersCsvUrl: (org: string, eventId: string) => `/api/organizers/${org}/events/${eventId}/orders.csv`,
  finance: (org: string) => request<Finance>("GET", `/organizers/${org}/finance`),
  members: (org: string) => request<{ members: Member[] }>("GET", `/organizers/${org}/members`),
  addMember: (org: string, email: string, role: Role) =>
    request<{ member: Member }>("POST", `/organizers/${org}/members`, { email, role }),
  updateMember: (org: string, userId: string, role: Role) =>
    request<void>("PUT", `/organizers/${org}/members/${userId}`, { role }),
  removeMember: (org: string, userId: string) => request<void>("DELETE", `/organizers/${org}/members/${userId}`),

  // Ingresso e transferência
  ticket: (id: string) => request<{ ticket: TicketView }>("GET", `/tickets/${id}`),
  offerTransfer: (ticketId: string, email: string) =>
    request<{ transfers: Transfer[] }>("POST", `/tickets/${ticketId}/transfer`, { email }),
  transfers: (history = false) =>
    request<{ transfers: Transfer[] }>("GET", history ? "/transfers/?history=1" : "/transfers/"),
  acceptTransfer: (id: string) => request<{ ticket_id: string }>("POST", `/transfers/${id}/accept`),
  cancelTransfer: (id: string) => request<{ transfers: Transfer[] }>("POST", `/transfers/${id}/cancel`),

  // Promoters
  promoters: (org: string) => request<{ promoters: Promoter[] }>("GET", `/organizers/${org}/promoters`),
  createPromoter: (org: string, eventId: string, input: PromoterInput) =>
    request<{ promoter: Promoter }>("POST", `/organizers/${org}/events/${eventId}/promoters`, input),
  updatePromoter: (org: string, id: string, input: PromoterInput) =>
    request<{ promoter: Promoter }>("PUT", `/organizers/${org}/promoters/${id}`, input),
  myPromoter: () => request<{ promoters: Promoter[]; sales: PromoterSale[] }>("GET", "/promoter"),

  // Portaria
  doorEvents: (org: string) => request<{ events: DoorEvent[] }>("GET", `/organizers/${org}/door/events`),
  doorManifest: (org: string, eventId: string) =>
    request<Manifest>("GET", `/organizers/${org}/events/${eventId}/door/manifest`),
  doorSync: (org: string, eventId: string, device_id: string, scans: QueuedScan[]) =>
    request<{ results: { id: string; result: "ok" | "duplicate" | "cancelled" | "invalid"; holder_name?: string; description?: string }[] }>(
      "POST",
      `/organizers/${org}/events/${eventId}/door/sync`,
      { device_id, scans },
    ),
  checkin: (org: string, eventId: string, code: string) =>
    request<{ checkin: CheckinResult }>("POST", `/organizers/${org}/events/${eventId}/checkin`, { code }),

  // Administração
  adminOrganizers: (status: OrganizerStatus | "") =>
    request<{ organizers: Organizer[] }>("GET", `/admin/organizers?status=${status}`),
  adminSetOrganizerStatus: (id: string, status: OrganizerStatus, reason: string) =>
    request<{ organizer: Organizer }>("POST", `/admin/organizers/${id}/status`, { status, reason }),
  adminSetWallet: (id: string, wallet_id: string) =>
    request<{ organizer: Organizer }>("POST", `/admin/organizers/${id}/wallet`, { wallet_id }),
  adminEvents: () => request<{ events: EventItem[] }>("GET", "/admin/events"),
  adminSuspendEvent: (id: string) => request<void>("POST", `/admin/events/${id}/suspend`),
  adminRestoreEvent: (id: string) => request<void>("POST", `/admin/events/${id}/restore`),
  adminOrders: (status: string, q: string) =>
    request<{ orders: AdminOrder[]; needs_refund: number }>(
      "GET",
      `/admin/orders?status=${status}&q=${encodeURIComponent(q)}`,
    ),
  adminRefund: (id: string, reason: string) => request<{ status: string }>("POST", `/admin/orders/${id}/refund`, { reason }),
  adminRefundRequests: (all: boolean) =>
    request<{ requests: AdminRefundRequest[]; open: number }>("GET", `/admin/refund-requests${all ? "?status=all" : ""}`),
  adminApproveRefund: (id: string, response: string) =>
    request<{ status: string }>("POST", `/admin/refund-requests/${id}/approve`, { response }),
  adminRejectRefund: (id: string, response: string) =>
    request<{ status: string }>("POST", `/admin/refund-requests/${id}/reject`, { response }),
  adminUsers: (q: string) => request<{ users: AdminUser[] }>("GET", `/admin/users?q=${encodeURIComponent(q)}`),
  adminAudit: (action: string, q: string) =>
    request<{ entries: AuditEntry[] }>("GET", `/admin/audit?action=${encodeURIComponent(action)}&q=${encodeURIComponent(q)}`),
  adminHealth: () => request<AdminHealth>("GET", "/admin/health"),
  adminRetryJob: (id: number) => request<void>("POST", `/admin/jobs/${id}/retry`),
  adminMonitor: () => request<{ checks: MonitorCheck[] }>("GET", "/admin/monitor"),
  adminMonitorRun: () => request<{ alerted: MonitorCheck[] }>("POST", "/admin/monitor/run"),
};

export type AdminOrder = {
  id: string;
  status: Order["status"];
  total_cents: number;
  created_at: string;
  paid_at: string | null;
  refunded_at: string | null;
  buyer_name: string;
  buyer_email: string;
  event_title: string;
  organizer: string;
  payment_provider: string;
  payment_method: string;
  payment_status: string;
};

export type AdminUser = {
  id: string;
  name: string;
  email: string;
  is_platform_admin: boolean;
  created_at: string;
  paid_orders: number;
  roles: string[];
};

export type AuditEntry = {
  id: number;
  created_at: string;
  user_email: string;
  action: string;
  entity: string;
  entity_id: string;
  ip: string;
  metadata: Record<string, unknown>;
};

export type AdminHealth = {
  gateway: string;
  unprocessed_webhooks: number;
  queued_jobs: number;
  webhooks: {
    id: number;
    provider: string;
    event_id: string;
    event_type: string;
    received_at: string;
    processed_at: string | null;
    error: string;
  }[];
  jobs: { id: number; kind: string; attempts: number; last_error: string; created_at: string; failed: boolean }[];
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Algo deu errado. Tente novamente em instantes.";
}
