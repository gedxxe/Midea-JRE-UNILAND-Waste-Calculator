-- A sync report includes counters for roster nodes even before a card is bound.
SET LOCAL lock_timeout = '5s';
ALTER TABLE meter_app.iot_gateways
  ADD COLUMN diagnostics json CHECK (json_typeof(diagnostics) = 'object'),
  ADD COLUMN node_diagnostics json NOT NULL DEFAULT '[]' CHECK (json_typeof(node_diagnostics) = 'array');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='meter_app_runtime') THEN
    GRANT UPDATE(diagnostics,node_diagnostics)
      ON meter_app.iot_gateways TO meter_app_runtime;
  END IF;
END $$;
