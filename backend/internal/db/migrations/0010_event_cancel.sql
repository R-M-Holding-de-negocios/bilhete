-- +goose Up

-- Evento cancelado pelo produtor: sai da venda, todos os compradores são reembolsados (tarefas em segundo plano).
ALTER TABLE events DROP CONSTRAINT events_status_check;
ALTER TABLE events ADD CONSTRAINT events_status_check CHECK (status IN ('draft', 'published', 'suspended', 'cancelled'));
ALTER TABLE events ADD COLUMN cancel_reason text NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN cancelled_at timestamptz;

-- +goose Down
UPDATE events SET status = 'suspended' WHERE status = 'cancelled';
ALTER TABLE events DROP COLUMN cancelled_at;
ALTER TABLE events DROP COLUMN cancel_reason;
ALTER TABLE events DROP CONSTRAINT events_status_check;
ALTER TABLE events ADD CONSTRAINT events_status_check CHECK (status IN ('draft', 'published', 'suspended'));
