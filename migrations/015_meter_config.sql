-- Store immutable factory configurations and protect saved drafts from stale writers.
SET LOCAL lock_timeout = '5s';

CREATE TABLE meter_app.meter_config_versions (
  factory text NOT NULL CHECK (factory IN ('JRE', 'UNILAND')),
  version integer NOT NULL CHECK (version > 0),
  effective_from timestamptz NOT NULL CHECK (
    isfinite(effective_from) AND
    effective_from >= timestamptz '2026-12-05 00:00+07:00' AND
    date_trunc('minute', effective_from AT TIME ZONE 'Asia/Jakarta') =
      effective_from AT TIME ZONE 'Asia/Jakarta'
  ),
  author_user_id uuid NOT NULL REFERENCES meter_app.users(id),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500 AND reason = btrim(reason)),
  document jsonb NOT NULL CHECK (
    jsonb_typeof(document) = 'object' AND
    document->>'schema' IS NOT DISTINCT FROM 'meter-config/v1' AND
    document->>'factory' IS NOT DISTINCT FROM factory AND
    jsonb_typeof(document->'rows') IS NOT DISTINCT FROM 'array' AND
    octet_length(document::text) <= 262144
  ),
  document_hash text NOT NULL CHECK (document_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (factory, version),
  UNIQUE (factory, effective_from)
);

CREATE TABLE meter_app.meter_config_audit (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL,
  user_id uuid REFERENCES meter_app.users(id),
  factory text CHECK (factory IN ('JRE', 'UNILAND')),
  action text NOT NULL CHECK (action IN ('validate', 'publish')),
  outcome text NOT NULL CHECK (outcome IN ('attempt', 'accepted', 'rejected', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  request_meta jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(request_meta) = 'object' AND octet_length(request_meta::text) <= 1024 AND
    request_meta - ARRAY['code', 'baseVersion', 'publishedVersion', 'documentHash', 'stepUp'] = '{}'::jsonb AND
    (NOT request_meta ? 'code' OR (jsonb_typeof(request_meta->'code') = 'string' AND
      request_meta->>'code' ~ '^[A-Z][A-Z0-9_]{0,63}$')) AND
    (NOT request_meta ? 'baseVersion' OR (jsonb_typeof(request_meta->'baseVersion') = 'number' AND
      request_meta->>'baseVersion' ~ '^[0-9]{1,10}$')) AND
    (NOT request_meta ? 'publishedVersion' OR (jsonb_typeof(request_meta->'publishedVersion') = 'number' AND
      request_meta->>'publishedVersion' ~ '^[1-9][0-9]{0,9}$')) AND
    (NOT request_meta ? 'documentHash' OR (jsonb_typeof(request_meta->'documentHash') = 'string' AND
      request_meta->>'documentHash' ~ '^[0-9a-f]{64}$')) AND
    (NOT request_meta ? 'stepUp' OR (jsonb_typeof(request_meta->'stepUp') = 'string' AND
      request_meta->>'stepUp' IN ('accepted', 'failed', 'locked')))
  )
);

CREATE UNIQUE INDEX meter_config_audit_attempt_idx
  ON meter_app.meter_config_audit(request_id) WHERE outcome = 'attempt';
CREATE UNIQUE INDEX meter_config_audit_result_idx
  ON meter_app.meter_config_audit(request_id) WHERE outcome <> 'attempt';

CREATE FUNCTION meter_app.reject_meter_config_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'meter configuration records are append-only' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER meter_config_versions_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON meter_app.meter_config_versions
  FOR EACH STATEMENT EXECUTE FUNCTION meter_app.reject_meter_config_change();
CREATE TRIGGER meter_config_audit_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON meter_app.meter_config_audit
  FOR EACH STATEMENT EXECUTE FUNCTION meter_app.reject_meter_config_change();

REVOKE ALL ON meter_app.meter_config_versions, meter_app.meter_config_audit FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'meter_app_runtime') THEN
    REVOKE ALL ON meter_app.meter_config_versions, meter_app.meter_config_audit FROM meter_app_runtime;
    GRANT SELECT, INSERT ON meter_app.meter_config_versions, meter_app.meter_config_audit TO meter_app_runtime;
  END IF;
END;
$$;

CREATE FUNCTION meter_app.check_meter_config_draft(draft jsonb, plant text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  start_wib timestamp;
  start_text text := draft->>'startDate';
  time_text text := '08:00';
  expected integer := 0;
  supplied jsonb := draft->'meterConfigVersion';
BEGIN
  IF plant NOT IN ('JRE', 'UNILAND') OR plant IS NULL THEN
    RAISE EXCEPTION 'invalid meter configuration factory' USING ERRCODE = '23514';
  END IF;
  IF draft IS NULL OR draft = 'null'::jsonb THEN RETURN; END IF;
  IF draft->>'plantKey' IS DISTINCT FROM plant THEN
    RAISE EXCEPTION 'invalid meter configuration factory' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(728415, 0);
  IF NOT EXISTS (SELECT 1 FROM meter_app.meter_config_versions v WHERE v.factory = plant) THEN
    IF supplied IS NOT NULL THEN
      RAISE EXCEPTION 'meter config changed' USING ERRCODE = 'P0150';
    END IF;
    RETURN;
  END IF;
  IF COALESCE(draft->>'periodKind', draft->>'kind') IN ('workingHours', 'nightShift') THEN
    time_text := draft->>'startTime';
  END IF;
  IF start_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND time_text ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    BEGIN
      start_wib := (start_text || 'T' || time_text)::timestamp;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
      start_wib := NULL;
    END;
  END IF;
  IF start_wib IS NOT NULL THEN
    SELECT COALESCE(max(version), 0) INTO expected FROM (
      SELECT v.version FROM meter_app.meter_config_versions v
      WHERE v.factory = plant AND v.effective_from <= (start_wib AT TIME ZONE 'Asia/Jakarta')
      ORDER BY v.effective_from DESC LIMIT 1
    ) AS selected;
  END IF;
  IF supplied IS DISTINCT FROM (CASE WHEN expected > 0 THEN to_jsonb(expected) ELSE NULL END) THEN
    RAISE EXCEPTION 'meter config changed' USING ERRCODE = 'P0150';
  END IF;
END;
$$;

CREATE FUNCTION meter_app.guard_meter_config_workspace() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  plant text;
  collection text;
  prior jsonb;
  candidate jsonb;
BEGIN
  FOREACH plant IN ARRAY ARRAY['JRE', 'UNILAND'] LOOP
    FOREACH collection IN ARRAY ARRAY['drafts', 'workingHours', 'nightShifts'] LOOP
      prior := NULL;
      IF TG_OP = 'UPDATE' THEN prior := OLD.workspace->collection->plant; END IF;
      candidate := NEW.workspace->collection->plant;
      IF candidate IS DISTINCT FROM prior THEN
        IF prior->'meterConfigVersion' IS NOT NULL AND
           (candidate IS NULL OR candidate = 'null'::jsonb) AND NOT (
             NEW.workspace IS NULL AND
             COALESCE(current_setting('meter_app.meter_config_clear', true), '') = 'on'
           ) THEN
          RAISE EXCEPTION 'meter config changed' USING ERRCODE = 'P0150';
        END IF;
        PERFORM meter_app.check_meter_config_draft(candidate, plant);
      END IF;
    END LOOP;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE FUNCTION meter_app.guard_meter_config_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  plant text;
  kind text;
  first_date date;
  draft jsonb := NEW.snapshot->'draft';
BEGIN
  IF TG_TABLE_NAME = 'period_autosaves' THEN
    plant := NEW.plant;
    kind := NEW.report_kind;
    first_date := NEW.start_date;
    IF TG_OP = 'UPDATE' THEN
      IF NEW.snapshot IS NOT DISTINCT FROM OLD.snapshot THEN RETURN NEW; END IF;
    END IF;
  ELSE
    SELECT r.plant, r.report_kind, r.start_date INTO plant, kind, first_date
      FROM meter_app.reports r WHERE r.id = NEW.report_id;
  END IF;
  -- Persisted period identity comes from the owning record even on old writers.
  draft := COALESCE(NULLIF(draft, 'null'::jsonb), '{}'::jsonb) ||
           jsonb_build_object('plantKey', plant, 'periodKind', kind, 'startDate', first_date);
  PERFORM meter_app.check_meter_config_draft(draft, plant);
  RETURN NEW;
END;
$$;

CREATE TRIGGER preserve_meter_config_workspace
  BEFORE INSERT OR UPDATE ON meter_app.working_drafts
  FOR EACH ROW EXECUTE FUNCTION meter_app.guard_meter_config_workspace();
CREATE TRIGGER preserve_meter_config_period
  BEFORE INSERT OR UPDATE ON meter_app.period_autosaves
  FOR EACH ROW EXECUTE FUNCTION meter_app.guard_meter_config_snapshot();
CREATE TRIGGER preserve_meter_config_checkpoint
  BEFORE INSERT ON meter_app.report_revisions
  FOR EACH ROW EXECUTE FUNCTION meter_app.guard_meter_config_snapshot();
