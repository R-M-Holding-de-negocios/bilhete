-- +goose Up

-- Promoter: pessoa que divulga um evento com link próprio (…/e/evento?p=codigo) e ganha comissão.
-- O painel do promoter é ligado pelo e-mail da conta.
CREATE TABLE promoters (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id       uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    name           text NOT NULL,
    email          citext NOT NULL,
    code           text NOT NULL CHECK (code ~ '^[a-z0-9-]{3,30}$'),
    commission_bps int NOT NULL CHECK (commission_bps >= 0 AND commission_bps <= 10000),  -- 1000 = 10%
    active         boolean NOT NULL DEFAULT true,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (event_id, code),
    UNIQUE (event_id, email)
);
CREATE INDEX promoters_email_idx ON promoters (email);

ALTER TABLE orders ADD COLUMN promoter_id uuid REFERENCES promoters (id) ON DELETE SET NULL;
CREATE INDEX orders_promoter_idx ON orders (promoter_id) WHERE promoter_id IS NOT NULL;

-- Comissão de um pedido pago, com os valores congelados na hora da venda.
CREATE TABLE commissions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id       uuid NOT NULL UNIQUE REFERENCES orders (id) ON DELETE CASCADE,
    promoter_id    uuid NOT NULL REFERENCES promoters (id) ON DELETE CASCADE,
    base_cents     int NOT NULL CHECK (base_cents >= 0),
    commission_bps int NOT NULL,
    amount_cents   int NOT NULL CHECK (amount_cents >= 0),
    status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'released', 'cancelled')),
    release_at     timestamptz NOT NULL,   -- quando deixa de poder ser estornada pelo prazo
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX commissions_promoter_idx ON commissions (promoter_id);
CREATE INDEX commissions_release_idx ON commissions (release_at) WHERE status = 'pending';

-- Transferência bloqueada a partir de X minutos antes do início (padrão 2 horas).
ALTER TABLE events ADD COLUMN transfer_cutoff_minutes int NOT NULL DEFAULT 120
    CHECK (transfer_cutoff_minutes >= 0 AND transfer_cutoff_minutes <= 10080);

CREATE TABLE ticket_transfers (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id    uuid NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
    from_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    to_email     citext NOT NULL,
    to_user_id   uuid REFERENCES users (id) ON DELETE SET NULL,
    status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'cancelled')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    resolved_at  timestamptz
);
-- No máximo uma oferta aberta por ingresso.
CREATE UNIQUE INDEX ticket_transfers_one_pending ON ticket_transfers (ticket_id) WHERE status = 'pending';
CREATE INDEX ticket_transfers_to_idx ON ticket_transfers (to_email) WHERE status = 'pending';
CREATE INDEX ticket_transfers_from_idx ON ticket_transfers (from_user_id, created_at DESC);

-- +goose Down
DROP TABLE ticket_transfers;
ALTER TABLE events DROP COLUMN transfer_cutoff_minutes;
DROP TABLE commissions;
ALTER TABLE orders DROP COLUMN promoter_id;
DROP TABLE promoters;
