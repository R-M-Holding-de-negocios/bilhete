-- +goose Up

-- Atenção: lots.sold passa a contar ingressos pagos + reservados em pedidos pendentes.
-- Quando um pedido vence ou é cancelado, a quantidade volta para o lote.

CREATE TABLE coupons (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id       uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    code           text NOT NULL,   -- sempre em maiúsculas
    discount_type  text NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
    discount_value int NOT NULL CHECK (discount_value > 0),   -- % ou centavos
    max_uses       int CHECK (max_uses IS NULL OR max_uses > 0),
    used           int NOT NULL DEFAULT 0 CHECK (used >= 0),
    valid_until    timestamptz,
    active         boolean NOT NULL DEFAULT true,
    created_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (event_id, code),
    CHECK (discount_type <> 'percent' OR discount_value <= 100)
);

CREATE TABLE orders (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    event_id       uuid NOT NULL REFERENCES events (id) ON DELETE RESTRICT,
    status         text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'paid', 'expired', 'cancelled', 'refunded')),
    subtotal_cents int NOT NULL CHECK (subtotal_cents >= 0),
    discount_cents int NOT NULL DEFAULT 0 CHECK (discount_cents >= 0 AND discount_cents <= subtotal_cents),
    fee_cents      int NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),     -- taxa do Ticket Foco
    total_cents    int NOT NULL CHECK (total_cents >= 0),             -- o que o comprador paga
    fee_payer      text NOT NULL CHECK (fee_payer IN ('buyer', 'organizer')),
    coupon_id      uuid REFERENCES coupons (id) ON DELETE SET NULL,
    expires_at     timestamptz NOT NULL,   -- até quando a reserva vale
    paid_at        timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_user_idx ON orders (user_id, created_at DESC);
CREATE INDEX orders_event_idx ON orders (event_id, created_at DESC);
CREATE INDEX orders_pending_idx ON orders (expires_at) WHERE status = 'pending';

CREATE TABLE order_items (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id         uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    lot_id           uuid NOT NULL REFERENCES lots (id) ON DELETE RESTRICT,
    description      text NOT NULL,   -- "Pista · 1º lote", como era na hora da compra
    quantity         int NOT NULL CHECK (quantity > 0),
    unit_price_cents int NOT NULL CHECK (unit_price_cents >= 0)
);
CREATE INDEX order_items_order_idx ON order_items (order_id);

CREATE TABLE tickets (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id       uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
    order_item_id  uuid NOT NULL REFERENCES order_items (id) ON DELETE RESTRICT,
    event_id       uuid NOT NULL REFERENCES events (id) ON DELETE RESTRICT,
    holder_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    code           text NOT NULL UNIQUE,   -- segredo que vai no QR Code
    status         text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'used', 'cancelled')),
    used_at        timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tickets_holder_idx ON tickets (holder_user_id, created_at DESC);
CREATE INDEX tickets_event_idx ON tickets (event_id);
CREATE INDEX tickets_order_idx ON tickets (order_id);

-- +goose Down
DROP TABLE tickets;
DROP TABLE order_items;
DROP TABLE orders;
DROP TABLE coupons;
