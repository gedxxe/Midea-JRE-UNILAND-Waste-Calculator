-- Gateways share device identifiers and forward into the existing ingest tables.
SET LOCAL lock_timeout = '5s';
ALTER TABLE meter_app.iot_devices
  ADD COLUMN location text NOT NULL DEFAULT '' CHECK (length(location) <= 80),
  ADD COLUMN last_transport text CHECK (last_transport IN ('wifi','lora')),
  ADD COLUMN last_gateway_id text,
  ADD COLUMN last_lora_at timestamptz,
  ADD COLUMN last_wifi_at timestamptz,
  ADD UNIQUE (device_id, owner_id);

CREATE TABLE meter_app.iot_gateways (
  gateway_id text PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES meter_app.users(id),
  display_name text NOT NULL DEFAULT '' CHECK (length(display_name) <= 80),
  location text NOT NULL DEFAULT '' CHECK (length(location) <= 80),
  token_hash text NOT NULL CHECK (length(token_hash)=64),
  token_sealed text NOT NULL CHECK (token_sealed ~ '^v1\.[A-Za-z0-9_-]{80,200}$'),
  active boolean NOT NULL DEFAULT true,
  archived_at timestamptz CHECK (archived_at IS NULL OR NOT active),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  firmware text,
  network_id bigint,
  region text,
  frequency_khz integer,
  window_start timestamptz NOT NULL DEFAULT now(),
  hits integer NOT NULL DEFAULT 0,
  UNIQUE (gateway_id, owner_id)
);
CREATE INDEX iot_gateways_owner ON meter_app.iot_gateways(owner_id, gateway_id);
CREATE TABLE meter_app.iot_gateway_bindings (
  gateway_id text NOT NULL,
  lora_node_id integer NOT NULL CHECK (lora_node_id BETWEEN 2 AND 128),
  device_id text NOT NULL UNIQUE,
  owner_id uuid NOT NULL,
  lora_credential text NOT NULL
    CHECK (length(lora_credential) BETWEEN 42 AND 10963 AND lora_credential ~ '^v1\.[A-Za-z0-9_-]+$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz,
  rssi real,
  snr real,
  status_flags integer,
  reported_fingerprint text CHECK (reported_fingerprint ~ '^[0-9a-f]{8}$'),
  PRIMARY KEY (gateway_id, lora_node_id),
  FOREIGN KEY (gateway_id, owner_id) REFERENCES meter_app.iot_gateways(gateway_id, owner_id),
  FOREIGN KEY (device_id, owner_id) REFERENCES meter_app.iot_devices(device_id, owner_id) ON DELETE CASCADE
);

-- A real unique index arbitrates cross-table inserts, including concurrent writes
-- and the legacy registration script while the application flag is off.
CREATE TABLE meter_app.iot_source_identifiers (id text PRIMARY KEY);
INSERT INTO meter_app.iot_source_identifiers SELECT device_id FROM meter_app.iot_devices;
CREATE FUNCTION meter_app.iot_reserve_source_id() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE source_id text := to_jsonb(CASE WHEN TG_OP='INSERT' THEN NEW ELSE OLD END)->>TG_ARGV[0];
BEGIN
  IF TG_OP='INSERT' THEN
    INSERT INTO meter_app.iot_source_identifiers VALUES(source_id);
    RETURN NEW;
  END IF;
  DELETE FROM meter_app.iot_source_identifiers WHERE id=source_id;
  RETURN OLD;
END $$;
CREATE TRIGGER iot_device_reserve_source_id AFTER INSERT OR DELETE ON meter_app.iot_devices
  FOR EACH ROW EXECUTE FUNCTION meter_app.iot_reserve_source_id('device_id');
CREATE TRIGGER iot_gateway_reserve_source_id AFTER INSERT OR DELETE ON meter_app.iot_gateways
  FOR EACH ROW EXECUTE FUNCTION meter_app.iot_reserve_source_id('gateway_id');

CREATE FUNCTION meter_app.iot_unbind_gateway_node(target_gateway text, target_node integer, requester uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM meter_app.iot_gateway_bindings
  WHERE gateway_id=target_gateway AND lora_node_id=target_node AND owner_id=requester
$$;
REVOKE ALL ON FUNCTION meter_app.iot_reserve_source_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION meter_app.iot_unbind_gateway_node(text, integer, uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='meter_app_runtime') THEN
    GRANT UPDATE(location,last_transport,last_gateway_id,last_lora_at,last_wifi_at)
      ON meter_app.iot_devices TO meter_app_runtime;
    GRANT SELECT ON meter_app.iot_gateways, meter_app.iot_gateway_bindings TO meter_app_runtime;
    GRANT INSERT(gateway_id,owner_id,display_name,location,token_hash,token_sealed),
      UPDATE(display_name,location,token_hash,token_sealed,active,archived_at,last_seen_at,firmware,
        network_id,region,frequency_khz,window_start,hits)
      ON meter_app.iot_gateways TO meter_app_runtime;
    GRANT INSERT(gateway_id,lora_node_id,device_id,owner_id,lora_credential),
      UPDATE(seen_at,rssi,snr,status_flags,reported_fingerprint)
      ON meter_app.iot_gateway_bindings TO meter_app_runtime;
    GRANT EXECUTE ON FUNCTION meter_app.iot_unbind_gateway_node(text, integer, uuid) TO meter_app_runtime;
  END IF;
END $$;
