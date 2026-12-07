-- Permanent deletion of an archived IoT card and every observation it stored.
-- Requested 2026-12-07: Remove stays a reversible archive; only an archived card owned by
-- the requesting admin can be purged. The runtime role receives EXECUTE on this one
-- function instead of DELETE on the registry or readings.
SET LOCAL lock_timeout = '5s';
CREATE FUNCTION meter_app.iot_purge_device(target_device text, requester uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  removed integer;
BEGIN
  PERFORM 1 FROM meter_app.iot_devices
    WHERE device_id = target_device AND owner_id = requester
      AND archived_at IS NOT NULL AND NOT active
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'archived IoT device not found' USING ERRCODE = 'P0002';
  END IF;
  DELETE FROM meter_app.iot_readings WHERE device_id = target_device;
  GET DIAGNOSTICS removed = ROW_COUNT;
  -- Refresh requests, gas live/watch rows and gas trend points cascade from the registry.
  DELETE FROM meter_app.iot_devices WHERE device_id = target_device AND owner_id = requester;
  RETURN removed;
END $$;
REVOKE ALL ON FUNCTION meter_app.iot_purge_device(text, uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='meter_app_runtime') THEN
    GRANT EXECUTE ON FUNCTION meter_app.iot_purge_device(text, uuid) TO meter_app_runtime;
  END IF;
END $$;
