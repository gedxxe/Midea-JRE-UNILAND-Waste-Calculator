-- Additive storage for the latest gas sample and viewer deadline.
SET LOCAL lock_timeout = '5s';
CREATE TABLE meter_app.iot_gas_live (
  device_id text PRIMARY KEY REFERENCES meter_app.iot_devices(device_id) ON DELETE CASCADE,
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  readings jsonb NOT NULL CHECK (jsonb_typeof(readings) = 'object'),
  alarms text[] NOT NULL DEFAULT '{}',
  CHECK (alarms <@ ARRAY['pressure_low','pressure_high','flow_high','link_lost']::text[])
);
CREATE TABLE meter_app.iot_gas_watch (
  device_id text PRIMARY KEY REFERENCES meter_app.iot_devices(device_id) ON DELETE CASCADE,
  live_until timestamptz NOT NULL
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='meter_app_runtime') THEN
    GRANT SELECT, INSERT ON meter_app.iot_gas_live, meter_app.iot_gas_watch TO meter_app_runtime;
    GRANT UPDATE(captured_at, received_at, readings, alarms) ON meter_app.iot_gas_live TO meter_app_runtime;
    GRANT UPDATE(live_until) ON meter_app.iot_gas_watch TO meter_app_runtime;
  END IF;
END $$;
