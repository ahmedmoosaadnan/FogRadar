ALTER TABLE hazards
  ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS direction TEXT,
  ADD COLUMN IF NOT EXISTS segment_id INTEGER,
  ADD COLUMN IF NOT EXISTS chainage_m DOUBLE PRECISION;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hazards_type_check') THEN
    ALTER TABLE hazards DROP CONSTRAINT hazards_type_check;
  END IF;
  ALTER TABLE hazards
    ADD CONSTRAINT hazards_type_check
    CHECK (type IN ('stopped_traffic', 'Stopped traffic', 'Accident', 'Heavy fog', 'Vehicle breakdown'));

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hazards_status_check') THEN
    ALTER TABLE hazards DROP CONSTRAINT hazards_status_check;
  END IF;
  ALTER TABLE hazards
    ADD CONSTRAINT hazards_status_check
    CHECK (status IN ('candidate', 'corroborated', 'cleared'));
END $$;
