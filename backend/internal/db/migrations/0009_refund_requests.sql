-- +goose Up

-- Pedidos de cancelamento feitos pelo comprador. A equipe aprova (estorno) ou recusa com uma resposta.
-- Só um pedido aberto por compra; depois de recusado, pode pedir de novo.
CREATE TABLE refund_requests (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id   uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    reason     text NOT NULL,
    status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected', 'withdrawn')),
    response   text NOT NULL DEFAULT '',
    decided_by uuid REFERENCES users (id) ON DELETE SET NULL,
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX refund_requests_one_open ON refund_requests (order_id) WHERE status = 'open';
CREATE INDEX refund_requests_status_idx ON refund_requests (status, created_at);
CREATE INDEX refund_requests_order_idx ON refund_requests (order_id, created_at DESC);

-- +goose Down
DROP TABLE refund_requests;
