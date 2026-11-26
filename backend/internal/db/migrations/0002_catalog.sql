-- +goose Up
CREATE TABLE organizers (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name          text NOT NULL,                 -- nome público
    legal_name    text NOT NULL,                 -- nome completo ou razão social
    document_type text NOT NULL CHECK (document_type IN ('cpf', 'cnpj')),
    document      text NOT NULL UNIQUE,          -- sem pontuação
    phone         text NOT NULL,
    city          text NOT NULL,
    status        text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected', 'suspended')),
    status_reason text NOT NULL DEFAULT '',
    reviewed_by   uuid REFERENCES users (id) ON DELETE SET NULL,
    reviewed_at   timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX organizers_status_idx ON organizers (status, created_at DESC);

CREATE TABLE organizer_members (
    organizer_id uuid NOT NULL REFERENCES organizers (id) ON DELETE CASCADE,
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role         text NOT NULL CHECK (role IN ('admin', 'finance', 'door')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (organizer_id, user_id)
);
CREATE INDEX organizer_members_user_idx ON organizer_members (user_id);

CREATE TABLE events (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organizer_id uuid NOT NULL REFERENCES organizers (id) ON DELETE RESTRICT,
    slug         text NOT NULL UNIQUE,
    title        text NOT NULL,
    description  text NOT NULL DEFAULT '',
    venue_name   text NOT NULL,
    address      text NOT NULL,
    city         text NOT NULL,
    state        text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
    starts_at    timestamptz NOT NULL,
    ends_at      timestamptz CHECK (ends_at IS NULL OR ends_at > starts_at),
    cover_image  text NOT NULL DEFAULT '',
    fee_payer    text NOT NULL DEFAULT 'buyer' CHECK (fee_payer IN ('buyer', 'organizer')),
    status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'suspended')),
    published_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_organizer_idx ON events (organizer_id, starts_at DESC);
CREATE INDEX events_public_idx ON events (starts_at) WHERE status = 'published';

CREATE TABLE ticket_types (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id    uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    name        text NOT NULL,
    description text NOT NULL DEFAULT '',
    position    int NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_types_event_idx ON ticket_types (event_id);

CREATE TABLE lots (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_type_id uuid NOT NULL REFERENCES ticket_types (id) ON DELETE CASCADE,
    name           text NOT NULL,
    price_cents    int NOT NULL CHECK (price_cents >= 0),   -- 0 = gratuito
    quantity       int NOT NULL CHECK (quantity > 0),
    sold           int NOT NULL DEFAULT 0,
    sales_start    timestamptz,
    sales_end      timestamptz,
    position       int NOT NULL DEFAULT 0,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    -- Impede vender além do estoque mesmo que o código erre.
    CONSTRAINT lots_sold_within_quantity CHECK (sold >= 0 AND sold <= quantity),
    CONSTRAINT lots_sales_window CHECK (sales_start IS NULL OR sales_end IS NULL OR sales_end > sales_start)
);
CREATE INDEX lots_ticket_type_idx ON lots (ticket_type_id);

-- +goose Down
DROP TABLE lots;
DROP TABLE ticket_types;
DROP TABLE events;
DROP TABLE organizer_members;
DROP TABLE organizers;
