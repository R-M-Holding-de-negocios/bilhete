-- +goose Up

-- Último alerta de operação enviado para cada problema (o monitor não repete o mesmo e-mail a cada 5 minutos).
CREATE TABLE alerts (
    key     text PRIMARY KEY,
    value   int NOT NULL,
    sent_at timestamptz NOT NULL
);

-- +goose Down
DROP TABLE alerts;
