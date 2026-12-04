-- Additive storage for five-minute gas flow samples.
SET LOCAL lock_timeout = '5s';
CREATE TABLE meter_app.iot_gas_trend (
  device_id text REFERENCES meter_app.iot_devices(device_id) ON DELETE CASCADE,
  event_id text NOT NULL,
  scheduled_at timestamptz NOT NULL,
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  readings jsonb NOT NULL CHECK (jsonb_typeof(readings) = 'object'),
  payload_hash text NOT NULL,
  PRIMARY KEY (device_id, scheduled_at),
  UNIQUE (device_id, event_id)
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='meter_app_runtime') THEN
    GRANT SELECT, INSERT, DELETE ON meter_app.iot_gas_trend TO meter_app_runtime;
  END IF;
END $$;
