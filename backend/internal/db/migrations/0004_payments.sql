-- +goose Up

-- CPF do comprador: o Asaas exige para criar a cobrança. Pedido só na hora de pagar.
ALTER TABLE users ADD COLUMN cpf text CHECK (cpf IS NULL OR cpf ~ '^[0-9]{11}$');
-- Cliente correspondente no gateway, para não criar um novo a cada compra.
ALTER TABLE users ADD COLUMN gateway_customer_id text NOT NULL DEFAULT '';

-- Carteira do produtor no gateway (walletId do Asaas), para onde vai a parte dele no split.
ALTER TABLE organizers ADD COLUMN wallet_id text NOT NULL DEFAULT '';

-- needs_refund: o pagamento chegou depois do vencimento e não havia mais estoque.
-- O admin estorna manualmente.
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
    CHECK (status IN ('pending', 'paid', 'expired', 'cancelled', 'refunded', 'needs_refund'));
ALTER TABLE orders ADD COLUMN refunded_at timestamptz;

CREATE TABLE payments (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id       uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
    provider       text NOT NULL,                -- asaas ou fake
    external_id    text NOT NULL,                -- id da cobrança no gateway
    method         text NOT NULL CHECK (method IN ('pix', 'card')),
    status         text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'confirmed', 'refunded', 'chargeback', 'cancelled', 'overdue')),
    value_cents    int NOT NULL CHECK (value_cents > 0),
    organizer_cents int NOT NULL CHECK (organizer_cents >= 0),  -- parte do produtor no split
    invoice_url    text NOT NULL DEFAULT '',
    pix_payload    text NOT NULL DEFAULT '',     -- Pix copia e cola
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider, external_id)
);
CREATE INDEX payments_order_idx ON payments (order_id, created_at DESC);
CREATE INDEX payments_pending_idx ON payments (created_at) WHERE status = 'pending';

-- Todo aviso do gateway fica gravado. O id do aviso é único: a mesma entrega duas vezes é ignorada.
CREATE TABLE webhook_events (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider     text NOT NULL,
    event_id     text NOT NULL,
    event_type   text NOT NULL,
    payload      jsonb NOT NULL,
    received_at  timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    error        text NOT NULL DEFAULT '',
    UNIQUE (provider, event_id)
);
CREATE INDEX webhook_events_unprocessed_idx ON webhook_events (received_at) WHERE processed_at IS NULL;

-- +goose Down
DROP TABLE webhook_events;
DROP TABLE payments;
ALTER TABLE orders DROP COLUMN refunded_at;
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
    CHECK (status IN ('pending', 'paid', 'expired', 'cancelled', 'refunded'));
ALTER TABLE organizers DROP COLUMN wallet_id;
ALTER TABLE users DROP COLUMN gateway_customer_id;
ALTER TABLE users DROP COLUMN cpf;
