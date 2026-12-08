-- Re-downloadable device keys, requested 2026-12-08: the firmware header for a card can be
-- downloaded again, so a node can be reflashed with the same key. The key is stored sealed
-- (AES-256-GCM, key derived from the server-only AUTH_SECRET, device id as associated data);
-- the database alone cannot recover it. token_hash stays the only upload check.
-- Existing cards keep NULL until their key is replaced.
SET LOCAL lock_timeout = '5s';
ALTER TABLE meter_app.iot_devices
  ADD COLUMN token_sealed text,
  ADD CONSTRAINT iot_token_sealed_shape
    CHECK (token_sealed IS NULL OR token_sealed ~ '^v1\.[A-Za-z0-9_-]{80,200}$');
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='meter_app_runtime') THEN
    GRANT UPDATE(token_sealed) ON meter_app.iot_devices TO meter_app_runtime;
  END IF;
END $$;
