-- +goose Up

-- Fila de tarefas em segundo plano (e-mails etc.), no próprio Postgres.
CREATE TABLE jobs (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind       text NOT NULL,
    payload    jsonb NOT NULL DEFAULT '{}',
    run_at     timestamptz NOT NULL DEFAULT now(),
    attempts   int NOT NULL DEFAULT 0,
    last_error text NOT NULL DEFAULT '',
    done_at    timestamptz,
    failed_at  timestamptz,   -- desistiu depois de muitas tentativas
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due_idx ON jobs (run_at) WHERE done_at IS NULL AND failed_at IS NULL;

-- Entradas no evento. Um ingresso entra uma vez só (ticket_id único).
CREATE TABLE checkins (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ticket_id  uuid NOT NULL UNIQUE REFERENCES tickets (id) ON DELETE CASCADE,
    event_id   uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    checked_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checkins_event_idx ON checkins (event_id, created_at DESC);

-- +goose Down
DROP TABLE checkins;
DROP TABLE jobs;
