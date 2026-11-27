-- +goose Up

-- Leituras feitas na portaria sem internet, enviadas depois. O id vem do celular: reenviar não duplica.
-- result: ok (entrada registrada), duplicate (o ingresso já tinha entrado por outra leitura),
-- cancelled (o ingresso tinha sido estornado antes da leitura).
CREATE TABLE offline_checkins (
    id         uuid PRIMARY KEY,
    ticket_id  uuid NOT NULL REFERENCES tickets (id) ON DELETE CASCADE,
    event_id   uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    device_id  text NOT NULL,
    checked_by uuid REFERENCES users (id) ON DELETE SET NULL,
    scanned_at timestamptz NOT NULL,
    result     text NOT NULL CHECK (result IN ('ok', 'duplicate', 'cancelled')),
    synced_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX offline_checkins_event_idx ON offline_checkins (event_id, result);

-- +goose Down
DROP TABLE offline_checkins;
